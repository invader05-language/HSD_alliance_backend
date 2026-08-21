import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { PrismaClient, type MediaImportItemStatus } from '@prisma/client'

type ManifestItem = {
  stableKey: string
  batchId: string
  sourcePath: string
  sourceSha256: string
  processedPath: string
  processedMimeType: string
  processedByteSize: number
  processedWidth?: number
  processedHeight?: number
  module: 'activity' | 'gallery'
  directory: string
  role: 'cover' | 'detail'
  sortOrder: number
}
type ManifestContent = {
  stableKey: string
  module: 'activity' | 'gallery'
  directory: string
  slug: string
  title: string
  category?: string
  year: string
  summary: string
  team: string
  type?: string
  date?: string
  time?: string
  location?: string
  registrationEndAt?: string
  registrationOpen?: boolean
  publish: boolean
}
type Manifest = { batchId: string; items: ManifestItem[]; contents: ManifestContent[] }

const prisma = new PrismaClient()
const apiBase = (process.env.HSD_IMPORT_API_BASE ?? 'http://127.0.0.1:3001').replace(/\/$/, '')
const origin = process.env.HSD_IMPORT_ORIGIN ?? 'http://127.0.0.1:3000'
const account = process.env.HSD_IMPORT_ACCOUNT ?? 'integration-owner'
const password = process.env.HSD_IMPORT_PASSWORD ?? 'integration-owner-password'
const centerIdArg = process.env.HSD_IMPORT_CENTER_ID

class ImportError extends Error {
  constructor(readonly code: string, readonly status: number, message: string) { super(message) }
}

let cookie = ''
let csrf = ''
let requestCounter = 0

function requestId() { requestCounter += 1; return `activity-gallery-import-${Date.now()}-${requestCounter}` }
function manifestHash(value: string | Uint8Array) { return createHash('sha256').update(value).digest('hex') }
function asRecord(value: unknown): Record<string, unknown> { return value && typeof value === 'object' ? value as Record<string, unknown> : {} }
function apiError(response: Response, body: unknown) {
  const record = asRecord(body)
  const nested = asRecord(record.error)
  const code = typeof record.code === 'string' ? record.code : typeof nested.code === 'string' ? nested.code : `HTTP_${response.status}`
  const message = typeof record.message === 'string' ? record.message : typeof nested.message === 'string' ? nested.message : response.statusText
  return new ImportError(code, response.status, message)
}
function saveCookies(response: Response) {
  const values = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : []
  const pairs = new Map(cookie.split(';').map((value) => value.trim().split('=').slice(0, 2) as [string, string]).filter(([key]) => key))
  for (const value of values) { const [pair] = value.split(';'); const [key, token] = pair.split('=', 2); if (key && token) pairs.set(key, token) }
  cookie = [...pairs.entries()].map(([key, token]) => `${key}=${token}`).join('; ')
}
async function api(path: string, method = 'GET', body?: unknown, csrfRequired = false): Promise<any> {
  const headers: Record<string, string> = { accept: 'application/json', origin, 'x-request-id': requestId() }
  if (cookie) headers.cookie = cookie
  if (csrfRequired) headers['x-csrf-token'] = csrf
  if (body !== undefined) { headers['content-type'] = 'application/json'; }
  const response = await fetch(`${apiBase}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  saveCookies(response)
  const text = await response.text()
  let parsed: unknown = undefined
  try { parsed = text ? JSON.parse(text) : undefined } catch { parsed = text }
  if (!response.ok) {
    const error = apiError(response, parsed)
    throw new ImportError(error.code, error.status, `${error.message} [${method} ${path}]`)
  }
  return parsed
}
async function login() {
  const response = await api('/api/v1/auth/login', 'POST', { account, password })
  if (typeof response?.csrfToken !== 'string') throw new ImportError('AUTH_CSRF_TOKEN_MISSING', 500, 'Login did not return a CSRF token')
  csrf = response.csrfToken
  if (response.mustChangePassword) throw new ImportError('AUTH_PASSWORD_CHANGE_REQUIRED', 403, 'Import account must change password before importing')
}
async function resolveCenterId() {
  if (centerIdArg) return centerIdArg
  const response = await api('/api/v1/admin/organization/centers')
  const center = (response?.items ?? []).find((item: any) => item.slug === 'new-media' || item.name === '新媒体中心')
  if (!center?.id) throw new ImportError('IMPORT_CENTER_NOT_FOUND', 422, 'New media center was not returned by the admin API')
  return String(center.id)
}
function mediaAspect(item: ManifestItem) {
  const ratio = Number(item.processedWidth ?? 0) / Math.max(1, Number(item.processedHeight ?? 1))
  return ratio >= 1.5 ? 'wide' : ratio <= 0.75 ? 'portrait' : 'landscape'
}
function itemCaption(content: ManifestContent, item: ManifestItem) {
  return item.role === 'cover' ? `${content.title}封面` : `${content.title}现场影像第${item.sortOrder + 1}张`
}
function itemAlt(content: ManifestContent, item: ManifestItem) {
  return item.role === 'cover' ? `${content.title}封面照片` : `${content.title}现场照片第${item.sortOrder + 1}张`
}
function contentItems(manifest: Manifest, content: ManifestContent) {
  return manifest.items.filter((item) => item.module === content.module && item.directory === content.directory).sort((a, b) => a.role === b.role ? a.sortOrder - b.sortOrder : a.role === 'cover' ? -1 : 1)
}
async function updateBatch(batchId: string) {
  const [completedCount, failedCount] = await Promise.all([
    prisma.mediaImportItem.count({ where: { batchId, status: 'PUBLISHED' } }),
    prisma.mediaImportItem.count({ where: { batchId, status: 'FAILED' } }),
  ])
  await prisma.mediaImportBatch.update({ where: { id: batchId }, data: { completedCount, failedCount, status: failedCount ? 'FAILED' : 'RUNNING' } })
}
async function markItems(items: Array<{ id: string }>, status: MediaImportItemStatus, patch: Record<string, unknown> = {}) {
  await prisma.mediaImportItem.updateMany({ where: { id: { in: items.map((item) => item.id) } }, data: { status, ...patch } as any })
}
async function uploadAndBind(item: ManifestItem, content: ManifestContent, contentId: string, centerId: string, state: any) {
  if (state.attachmentId && ['ATTACHED', 'CONTENT_CREATED', 'PUBLISHED'].includes(state.status)) return String(state.attachmentId)
  const bytes = await readFile(item.processedPath)
  const intent = await api('/api/v1/admin/uploads/intents', 'POST', { expectedVersion: 0, centerId, fileName: basename(item.processedPath), mimeType: item.processedMimeType, byteSize: bytes.byteLength, checksumSha256: manifestHash(bytes), kind: 'image' }, true)
  if (!intent?.upload?.url) throw new ImportError('UPLOAD_DESTINATION_MISSING', 503, 'Upload intent did not return a destination')
  const uploadResponse = await fetch(intent.upload.url, { method: 'PUT', headers: intent.upload.headers ?? {}, body: bytes as unknown as BodyInit })
  if (!uploadResponse.ok) throw new ImportError('OBJECT_UPLOAD_FAILED', uploadResponse.status, `Object upload returned ${uploadResponse.status}`)
  const complete = await api(`/api/v1/admin/uploads/${intent.id}/complete`, 'POST', { expectedVersion: intent.version, parts: [{ partNumber: 1, etag: uploadResponse.headers.get('etag') ?? item.sourceSha256 }] }, true)
  const attachment = await api('/api/v1/admin/media/attachments', 'POST', { uploadId: complete.id, expectedUploadVersion: complete.version, ownerType: content.module, ownerId: contentId, centerId, role: item.role, kind: 'image', title: itemCaption(content, item), caption: itemCaption(content, item), alt: itemAlt(content, item), aspect: mediaAspect(item), sortOrder: item.role === 'cover' ? 0 : item.sortOrder }, true)
  await prisma.mediaImportItem.update({ where: { id: state.id }, data: { attachmentId: attachment.id, status: 'ATTACHED', attemptCount: { increment: 1 }, errorCode: null, errorMessage: null } })
  return String(attachment.id)
}
async function importContent(manifest: Manifest, content: ManifestContent, batchId: string, centerId: string) {
  const items = contentItems(manifest, content)
  const states = await prisma.mediaImportItem.findMany({ where: { batchId, contentStableKey: content.stableKey }, orderBy: [{ role: 'asc' }, { sortOrder: 'asc' }] })
  if (states.length === items.length && states.length > 0 && states.every((item) => item.status === 'PUBLISHED')) return { id: states[0].contentId }
  const knownContentId = states.find((item) => item.contentId)?.contentId
  let contentId = knownContentId ? String(knownContentId) : ''
  if (!contentId) {
    const created = content.module === 'activity'
      ? await api('/api/v1/admin/activities', 'POST', { expectedVersion: 0, centerId, slug: content.slug, title: content.title, type: content.type ?? '组织活动', date: content.date ?? `${content.year}-01-01`, time: content.time ?? '14:00–16:00', location: content.location ?? '广东白云学院', summary: content.summary, content: `${content.summary} 本页面用于保留历史活动影像，后续可由管理员补充准确时间、地点和文字说明。`, agenda: ['现场记录', '交流与实践', '活动回顾'], registrationEndAt: content.registrationEndAt ?? `${content.year}-01-01T00:00:00+08:00` }, true)
      : await api('/api/v1/admin/galleries', 'POST', { expectedVersion: 0, centerId, slug: content.slug, title: content.title, category: content.category ?? 'event_documentary', year: content.year, description: content.summary, team: content.team }, true)
    contentId = String(created.id)
    await prisma.mediaImportItem.updateMany({ where: { batchId, contentStableKey: content.stableKey }, data: { contentId, status: 'CONTENT_CREATED' } })
  }
  const attachmentIds: string[] = []
  for (const item of items) {
    const state = await prisma.mediaImportItem.findUniqueOrThrow({ where: { stableKey: item.stableKey } })
    attachmentIds.push(await uploadAndBind(item, content, contentId, centerId, state))
  }
  const cover = items.find((item) => item.role === 'cover')
  const details = items.filter((item) => item.role === 'detail').sort((a, b) => a.sortOrder - b.sortOrder).map((item) => String(attachmentIds[items.findIndex((candidate) => candidate.stableKey === item.stableKey)]))
  const current = content.module === 'activity' ? await api(`/api/v1/admin/activities/${contentId}`) : await api(`/api/v1/admin/galleries/${contentId}`)
  const payload = content.module === 'activity'
    ? { expectedVersion: Number(current.version), coverAttachmentId: cover ? String(attachmentIds[items.findIndex((candidate) => candidate.stableKey === cover.stableKey)]) : undefined, detailAttachmentIds: details }
    : { expectedVersion: Number(current.version), coverAttachmentId: cover ? String(attachmentIds[items.findIndex((candidate) => candidate.stableKey === cover.stableKey)]) : undefined, detailAttachmentIds: details }
  const updated = await api(`/api/v1/admin/${content.module === 'activity' ? 'activities' : 'galleries'}/${contentId}`, 'PATCH', payload, true)
  const published = await api(`/api/v1/admin/${content.module === 'activity' ? 'activities' : 'galleries'}/${contentId}/publish`, 'POST', { expectedVersion: Number(updated.version) }, true)
  await prisma.mediaImportItem.updateMany({ where: { batchId, contentStableKey: content.stableKey }, data: { contentId, status: 'PUBLISHED', errorCode: null, errorMessage: null } })
  return published
}
async function ensureBatch(manifest: Manifest, rawManifest: string, accountId: string) {
  const existing = await prisma.mediaImportBatch.findUnique({ where: { batchKey: manifest.batchId } })
  if (existing) return existing
  const batch = await prisma.mediaImportBatch.create({ data: { batchKey: manifest.batchId, manifestSha256: manifestHash(rawManifest), createdByAccountId: accountId, itemCount: manifest.items.length, status: 'RUNNING', startedAt: new Date(), items: { create: manifest.items.map((item) => ({ stableKey: item.stableKey, module: item.module, directory: item.directory, role: item.role, sortOrder: item.sortOrder, sourcePath: item.sourcePath, sourceSha256: item.sourceSha256, contentStableKey: `${item.module}:${item.directory}` })) } } })
  return batch
}
async function runImport(manifestPath: string) {
  const rawManifest = await readFile(manifestPath, 'utf8'); const manifest = JSON.parse(rawManifest) as Manifest
  await login(); const centerId = await resolveCenterId();
  const session = await api('/api/v1/auth/session'); const accountId = String(session.account?.id ?? '')
  if (!accountId) throw new ImportError('AUTH_ACCOUNT_ID_MISSING', 500, 'Authenticated account id was not returned')
  const batch = await ensureBatch(manifest, rawManifest, accountId)
  if (batch.status === 'ROLLED_BACK') throw new ImportError('IMPORT_BATCH_ROLLED_BACK', 409, 'The batch was rolled back and cannot be resumed')
  await prisma.mediaImportBatch.update({ where: { id: batch.id }, data: { status: 'RUNNING', startedAt: batch.startedAt ?? new Date() } })
  const selectedContents = process.env.HSD_IMPORT_ONLY_DIRECTORY
    ? manifest.contents.filter((content) => content.directory === process.env.HSD_IMPORT_ONLY_DIRECTORY)
    : manifest.contents
  for (const content of selectedContents) {
    try { await importContent(manifest, content, batch.id, centerId) }
    catch (error) {
      const normalized = error instanceof ImportError ? error : new ImportError('IMPORT_ITEM_FAILED', 500, error instanceof Error ? error.message : 'Unknown import failure')
      const states = await prisma.mediaImportItem.findMany({ where: { batchId: batch.id, contentStableKey: content.stableKey } })
      await markItems(states, 'FAILED', { errorCode: normalized.code, errorMessage: normalized.message, attemptCount: { increment: 1 } })
      process.stderr.write(`[${content.stableKey}] ${normalized.code}: ${normalized.message}\n`)
    }
    await updateBatch(batch.id)
  }
  const final = await prisma.mediaImportBatch.findUniqueOrThrow({ where: { id: batch.id } })
  const failed = await prisma.mediaImportItem.count({ where: { batchId: batch.id, status: 'FAILED' } })
  await prisma.mediaImportBatch.update({ where: { id: batch.id }, data: { status: failed ? 'FAILED' : 'COMPLETED', completedAt: failed ? null : new Date() } })
  console.log(JSON.stringify({ batchId: manifest.batchId, status: failed ? 'FAILED' : 'COMPLETED', completedItems: final.completedCount, failedItems: failed, centerId }, null, 2))
}
async function rollback(manifestPath: string) {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Manifest
  await login(); const batch = await prisma.mediaImportBatch.findUnique({ where: { batchKey: manifest.batchId } }); if (!batch) throw new ImportError('IMPORT_BATCH_NOT_FOUND', 404, 'Import batch does not exist')
  const groups = await prisma.mediaImportItem.findMany({ where: { batchId: batch.id, contentId: { not: null } } })
  const seen = new Set<string>()
  for (const item of groups) {
    if (!item.contentId || seen.has(item.contentId)) continue
    seen.add(item.contentId); const module = item.module === 'activity' ? 'activities' : 'galleries';
    const current = await api(`/api/v1/admin/${module}/${item.contentId}`)
    if (current.status === 'published') await api(`/api/v1/admin/${module}/${item.contentId}/offline`, 'POST', { expectedVersion: Number(current.version), reason: `rollback:${manifest.batchId}` }, true)
  }
  await prisma.mediaImportItem.updateMany({ where: { batchId: batch.id }, data: { status: 'ROLLED_BACK' } })
  await prisma.mediaImportBatch.update({ where: { id: batch.id }, data: { status: 'ROLLED_BACK', rolledBackAt: new Date() } })
  console.log(JSON.stringify({ batchId: manifest.batchId, status: 'ROLLED_BACK', contentCount: seen.size }, null, 2))
}
async function main() {
  const command = process.argv[2] ?? 'import'; const manifestPath = process.argv[3]
  if (!manifestPath) throw new Error('MANIFEST_REQUIRED')
  if (command === 'dry-run') { const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Manifest; console.log(JSON.stringify({ batchId: manifest.batchId, contents: manifest.contents.length, items: manifest.items.length, writes: 0 }, null, 2)); return }
  if (command === 'rollback') await rollback(manifestPath); else if (command === 'import' || command === 'resume') await runImport(manifestPath); else throw new Error(`UNSUPPORTED_COMMAND:${command}`)
}
main().catch((error) => { console.error(error instanceof ImportError ? `${error.code}: ${error.message}` : error instanceof Error ? `IMPORT_FAILED: ${error.message}` : error); process.exitCode = 1 }).finally(async () => { await prisma.$disconnect() })

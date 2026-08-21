import { createHash } from 'node:crypto'
import { basename, isAbsolute, resolve } from 'node:path'
import { readFile, stat } from 'node:fs/promises'
import { PrismaClient, type MediaImportItemStatus } from '@prisma/client'

type ManifestItem = {
  stableKey: string
  batchId: string
  module: 'project'
  projectSlug: string
  sourcePath: string
  sourceSha256: string
  processedPath: string
  processedSha256: string
  processedMimeType: 'image/jpeg' | 'image/png' | 'image/webp'
  processedByteSize: number
  processedWidth: number
  processedHeight: number
  directory: string
  role: 'cover' | 'detail'
  sortOrder: number
}

type ManifestProject = {
  stableKey: string
  module: 'project'
  slug: string
  title: string
  category: 'CAMPUS_SERVICE' | 'AI_APPLICATION' | 'SMART_HARDWARE' | 'INDUSTRY_DIGITALIZATION'
  year: string
  projectStage: string
  description: string
  achievement: string
  challenge: string
  solution: string
  displayOrder: number
  centerSlug: string
  memberNames: string[]
  memberStudentIds: string[]
  media: ManifestItem[]
  publish: boolean
}

type Manifest = {
  batchId: string
  centerSlug: string
  expected: { projectCount: number; uniqueMemberCount: number; relationCount: number; maxDetails: number }
  projects: ManifestProject[]
  items: ManifestItem[]
}

type ApiError = Error & { code?: string; status?: number }

const prisma = new PrismaClient()
const apiBase = (process.env.HSD_IMPORT_API_BASE ?? 'http://127.0.0.1:3001').replace(/\/$/, '')
const origin = process.env.HSD_IMPORT_ORIGIN ?? 'http://127.0.0.1:3000'
const account = process.env.HSD_IMPORT_ACCOUNT ?? 'integration-owner'
const password = process.env.HSD_IMPORT_PASSWORD ?? 'integration-owner-password'
const requestPrefix = 'baize-project-import'
let requestSequence = 0
let cookie = ''
let csrf = ''

function requestId() { requestSequence += 1; return `${requestPrefix}-${Date.now()}-${requestSequence}` }
function hash(value: string | Uint8Array) { return createHash('sha256').update(value).digest('hex') }
function record(value: unknown): Record<string, any> { return value && typeof value === 'object' ? value as Record<string, any> : {} }
function fail(code: string, message: string, status = 422): never { const error = new Error(message) as ApiError; error.code = code; error.status = status; throw error }

function saveCookies(response: Response) {
  const values = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : []
  const pairs = new Map(cookie.split(';').map((value) => value.trim().split('=').slice(0, 2) as [string, string]).filter(([key]) => key))
  for (const value of values) {
    const [pair] = value.split(';'); const [key, token] = pair.split('=', 2)
    if (key && token) pairs.set(key, token)
  }
  cookie = [...pairs.entries()].map(([key, token]) => `${key}=${token}`).join('; ')
}

async function api(path: string, method = 'GET', body?: unknown, csrfRequired = false): Promise<any> {
  const headers: Record<string, string> = { accept: 'application/json', origin, 'x-request-id': requestId() }
  if (cookie) headers.cookie = cookie
  if (csrfRequired) headers['x-csrf-token'] = csrf
  if (body !== undefined) headers['content-type'] = 'application/json'
  const response = await fetch(`${apiBase}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  saveCookies(response)
  const text = await response.text()
  let parsed: unknown
  try { parsed = text ? JSON.parse(text) : undefined } catch { parsed = text }
  if (!response.ok) {
    const bodyRecord = record(parsed); const nested = record(bodyRecord.error)
    const error = new Error(String(bodyRecord.message ?? nested.message ?? response.statusText)) as ApiError
    error.code = String(bodyRecord.code ?? nested.code ?? `HTTP_${response.status}`); error.status = response.status
    throw error
  }
  return parsed
}

async function login() {
  const response = await api('/api/v1/auth/login', 'POST', { account, password })
  if (typeof response?.csrfToken !== 'string') fail('AUTH_CSRF_TOKEN_MISSING', 'login did not return a CSRF token', 401)
  if (response.mustChangePassword) fail('AUTH_PASSWORD_CHANGE_REQUIRED', 'import account must change its password first', 403)
  csrf = response.csrfToken
}

function loadManifest(path: string): Promise<{ manifest: Manifest; raw: string; manifestPath: string }> {
  const manifestPath = resolve(path)
  return readFile(manifestPath, 'utf8').then((raw) => ({ manifest: JSON.parse(raw) as Manifest, raw, manifestPath }))
}

function localPath(value: string) { return isAbsolute(value) ? value : resolve(process.cwd(), value) }

async function preflight(manifest: Manifest) {
  if (manifest.projects.length !== 6 || manifest.expected.projectCount !== 6) fail('PROJECT_COUNT_INVALID', 'manifest must contain exactly six projects')
  if (new Set(manifest.projects.map((project) => project.slug)).size !== manifest.projects.length) fail('PROJECT_SLUG_DUPLICATE', 'manifest contains duplicate project slugs')
  if (manifest.projects.some((project) => project.centerSlug !== manifest.centerSlug)) fail('PROJECT_CENTER_INVALID', 'all projects must belong to the manifest center')
  const slugs = manifest.projects.map((project) => project.slug)
  if (slugs[0] !== 'zhixun-xianfeng' || slugs[1] !== 'deepseek-study') fail('PROJECT_ORDER_INVALID', '智巡先锋 and DeepSeek-Study must be first and second')
  const allStudents = new Set<string>()
  const stableKeys = new Set<string>()
  for (const project of manifest.projects) {
    if (!project.memberStudentIds.length || project.memberStudentIds.length !== project.memberNames.length) fail('PROJECT_MEMBER_REQUIRED', `${project.slug} has no complete member list`)
    if (new Set(project.memberStudentIds).size !== project.memberStudentIds.length) fail('PROJECT_MEMBER_DUPLICATE', `${project.slug} contains duplicate members`)
    if (project.media.filter((item) => item.role === 'cover').length !== 1) fail('PROJECT_COVER_REQUIRED', `${project.slug} must contain one cover`)
    if (project.media.filter((item) => item.role === 'detail').length > 12) fail('PROJECT_DETAIL_LIMIT_EXCEEDED', `${project.slug} contains more than twelve details`)
    for (const studentId of project.memberStudentIds) allStudents.add(studentId)
    for (const item of project.media) {
      if (stableKeys.has(item.stableKey)) fail('MEDIA_STABLE_KEY_DUPLICATE', item.stableKey)
      stableKeys.add(item.stableKey)
      if (item.module !== 'project' || item.projectSlug !== project.slug) fail('MEDIA_PROJECT_BINDING_INVALID', item.stableKey)
      if (item.processedMimeType === 'image/gif' || /\.gif$/i.test(item.processedPath)) fail('GIF_NOT_ALLOWED', item.processedPath)
      const file = localPath(item.processedPath); const info = await stat(file).catch(() => undefined)
      if (!info?.isFile()) fail('MEDIA_FILE_MISSING', file)
      if (info.size !== item.processedByteSize) fail('MEDIA_SIZE_CHANGED', file)
      const bytes = await readFile(file)
      if (hash(bytes) !== item.processedSha256) fail('MEDIA_HASH_CHANGED', file)
      if (info.size > 10 * 1024 * 1024) fail('MEDIA_SIZE_LIMIT_EXCEEDED', file)
    }
  }
  const relations = manifest.projects.reduce((total, project) => total + project.memberStudentIds.length, 0)
  if (relations !== manifest.expected.relationCount || allStudents.size !== manifest.expected.uniqueMemberCount) fail('MANIFEST_COUNTS_INVALID', `expected ${manifest.expected.uniqueMemberCount} people/${manifest.expected.relationCount} relations, got ${allStudents.size}/${relations}`)
  return { allStudents, relations }
}

async function resolveCenter(slug: string) {
  const response = await api('/api/v1/admin/organization/centers')
  const center = (response?.items ?? []).find((item: any) => item.slug === slug)
  if (!center?.id) fail('IMPORT_CENTER_NOT_FOUND', `center ${slug} is not available to the import account`)
  return String(center.id)
}

async function resolveMembers(studentIds: Set<string>, centerId: string) {
  const response = await api('/api/v1/admin/members')
  const rows = Array.isArray(response?.items) ? response.items : []
  const byStudentId = new Map(rows.map((row: any) => [String(row.studentId), row]))
  const result = new Map<string, string>()
  for (const studentId of studentIds) {
    const row = byStudentId.get(studentId)
    if (!row || row.status !== 'FORMAL_MEMBER' || !row.membership || row.membership.center?.id !== centerId || row.membership.endedAt) fail('PROJECT_MEMBER_FORMAL_REQUIRED', `student ${studentId} is not an active formal Baize member`)
    result.set(studentId, String(row.id))
  }
  return result
}

async function ensureBatch(manifest: Manifest, raw: string, accountId: string) {
  const manifestSha256 = hash(raw)
  const existing = await prisma.mediaImportBatch.findUnique({ where: { batchKey: manifest.batchId } })
  if (existing) {
    if (existing.manifestSha256 !== manifestSha256) fail('IMPORT_MANIFEST_CHANGED', `batch ${manifest.batchId} already exists with a different manifest`, 409)
    return existing
  }
  return prisma.mediaImportBatch.create({ data: {
    batchKey: manifest.batchId, manifestSha256, createdByAccountId: accountId,
    itemCount: manifest.items.length, status: 'RUNNING', startedAt: new Date(),
    items: { create: manifest.items.map((item) => ({ stableKey: item.stableKey, module: 'project', directory: item.projectSlug, role: item.role, sortOrder: item.sortOrder, sourcePath: item.sourcePath, sourceSha256: item.sourceSha256, contentStableKey: `project:${item.projectSlug}` })) },
  } })
}

async function listAdminProjects() { const response = await api('/api/v1/admin/projects'); return Array.isArray(response?.items) ? response.items : [] }

async function ensureProject(project: ManifestProject, centerId: string, memberIds: string[], existingProjects: any[]) {
  const existing = existingProjects.find((candidate) => candidate.slug === project.slug)
  if (existing) return existing
  return api('/api/v1/admin/projects', 'POST', {
    expectedVersion: 0, centerId, slug: project.slug, title: project.title, category: project.category,
    year: project.year, description: project.description, achievement: project.achievement,
    projectStage: project.projectStage, challenge: project.challenge, solution: project.solution,
    memberPersonIds: memberIds, displayOrder: project.displayOrder,
  }, true)
}

function aspect(item: ManifestItem) {
  const ratio = item.processedWidth / Math.max(1, item.processedHeight)
  return ratio >= 1.5 ? 'wide' : ratio <= 0.75 ? 'portrait' : 'landscape'
}

async function uploadAndBind(item: ManifestItem, project: ManifestProject, projectId: string, centerId: string, state: any) {
  if (state.attachmentId && ['ATTACHED', 'CONTENT_CREATED', 'PUBLISHED'].includes(state.status)) return String(state.attachmentId)
  const bytes = await readFile(localPath(item.processedPath))
  const intent = await api('/api/v1/admin/uploads/intents', 'POST', { expectedVersion: 0, centerId, fileName: basename(item.processedPath), mimeType: item.processedMimeType, byteSize: bytes.byteLength, checksumSha256: hash(bytes), kind: 'image' }, true)
  if (!intent?.upload?.url) fail('UPLOAD_DESTINATION_MISSING', 'upload intent did not return a destination', 503)
  const uploaded = await fetch(intent.upload.url, { method: 'PUT', headers: intent.upload.headers ?? {}, body: bytes as unknown as BodyInit })
  if (!uploaded.ok) fail('OBJECT_UPLOAD_FAILED', `object upload returned ${uploaded.status}`, uploaded.status)
  const completed = await api(`/api/v1/admin/uploads/${intent.id}/complete`, 'POST', { expectedVersion: intent.version, parts: [{ partNumber: 1, etag: uploaded.headers.get('etag') ?? item.processedSha256 }] }, true)
  const label = item.role === 'cover' ? `${project.title}项目封面` : `${project.title}项目详情素材${item.sortOrder + 1}`
  const attachment = await api('/api/v1/admin/media/attachments', 'POST', {
    uploadId: completed.id, expectedUploadVersion: completed.version, ownerType: 'project', ownerId: projectId, centerId,
    role: item.role, kind: 'image', title: label, caption: label, alt: label, aspect: aspect(item), sortOrder: item.role === 'cover' ? 0 : item.sortOrder,
  }, true)
  await prisma.mediaImportItem.update({ where: { id: state.id }, data: { attachmentId: attachment.id, status: 'ATTACHED', attemptCount: { increment: 1 }, errorCode: null, errorMessage: null } })
  return String(attachment.id)
}

async function importProject(manifestProject: ManifestProject, batchId: string, centerId: string, memberMap: Map<string, string>, existingProjects: any[]) {
  const states = await prisma.mediaImportItem.findMany({ where: { batchId, contentStableKey: manifestProject.stableKey }, orderBy: [{ role: 'asc' }, { sortOrder: 'asc' }] })
  const current = existingProjects.find((candidate) => candidate.slug === manifestProject.slug)
  if (current && states.length === manifestProject.media.length && states.every((state) => state.status === 'PUBLISHED')) return current
  const memberIds = manifestProject.memberStudentIds.map((studentId) => memberMap.get(studentId)!).filter(Boolean)
  let project = await ensureProject(manifestProject, centerId, memberIds, existingProjects)
  const attachmentIds: string[] = []
  for (const item of manifestProject.media) {
    const state = await prisma.mediaImportItem.findUniqueOrThrow({ where: { stableKey: item.stableKey } })
    attachmentIds.push(await uploadAndBind(item, manifestProject, String(project.id), centerId, state))
  }
  const cover = manifestProject.media.find((item) => item.role === 'cover')
  const details = manifestProject.media.filter((item) => item.role === 'detail').sort((a, b) => a.sortOrder - b.sortOrder)
    .map((item) => attachmentIds[manifestProject.media.findIndex((candidate) => candidate.stableKey === item.stableKey)])
  const updated = await api(`/api/v1/admin/projects/${project.id}`, 'PATCH', {
    expectedVersion: Number(project.version), centerId, slug: manifestProject.slug, title: manifestProject.title, category: manifestProject.category,
    year: manifestProject.year, description: manifestProject.description, achievement: manifestProject.achievement,
    projectStage: manifestProject.projectStage, challenge: manifestProject.challenge, solution: manifestProject.solution,
    memberPersonIds: memberIds, displayOrder: manifestProject.displayOrder,
    coverAttachmentId: cover ? attachmentIds[manifestProject.media.findIndex((candidate) => candidate.stableKey === cover.stableKey)] : undefined,
    detailAttachmentIds: details,
  }, true)
  project = updated
  if (manifestProject.publish) project = await api(`/api/v1/admin/projects/${project.id}/publish`, 'POST', { expectedVersion: Number(project.version) }, true)
  await prisma.mediaImportItem.updateMany({ where: { batchId, contentStableKey: manifestProject.stableKey }, data: { contentId: project.id, status: 'PUBLISHED', errorCode: null, errorMessage: null } })
  return project
}

function referenceFromDraftEntry(entry: any) {
  const slot = String(entry?.slot ?? '')
  const content = record(entry?.content)
  const sourceId = typeof content.slug === 'string' ? content.slug : typeof content.id === 'string' ? content.id : ''
  if (!sourceId) return null
  const entityType = slot === 'projects' ? 'project' : slot === 'activities' ? 'activity' : slot === 'gallery' ? 'gallery' : slot === 'resources' ? 'resource' : slot === 'flash' ? 'flash' : 'article'
  return { slot, position: Number(entry.position), entityType, sourceId }
}

async function configureHomepageProjects(manifest: Manifest) {
  const draft = record(await api('/api/v1/admin/portal/configuration/draft'))
  const existingEntries = Array.isArray(draft.entries) ? draft.entries.flatMap(referenceFromDraftEntry).filter(Boolean) : []
  const nonProjectEntries = existingEntries.filter((entry: any) => entry.slot !== 'projects')
  const projectEntries = manifest.projects.slice(0, 4).map((project, index) => ({ slot: 'projects', position: index + 1, entityType: 'project', sourceId: project.slug }))
  const entries = [...nonProjectEntries, ...projectEntries]
  const saved = await api('/api/v1/admin/portal/configuration/draft', 'PUT', { expectedVersion: Number(draft.version ?? 0), entries, visuals: draft.visuals ?? {} }, true)
  await api('/api/v1/admin/portal/configuration/publish', 'POST', { expectedVersion: Number(saved.version), confirmed: true }, true)
}

async function updateBatch(batchId: string, status?: 'COMPLETED' | 'FAILED') {
  const [completedCount, failedCount] = await Promise.all([
    prisma.mediaImportItem.count({ where: { batchId, status: 'PUBLISHED' } }),
    prisma.mediaImportItem.count({ where: { batchId, status: 'FAILED' } }),
  ])
  return prisma.mediaImportBatch.update({ where: { id: batchId }, data: { completedCount, failedCount, status: status ?? (failedCount ? 'FAILED' : 'RUNNING'), ...(status === 'COMPLETED' ? { completedAt: new Date() } : {}) } })
}

async function runImport(manifestPath: string) {
  const loaded = await loadManifest(manifestPath); const manifest = loaded.manifest
  await preflight(manifest); await login()
  const centerId = await resolveCenter(manifest.centerSlug)
  const session = record(await api('/api/v1/auth/session')); const accountId = String(record(session.account).id ?? '')
  if (!accountId) fail('AUTH_ACCOUNT_ID_MISSING', 'authenticated account id was not returned', 500)
  const memberMap = await resolveMembers(new Set(manifest.projects.flatMap((project) => project.memberStudentIds)), centerId)
  const batch = await ensureBatch(manifest, loaded.raw, accountId)
  if (batch.status === 'ROLLED_BACK') fail('IMPORT_BATCH_ROLLED_BACK', 'a rolled-back batch cannot be resumed', 409)
  const existingProjects = await listAdminProjects()
  let failed = false
  for (const project of manifest.projects) {
    try { await importProject(project, batch.id, centerId, memberMap, existingProjects) }
    catch (error) {
      failed = true
      const message = error instanceof Error ? error.message : String(error); const code = (error as ApiError)?.code ?? 'IMPORT_PROJECT_FAILED'
      const states = await prisma.mediaImportItem.findMany({ where: { batchId: batch.id, contentStableKey: project.stableKey } })
      await prisma.mediaImportItem.updateMany({ where: { id: { in: states.map((state) => state.id) } }, data: { status: 'FAILED', errorCode: code, errorMessage: message, attemptCount: { increment: 1 } } })
      process.stderr.write(`[${project.slug}] ${code}: ${message}\n`)
    }
    await updateBatch(batch.id)
  }
  if (!failed && process.env.HSD_IMPORT_CONFIGURE_PORTAL !== '0') await configureHomepageProjects(manifest)
  const final = await updateBatch(batch.id, failed ? 'FAILED' : 'COMPLETED')
  console.log(JSON.stringify({ batchId: manifest.batchId, status: final.status, completedItems: final.completedCount, failedItems: final.failedCount, projects: manifest.projects.length, relations: manifest.expected.relationCount }, null, 2))
  if (failed) process.exitCode = 1
}

async function verify(manifestPath: string) {
  const { manifest } = await loadManifest(manifestPath); await preflight(manifest)
  const response = await api('/api/v1/public/projects'); const items = Array.isArray(response?.items) ? response.items : []
  const bySlug = new Map(items.map((item: any) => [String(item.slug), item]))
  if (items.length !== 6) fail('PUBLIC_PROJECT_COUNT_INVALID', `public endpoint returned ${items.length} projects`)
  for (const project of manifest.projects) {
    const item = bySlug.get(project.slug); if (!item) fail('PUBLIC_PROJECT_MISSING', project.slug)
    if (item.category !== project.category || item.displayOrder !== project.displayOrder || item.memberCount !== project.memberStudentIds.length) fail('PUBLIC_PROJECT_CONTRACT_INVALID', project.slug)
    if (!Array.isArray(item.members) || item.members.some((member: any) => Object.keys(member).some((key) => key !== 'name'))) fail('PUBLIC_MEMBER_PRIVACY_INVALID', project.slug)
    if (item.members.map((member: any) => member.name).sort().join('|') !== [...project.memberNames].sort().join('|')) fail('PUBLIC_MEMBER_NAMES_INVALID', project.slug)
    const media = [item.cover, ...(Array.isArray(item.details) ? item.details : [])].filter(Boolean)
    if (!item.cover || media.some((entry: any) => String(entry.url ?? '').includes('.gif'))) fail('PUBLIC_MEDIA_INVALID', project.slug)
    for (const entry of media) {
      const response = await fetch(`${apiBase}${entry.url}`, { headers: { origin } })
      if (!response.ok) fail('PUBLIC_MEDIA_UNREADABLE', `${project.slug}: ${entry.url}`, response.status)
    }
  }
  const portal = await api('/api/v1/public/portal')
  const featured = Array.isArray(portal?.entries) ? portal.entries.find((entry: any) => entry.slot === 'projects' && entry.position === 1)?.content : null
  if (!featured || featured.slug !== 'zhixun-xianfeng') fail('PORTAL_FEATURED_PROJECT_INVALID', '智巡先锋 is not the first homepage project')
  console.log(JSON.stringify({ status: 'VERIFIED', projectCount: items.length, relationCount: manifest.expected.relationCount, order: items.map((item: any) => item.slug) }, null, 2))
}

async function rollback(manifestPath: string) {
  const { manifest } = await loadManifest(manifestPath); await login()
  const batch = await prisma.mediaImportBatch.findUnique({ where: { batchKey: manifest.batchId } }); if (!batch) fail('IMPORT_BATCH_NOT_FOUND', manifest.batchId, 404)
  const projects = await listAdminProjects()
  let count = 0
  for (const project of manifest.projects) {
    const current = projects.find((candidate) => candidate.slug === project.slug)
    if (current?.status === 'published') { await api(`/api/v1/admin/projects/${current.id}/offline`, 'POST', { expectedVersion: Number(current.version), reason: `rollback:${manifest.batchId}` }, true); count += 1 }
  }
  await prisma.mediaImportItem.updateMany({ where: { batchId: batch.id }, data: { status: 'ROLLED_BACK' } })
  await prisma.mediaImportBatch.update({ where: { id: batch.id }, data: { status: 'ROLLED_BACK', rolledBackAt: new Date() } })
  console.log(JSON.stringify({ batchId: manifest.batchId, status: 'ROLLED_BACK', projectCount: count }, null, 2))
}

async function main() {
  const command = process.argv[2] ?? 'dry-run'; const manifestPath = process.argv[3]
  if (!manifestPath) fail('MANIFEST_REQUIRED', 'a manifest path is required')
  if (command === 'plan' || command === 'dry-run') {
    const { manifest } = await loadManifest(manifestPath); const counts = await preflight(manifest)
    console.log(JSON.stringify({ batchId: manifest.batchId, status: 'PLANNED', projects: manifest.projects.length, uniqueMembers: counts.allStudents.size, relations: counts.relations, mediaItems: manifest.items.length, writes: 0 }, null, 2)); return
  }
  if (command === 'import' || command === 'resume') await runImport(manifestPath)
  else if (command === 'verify') { await login(); await verify(manifestPath) }
  else if (command === 'rollback') await rollback(manifestPath)
  else fail('UNSUPPORTED_COMMAND', command)
}

main().catch((error) => { const normalized = error as ApiError; console.error(`${normalized.code ?? 'IMPORT_FAILED'}: ${normalized.message}`); process.exitCode = 1 }).finally(async () => { await prisma.$disconnect() })

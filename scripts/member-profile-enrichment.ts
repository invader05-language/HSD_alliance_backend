import { createHash } from 'node:crypto'
import { basename, isAbsolute, relative, resolve, sep } from 'node:path'
import { readFile, realpath, stat } from 'node:fs/promises'
import { PrismaClient, type HonorDatePrecision } from '@prisma/client'
import {
  buildMemberProfilePlan,
  currentMemberProfileDatabase,
  hashMemberProfileSnapshot,
  readMemberProfileSnapshot,
  type MemberProfileImport,
  type MemberProfileManifest,
} from '../src/prisma/member-profile-enrichment'

export const CONFIRMATION = 'APPLY_MEMBER_ENRICHMENT_20260822'

type ApiError = Error & { code?: string; status?: number }
type CliArgs = { command: 'plan' | 'dry-run' | 'apply' | 'verify' | 'rollback' | 'help'; manifest?: string; expectedDatabase?: string; snapshotSha256?: string; backupPath?: string; backupSha256?: string }

const prisma = new PrismaClient()
const apiBase = (process.env.HSD_IMPORT_API_BASE ?? 'http://127.0.0.1:3001').replace(/\/$/, '')
const origin = process.env.HSD_IMPORT_ORIGIN ?? 'http://127.0.0.1:3000'
const account = process.env.HSD_IMPORT_ACCOUNT ?? 'integration-owner'
const password = process.env.HSD_IMPORT_PASSWORD ?? ''
let cookie = ''
let csrf = ''
let requestNumber = 0

const requestId = () => `member-enrichment-${Date.now()}-${requestNumber += 1}`
const hash = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex')
const asRecord = (value: unknown): Record<string, any> => value && typeof value === 'object' ? value as Record<string, any> : {}
const localPath = (value: string) => isAbsolute(value) ? value : resolve(process.cwd(), value)

function parseArgs(argv: string[]): CliArgs {
  const command = (argv[0] ?? 'help') as CliArgs['command']
  if (command === '--help' || command === '-h' || command === 'help') return { command: 'help' }
  if (!new Set(['plan', 'dry-run', 'apply', 'verify', 'rollback']).has(command)) throw new Error(`UNSUPPORTED_COMMAND:${command}`)
  const args: CliArgs = { command }
  for (let index = 1; index < argv.length; index += 1) {
    const flag = argv[index]; const value = argv[index + 1]
    if (!value || value.startsWith('--')) throw new Error(`MISSING_VALUE:${flag}`)
    if (flag === '--manifest') args.manifest = value
    else if (flag === '--expected-database') args.expectedDatabase = value
    else if (flag === '--snapshot-sha256') args.snapshotSha256 = value
    else if (flag === '--backup-path') args.backupPath = value
    else if (flag === '--backup-sha256') args.backupSha256 = value
    else throw new Error(`UNKNOWN_OPTION:${flag}`)
    index += 1
  }
  if (!args.manifest) throw new Error('MANIFEST_REQUIRED')
  return args
}

function help() {
  console.log(`Usage: pnpm member-enrichment <plan|dry-run|apply|verify|rollback> --manifest <path> [options]\n\nWrite gates: --expected-database must match current_database(); apply/rollback require HSD_MEMBER_ENRICHMENT_CONFIRM=${CONFIRMATION}. Production hsd also requires a verified backup under .tmp${sep}production-backups.\n`)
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
  if (body !== undefined) headers['content-type'] = 'application/json'
  const response = await fetch(`${apiBase}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  saveCookies(response)
  const text = await response.text(); let parsed: unknown
  try { parsed = text ? JSON.parse(text) : undefined } catch { parsed = text }
  if (!response.ok) {
    const record = asRecord(parsed); const nested = asRecord(record.error)
    const error = new Error(String(record.message ?? nested.message ?? response.statusText)) as ApiError
    error.code = String(record.code ?? nested.code ?? `HTTP_${response.status}`); error.status = response.status; throw error
  }
  return parsed
}

async function login() {
  if (!password) throw new Error('IMPORT_PASSWORD_REQUIRED')
  const response = await api('/api/v1/auth/login', 'POST', { account, password })
  if (response?.mustChangePassword) throw new Error('AUTH_PASSWORD_CHANGE_REQUIRED')
  if (typeof response?.csrfToken !== 'string') throw new Error('AUTH_CSRF_TOKEN_MISSING')
  csrf = response.csrfToken
}

async function loadManifest(manifestPath: string): Promise<{ manifest: MemberProfileManifest; raw: string; path: string }> {
  const path = resolve(manifestPath); const raw = await readFile(path, 'utf8'); const manifest = JSON.parse(raw) as MemberProfileManifest
  if (!manifest.batchKey || !Array.isArray(manifest.members) || !manifest.members.length) throw new Error('MANIFEST_INVALID')
  return { manifest, raw, path }
}

async function validateFiles(manifest: MemberProfileManifest) {
  for (const member of manifest.members) {
    if (!member.avatar) continue
    const path = localPath(member.avatar.path); const info = await stat(path).catch(() => undefined)
    if (!info?.isFile()) throw new Error(`AVATAR_FILE_MISSING:${path}`)
    if (info.size !== member.avatar.byteSize) throw new Error(`AVATAR_SIZE_CHANGED:${member.studentId}`)
    const bytes = await readFile(path)
    if (hash(bytes) !== member.avatar.sha256) throw new Error(`AVATAR_HASH_CHANGED:${member.studentId}`)
  }
}

async function backupGate(args: CliArgs, database: string) {
  if (database !== 'hsd') return
  if (!args.backupPath || !args.backupSha256) throw new Error('PRODUCTION_BACKUP_REQUIRED')
  const root = await realpath(resolve(process.cwd(), '.tmp', 'production-backups')).catch(() => { throw new Error('PRODUCTION_BACKUP_ROOT_MISSING') })
  const backup = await realpath(resolve(process.cwd(), args.backupPath)).catch(() => { throw new Error('PRODUCTION_BACKUP_MISSING') })
  const rel = relative(root, backup)
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error('PRODUCTION_BACKUP_OUTSIDE_ALLOWED_ROOT')
  if (hash(await readFile(backup)) !== args.backupSha256) throw new Error('PRODUCTION_BACKUP_HASH_MISMATCH')
}

async function ensureBatch(manifest: MemberProfileManifest, raw: string, accountId: string) {
  const existing = await prisma.mediaImportBatch.findUnique({ where: { batchKey: manifest.batchKey } })
  const manifestSha256 = hash(raw)
  if (existing) {
    if (existing.manifestSha256 !== manifestSha256) throw new Error('IMPORT_MANIFEST_CHANGED')
    return existing
  }
  const items = manifest.members.filter((member) => member.avatar).map((member) => ({
    stableKey: `${manifest.batchKey}:avatar:${member.studentId}`,
    module: 'member-avatar', directory: member.studentId, role: 'avatar', sortOrder: 0,
    sourcePath: member.avatar!.path, sourceSha256: member.avatar!.sha256, contentStableKey: `member:${member.studentId}`,
  }))
  return prisma.mediaImportBatch.create({ data: { batchKey: manifest.batchKey, manifestSha256, createdByAccountId: accountId, itemCount: items.length, status: 'RUNNING', startedAt: new Date(), items: { create: items } } })
}

async function resolveCenters(manifest: MemberProfileManifest) {
  const response = await api('/api/v1/admin/organization/centers')
  const centers = new Map((response?.items ?? []).map((item: any) => [String(item.slug), String(item.id)]))
  const ids = new Map<string, string>()
  for (const member of manifest.members) { const id = centers.get(member.centerSlug); if (!id) throw new Error(`CENTER_NOT_FOUND:${member.centerSlug}`); ids.set(member.centerSlug, id) }
  return ids
}

async function uploadAvatar(member: MemberProfileImport, centerId: string) {
  if (!member.avatar) return undefined
  const bytes = await readFile(localPath(member.avatar.path))
  const intent = await api('/api/v1/admin/uploads/intents', 'POST', { expectedVersion: 0, centerId, fileName: basename(member.avatar.path), mimeType: member.avatar.mimeType, byteSize: bytes.byteLength, checksumSha256: member.avatar.sha256, kind: 'image' }, true)
  if (!intent?.upload?.url) throw new Error(`UPLOAD_DESTINATION_MISSING:${member.studentId}`)
  const uploaded = await fetch(intent.upload.url, { method: 'PUT', headers: intent.upload.headers ?? {}, body: bytes as unknown as BodyInit })
  if (!uploaded.ok) throw new Error(`OBJECT_UPLOAD_FAILED:${member.studentId}:${uploaded.status}`)
  const complete = await api(`/api/v1/admin/uploads/${intent.id}/complete`, 'POST', { expectedVersion: intent.version, parts: [{ partNumber: 1, etag: uploaded.headers.get('etag') ?? member.avatar.sha256 }] }, true)
  const asset = await prisma.mediaAsset.findUnique({ where: { uploadId: String(complete.id) }, select: { id: true, status: true } })
  if (!asset || asset.status !== 'READY') throw new Error(`AVATAR_ASSET_NOT_READY:${member.studentId}`)
  return asset.id
}

async function applyDatabase(manifest: MemberProfileManifest, batchKey: string, actorId: string, snapshotSha256: string, avatarAssetIds: Map<string, string>) {
  return prisma.$transaction(async (tx) => {
    const snapshot = await readMemberProfileSnapshot(tx, manifest)
    if (hashMemberProfileSnapshot(snapshot) !== snapshotSha256) throw new Error('SNAPSHOT_CONFLICT')
    const byStudentId = new Map(snapshot.map((person) => [person.studentId, person]))
    let honorCount = 0; let avatarCount = 0
    for (const member of manifest.members) {
      const person = byStudentId.get(member.studentId); if (!person) throw new Error(`MEMBER_NOT_FOUND:${member.studentId}`)
      const avatarAssetId = avatarAssetIds.get(member.studentId)
      if (avatarAssetId && !person.avatarAssetId) {
        const before = { avatarAssetId: person.avatarAssetId, avatarApproved: person.avatarApproved }
        await tx.person.update({ where: { id: person.personId }, data: { avatarAssetId, avatarApproved: true } })
        await tx.auditEvent.create({ data: { actorAccountId: actorId, actorType: 'ACCOUNT', action: 'member.enrichment.applied', targetType: 'Person', targetId: person.personId, before, after: { batchKey, avatarAssetId, avatarApproved: true }, reason: batchKey, requestId: requestId() } })
        avatarCount += 1
      }
      const importedKeys = new Set(person.importedHonorKeys)
      for (const honor of member.honors) {
        const proofReference = `member-enrichment:${batchKey}:${honor.stableKey}`
        if (importedKeys.has(proofReference)) continue
        const created = await tx.honor.create({ data: {
          publicId: `hon_${createHash('sha256').update(proofReference).digest('base64url').slice(0, 24)}`,
          personId: person.personId,
          centerId: (await tx.center.findUniqueOrThrow({ where: { slug: member.centerSlug }, select: { id: true } })).id,
          title: honor.title.trim(), type: honor.type.trim(), description: honor.description.trim(), awardedAt: new Date(`${honor.awardedAt}T00:00:00.000Z`),
          awardedDatePrecision: honor.awardedDatePrecision, proofReference, publicConsent: true, status: 'APPROVED', reviewedByAccountId: actorId, reviewedAt: new Date(),
        } })
        await tx.auditEvent.create({ data: { actorAccountId: actorId, actorType: 'ACCOUNT', action: 'member.enrichment.applied', targetType: 'Honor', targetId: created.id, after: { batchKey, studentId: member.studentId, stableKey: honor.stableKey, awardedDatePrecision: honor.awardedDatePrecision }, reason: batchKey, requestId: requestId() } })
        honorCount += 1
      }
    }
    return { honorCount, avatarCount }
  })
}

async function verify(manifest: MemberProfileManifest) {
  const snapshot = await readMemberProfileSnapshot(prisma, manifest); const byStudentId = new Map(snapshot.map((person) => [person.studentId, person])); const errors: string[] = []
  for (const member of manifest.members) {
    const person = byStudentId.get(member.studentId); if (!person) { errors.push(`MEMBER_NOT_FOUND:${member.studentId}`); continue }
    if (member.avatar && (!person.avatarAssetId || !person.avatarApproved)) errors.push(`AVATAR_NOT_PUBLISHED:${member.studentId}`)
    for (const honor of member.honors) if (!person.importedHonorKeys.includes(`member-enrichment:${manifest.batchKey}:${honor.stableKey}`)) errors.push(`HONOR_NOT_IMPORTED:${member.studentId}:${honor.stableKey}`)
  }
  console.log(JSON.stringify({ status: errors.length ? 'FAILED' : 'VERIFIED', batchKey: manifest.batchKey, memberCount: manifest.members.length, avatarCount: manifest.members.filter((member) => member.avatar).length, honorCount: manifest.members.reduce((total, member) => total + member.honors.length, 0), errors }, null, 2))
  return errors.length === 0
}

async function rollback(manifest: MemberProfileManifest, actorId: string) {
  const events = await prisma.auditEvent.findMany({ where: { action: 'member.enrichment.applied', reason: manifest.batchKey }, orderBy: { createdAt: 'desc' } })
  const result = await prisma.$transaction(async (tx) => {
    let honors = 0; let avatars = 0
    for (const event of events) {
      const after = asRecord(event.after)
      if (event.targetType === 'Honor') {
        const honor = await tx.honor.findUnique({ where: { id: event.targetId }, select: { id: true, proofReference: true } })
        if (honor?.proofReference.startsWith(`member-enrichment:${manifest.batchKey}:`)) { await tx.honor.delete({ where: { id: honor.id } }); honors += 1 }
      } else if (event.targetType === 'Person' && after.batchKey === manifest.batchKey) {
        const before = asRecord(event.before)
        await tx.person.update({ where: { id: event.targetId }, data: { avatarAssetId: typeof before.avatarAssetId === 'string' ? before.avatarAssetId : null, avatarApproved: Boolean(before.avatarApproved) } })
        avatars += 1
      }
    }
    await tx.auditEvent.create({ data: { actorAccountId: actorId, actorType: 'ACCOUNT', action: 'member.enrichment.rolled_back', targetType: 'MemberEnrichmentBatch', targetId: manifest.batchKey, reason: manifest.batchKey, after: { honors, avatars }, requestId: requestId() } })
    return { honors, avatars }
  })
  console.log(JSON.stringify({ status: 'ROLLED_BACK', batchKey: manifest.batchKey, ...result }, null, 2))
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  const args = parseArgs(argv)
  if (args.command === 'help') { help(); return 0 }
  const loaded = await loadManifest(args.manifest!)
  await validateFiles(loaded.manifest)
  const database = await currentMemberProfileDatabase(prisma)
  if (args.expectedDatabase && args.expectedDatabase !== database) throw new Error('DATABASE_NOT_ALLOWED')
  const snapshot = await readMemberProfileSnapshot(prisma, loaded.manifest)
  const plan = buildMemberProfilePlan(loaded.manifest, snapshot)
  if (args.command === 'plan' || args.command === 'dry-run') {
    console.log(JSON.stringify({ database, batchKey: loaded.manifest.batchKey, ...plan, actions: plan.ok ? { avatars: plan.avatarCount, honors: plan.honorCount } : [], writes: 0 }, null, 2)); return plan.ok ? 0 : 2
  }
  if (!plan.ok) throw new Error(`PREFLIGHT_FAILED:${JSON.stringify(plan.errors)}`)
  if (args.command === 'verify') return await verify(loaded.manifest) ? 0 : 2
  if (args.command === 'apply' || args.command === 'rollback') {
    if (args.expectedDatabase !== database) throw new Error('DATABASE_NOT_ALLOWED')
    if (process.env.HSD_MEMBER_ENRICHMENT_CONFIRM !== CONFIRMATION) throw new Error('CONFIRMATION_REQUIRED')
    await backupGate(args, database); await login()
    const session = asRecord(await api('/api/v1/auth/session')); const actorId = String(asRecord(session.account).id ?? '')
    if (!actorId) throw new Error('AUTH_ACCOUNT_ID_MISSING')
    if (args.command === 'rollback') { await rollback(loaded.manifest, actorId); return 0 }
    if (args.snapshotSha256 !== plan.snapshotSha256) throw new Error('SNAPSHOT_CONFLICT')
    const centers = await resolveCenters(loaded.manifest)
    const batch = await ensureBatch(loaded.manifest, loaded.raw, actorId)
    const avatarAssetIds = new Map<string, string>()
    for (const member of loaded.manifest.members) {
      const current = snapshot.find((person) => person.studentId === member.studentId)
      if (member.avatar && current && !current.avatarAssetId) {
        const stableKey = `${loaded.manifest.batchKey}:avatar:${member.studentId}`
        const state = await prisma.mediaImportItem.findUnique({ where: { stableKey }, select: { attachmentId: true, status: true } })
        if (state?.attachmentId && ['ATTACHED', 'CONTENT_CREATED', 'PUBLISHED'].includes(state.status)) {
          avatarAssetIds.set(member.studentId, state.attachmentId)
        } else {
          const assetId = await uploadAvatar(member, centers.get(member.centerSlug)!)
          if (assetId) {
            avatarAssetIds.set(member.studentId, assetId)
            await prisma.mediaImportItem.update({ where: { stableKey }, data: { attachmentId: assetId, contentId: current.personId, status: 'ATTACHED', attemptCount: { increment: 1 }, errorCode: null, errorMessage: null } })
          }
        }
      }
    }
    const result = await applyDatabase(loaded.manifest, batch.batchKey, actorId, plan.snapshotSha256, avatarAssetIds)
    await prisma.mediaImportItem.updateMany({ where: { batchId: batch.id }, data: { status: 'PUBLISHED' } })
    await prisma.mediaImportBatch.update({ where: { id: batch.id }, data: { status: 'COMPLETED', completedCount: avatarAssetIds.size, completedAt: new Date() } })
    console.log(JSON.stringify({ status: 'APPLIED', database, batchKey: loaded.manifest.batchKey, ...result }, null, 2)); return 0
  }
  throw new Error('UNSUPPORTED_COMMAND')
}

if (require.main === module) void main().catch((error) => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }).finally(async () => { await prisma.$disconnect() })

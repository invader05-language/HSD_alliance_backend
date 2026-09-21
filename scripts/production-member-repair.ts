import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Prisma, PrismaClient } from '@prisma/client'
import { PasswordService } from '../src/auth/password.service'
import { INITIAL_PASSWORD } from '../src/auth/password-policy'

type RepairRow = {
  studentId: string
  personId: string
  expectedVersion: number
  name: string
  className: string
  sourceRow: number
  matchType: 'student-id' | 'exception'
}

type IdentifierCorrection = {
  personId: string
  accountId: string
  oldStudentId: string
  newStudentId: string
  expectedPersonVersion: number
  expectedAccountVersion: number
  name: string
  className: string
  sourceRow: number
}

type RegistrationRow = {
  studentId: string
  name: string
  grade: string
  className: string
  sourceRow: number
}

type Manifest = {
  source: { originalFileSha256: string; supplementalFileSha256: string; generatedAt: string }
  repairs: RepairRow[]
  identifierCorrections: IdentifierCorrection[]
  registrations: RegistrationRow[]
}

type Command = 'dry-run' | 'apply'

const APPLY_CONFIRMATION = 'APPLY_HSD_MEMBER_REPAIR_20260921'
const prisma = new PrismaClient()
const hasReplacement = (value: string | null | undefined) => Boolean(value?.includes('\uFFFD'))
const requestId = () => `production-member-repair-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

function parseArgs(argv: string[]): { command: Command; manifest: string } {
  const command = argv[0] as Command | undefined
  if (command !== 'dry-run' && command !== 'apply') throw new Error('USAGE: production-member-repair.ts <dry-run|apply> --manifest <path>')
  const flagIndex = argv.indexOf('--manifest')
  const manifest = flagIndex >= 0 ? argv[flagIndex + 1] : undefined
  if (!manifest) throw new Error('MANIFEST_REQUIRED')
  return { command, manifest: resolve(manifest) }
}

async function loadManifest(path: string): Promise<Manifest> {
  const raw = await readFile(path, 'utf8')
  const manifest = JSON.parse(raw) as Manifest
  if (!manifest.source?.originalFileSha256 || !manifest.source?.supplementalFileSha256) throw new Error('MANIFEST_SOURCE_HASHES_REQUIRED')
  if (!Array.isArray(manifest.repairs) || !Array.isArray(manifest.identifierCorrections) || !Array.isArray(manifest.registrations)) throw new Error('MANIFEST_SHAPE_INVALID')
  return manifest
}

async function currentDatabase(): Promise<string> {
  const rows = await prisma.$queryRaw<Array<{ database: string }>>`SELECT current_database() AS database`
  return rows[0]?.database ?? ''
}

async function inspect(manifest: Manifest) {
  const people = await prisma.person.findMany({
    where: { id: { in: [...new Set([...manifest.repairs.map((row) => row.personId), ...manifest.identifierCorrections.map((row) => row.personId)])] } },
    select: { id: true, studentId: true, name: true, className: true, version: true, account: { select: { id: true, username: true, version: true } } },
  })
  const byId = new Map(people.map((person) => [person.id, person]))
  const repairs = manifest.repairs.map((row) => {
    const person = byId.get(row.personId)
    if (!person || person.studentId !== row.studentId) return { ...row, status: 'conflict' as const, reason: 'PERSON_NOT_FOUND_OR_STUDENT_ID_CHANGED' }
    if (person.name === row.name && person.className === row.className) return { ...row, status: 'already_repaired' as const }
    if (person.version !== row.expectedVersion || (!hasReplacement(person.name) && !hasReplacement(person.className))) return { ...row, status: 'conflict' as const, reason: 'VERSION_OR_SOURCE_TEXT_CHANGED' }
    return { ...row, status: 'ready' as const, before: { name: person.name, className: person.className, version: person.version } }
  })
  const corrections = manifest.identifierCorrections.map((row) => {
    const person = byId.get(row.personId)
    if (!person || !person.account || person.account.id !== row.accountId) return { ...row, status: 'conflict' as const, reason: 'PERSON_OR_ACCOUNT_NOT_FOUND' }
    if (person.studentId === row.newStudentId && person.account.username === row.newStudentId) return { ...row, status: 'already_corrected' as const }
    if (person.studentId !== row.oldStudentId || person.account.username !== row.oldStudentId || person.version !== row.expectedPersonVersion || person.account.version !== row.expectedAccountVersion) return { ...row, status: 'conflict' as const, reason: 'IDENTIFIER_VERSION_OR_VALUE_CHANGED' }
    return { ...row, status: 'ready' as const, before: { studentId: person.studentId, username: person.account.username, name: person.name, className: person.className } }
  })
  const existing = await prisma.person.findMany({ where: { studentId: { in: manifest.registrations.map((row) => row.studentId) } }, select: { studentId: true, name: true, grade: true, className: true, status: true, account: { select: { username: true, status: true, adminLevel: true, mustChangePassword: true } } } })
  const existingById = new Map(existing.map((row) => [row.studentId, row]))
  const registrations = manifest.registrations.map((row) => {
    const current = existingById.get(row.studentId)
    if (!current) return { ...row, status: 'ready' as const }
    if (current.name === row.name && current.grade === row.grade && current.className === row.className && current.status === 'PREPARATORY' && current.account?.username === row.studentId && current.account.status === 'ENABLED' && current.account.adminLevel === 'MEMBER' && current.account.mustChangePassword) return { ...row, status: 'already_registered' as const }
    return { ...row, status: 'duplicate' as const }
  })
  return { repairs, corrections, registrations }
}

function summary(result: Awaited<ReturnType<typeof inspect>>) {
  return {
    repairs: {
      total: result.repairs.length,
      ready: result.repairs.filter((row) => row.status === 'ready').length,
      alreadyRepaired: result.repairs.filter((row) => row.status === 'already_repaired').length,
      conflicts: result.repairs.filter((row) => row.status === 'conflict').length,
    },
    identifierCorrections: {
      total: result.corrections.length,
      ready: result.corrections.filter((row) => row.status === 'ready').length,
      alreadyCorrected: result.corrections.filter((row) => row.status === 'already_corrected').length,
      conflicts: result.corrections.filter((row) => row.status === 'conflict').length,
    },
    registrations: {
      total: result.registrations.length,
      ready: result.registrations.filter((row) => row.status === 'ready').length,
      alreadyRegistered: result.registrations.filter((row) => row.status === 'already_registered').length,
      duplicates: result.registrations.filter((row) => row.status === 'duplicate').length,
    },
    conflicts: [...result.repairs, ...result.corrections, ...result.registrations].filter((row) => row.status === 'conflict' || row.status === 'duplicate'),
  }
}

async function apply(manifest: Manifest, result: Awaited<ReturnType<typeof inspect>>) {
  if (process.env.HSD_MEMBER_REPAIR_CONFIRM !== APPLY_CONFIRMATION) throw new Error('APPLY_CONFIRMATION_REQUIRED')
  if (await currentDatabase() !== 'hsd') throw new Error('PRODUCTION_DATABASE_REQUIRED')
  if (summary(result).conflicts.length) throw new Error('DRY_RUN_CONFLICTS_PRESENT')
  const passwordHash = await new PasswordService().hash(INITIAL_PASSWORD)
  const now = new Date()
  return prisma.$transaction(async (tx) => {
    let repairedMembers = 0
    let repairedSnapshots = 0
    let correctedIdentifiers = 0
    let createdRegistrations = 0
    for (const row of result.repairs.filter((item) => item.status === 'ready')) {
      const person = await tx.person.findUniqueOrThrow({ where: { id: row.personId }, select: { id: true, studentId: true, name: true, className: true, version: true } })
      if (person.studentId !== row.studentId || person.version !== row.expectedVersion || (!hasReplacement(person.name) && !hasReplacement(person.className))) throw new Error(`REPAIR_CONFLICT:${row.studentId}`)
      await tx.person.update({ where: { id: person.id }, data: { name: row.name, className: row.className, version: { increment: 1 } } })
      const applications = await tx.recruitmentApplication.findMany({ where: { personId: person.id }, select: { id: true, version: true, applicantProfileSnapshot: true } })
      for (const application of applications) {
        const snapshot = application.applicantProfileSnapshot as Record<string, unknown>
        if (snapshot.studentId !== row.studentId || (!hasReplacement(String(snapshot.name ?? '')) && !hasReplacement(String(snapshot.className ?? '')))) continue
        const nextSnapshot = { ...snapshot, name: row.name, className: row.className }
        await tx.recruitmentApplication.update({ where: { id: application.id }, data: { applicantProfileSnapshot: nextSnapshot as Prisma.InputJsonValue, version: { increment: 1 } } })
        repairedSnapshots += 1
        await tx.auditEvent.create({ data: { actorType: 'SYSTEM', action: 'member.profile_repair_applied', targetType: 'recruitment_application', targetId: application.id, before: { name: String(snapshot.name ?? ''), className: String(snapshot.className ?? '') }, after: { name: row.name, className: row.className }, reason: 'authoritative-source-repair', requestId: requestId() } })
      }
      await tx.auditEvent.create({ data: { actorType: 'SYSTEM', action: 'member.profile_repair_applied', targetType: 'person', targetId: person.id, before: { studentId: person.studentId, name: person.name, className: person.className, version: person.version }, after: { studentId: row.studentId, name: row.name, className: row.className, sourceRow: row.sourceRow, matchType: row.matchType }, reason: 'authoritative-source-repair', requestId: requestId() } })
      repairedMembers += 1
    }
    for (const row of result.corrections.filter((item) => item.status === 'ready')) {
      const person = await tx.person.findUniqueOrThrow({ where: { id: row.personId }, select: { id: true, studentId: true, name: true, className: true, version: true, account: { select: { id: true, username: true, version: true } } } })
      if (!person.account || person.studentId !== row.oldStudentId || person.account.username !== row.oldStudentId || person.version !== row.expectedPersonVersion || person.account.version !== row.expectedAccountVersion) throw new Error(`IDENTIFIER_CONFLICT:${row.oldStudentId}`)
      await tx.person.update({ where: { id: person.id }, data: { studentId: row.newStudentId, name: row.name, className: row.className, version: { increment: 1 } } })
      await tx.account.update({ where: { id: person.account.id }, data: { username: row.newStudentId, version: { increment: 1 } } })
      await tx.session.updateMany({ where: { accountId: person.account.id, revokedAt: null }, data: { revokedAt: now } })
      await tx.auditEvent.create({ data: { actorType: 'SYSTEM', action: 'member.student_id_corrected', targetType: 'person', targetId: person.id, before: { studentId: person.studentId, username: person.account.username, name: person.name, className: person.className }, after: { studentId: row.newStudentId, username: row.newStudentId, name: row.name, className: row.className, sourceRow: row.sourceRow }, reason: 'authoritative-source-correction', requestId: requestId() } })
      correctedIdentifiers += 1
    }
    for (const row of result.registrations.filter((item) => item.status === 'ready')) {
      const person = await tx.person.create({ data: { studentId: row.studentId, name: row.name, grade: row.grade, className: row.className, status: 'PREPARATORY' } })
      const account = await tx.account.create({ data: { personId: person.id, username: row.studentId, passwordHash, status: 'ENABLED', adminLevel: 'MEMBER', mustChangePassword: true } })
      await tx.auditEvent.create({ data: { actorType: 'SYSTEM', action: 'member.imported', targetType: 'person', targetId: person.id, after: { personId: person.id, accountId: account.id, username: account.username, status: person.status, sourceRow: row.sourceRow }, reason: 'supplemental-registration', requestId: requestId() } })
      createdRegistrations += 1
    }
    return { repairedMembers, repairedSnapshots, correctedIdentifiers, createdRegistrations }
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const manifest = await loadManifest(args.manifest)
  const result = await inspect(manifest)
  console.log(JSON.stringify({ command: args.command, manifest: args.manifest, database: await currentDatabase(), source: manifest.source, summary: summary(result) }, null, 2))
  if (args.command === 'apply') console.log(JSON.stringify({ applied: await apply(manifest, result) }, null, 2))
}

void main().catch((error: unknown) => { console.error(error instanceof Error ? error.message : 'Production member repair failed'); process.exitCode = 1 }).finally(() => prisma.$disconnect())

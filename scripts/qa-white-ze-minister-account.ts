import { Prisma, PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { PasswordService } from '../dist/auth/password.service'

export const QA_WHITE_ZE_MINISTER_TARGET = {
  username: '202699990010',
  studentId: '999900000010',
  name: 'QA 白泽开发中心部长',
  grade: '2026',
  className: 'QA 测试班',
  centerSlug: 'baize-development',
  positionType: 'CENTER_MINISTER' as const,
  membershipDuty: 'CORE' as const,
  membershipSource: 'DIRECT_ENTRY' as const,
  personStatus: 'FORMAL_MEMBER' as const,
  adminLevel: 'ADMIN' as const,
  accountStatus: 'ENABLED' as const,
  mustChangePassword: false,
  publicProfileEnabled: false,
  appointedByUsername: 'qa-owner',
} as const

export type QaWhiteZeMinisterSnapshot = {
  database: string
  center: { id: string; slug: string; active: boolean } | null
  qaOwner: { id: string; username: string; status: string; adminLevel: string } | null
  person: {
    id: string
    studentId: string
    name: string
    grade: string
    className: string
    status: string
    publicProfileEnabled: boolean
  } | null
  account: {
    id: string
    username: string
    personId: string
    status: string
    adminLevel: string
    adminCenterId: string | null
    mustChangePassword: boolean
  } | null
  membership: {
    personId: string
    centerId: string
    duty: string
    source: string
    endedAt: Date | string | null
  } | null
  positions: Array<{
    id: string
    personId: string
    type: string
    centerId: string | null
    revokedAt: Date | string | null
  }>
}

export type QaWhiteZeMinisterPlan = {
  status: 'READY' | 'NO_CHANGE'
  actions: string[]
  target: Pick<typeof QA_WHITE_ZE_MINISTER_TARGET, 'username' | 'studentId' | 'centerSlug'>
}

const CREATION_ACTIONS = [
  'CREATE_PERSON',
  'CREATE_CENTER_MEMBERSHIP',
  'CREATE_ACCOUNT',
  'CREATE_CENTER_MINISTER_POSITION',
  'CREATE_AUDIT_EVENT',
] as const

export function assertQaWhiteZeMinisterDatabase(database: string): asserts database is 'hsd_test' {
  if (database !== 'hsd_test') throw new Error('QA white-ze minister account is restricted to hsd_test')
}

export function databaseNameFromUrl(value = process.env.DATABASE_URL): string {
  if (!value) throw new Error('DATABASE_URL is required')
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new Error('DATABASE_URL must be a valid PostgreSQL URL')
  }
  const database = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''))
  if (!database || database.includes('/')) throw new Error('DATABASE_URL must target a named database')
  return database
}

export function buildQaWhiteZeMinisterPlan(snapshot: QaWhiteZeMinisterSnapshot): QaWhiteZeMinisterPlan {
  assertQaWhiteZeMinisterDatabase(snapshot.database)

  if (snapshot.account && !isExpectedAccount(snapshot.account, snapshot)) {
    throw new Error('ACCOUNT_CONFLICT: existing account does not match the approved QA identity')
  }
  if (snapshot.person && !isExpectedPerson(snapshot.person)) {
    throw new Error('PERSON_CONFLICT: existing person does not match the approved QA identity')
  }
  if (snapshot.account || snapshot.person) {
    if (!isCompleteGraph(snapshot)) throw new Error('IDENTITY_GRAPH_INCOMPLETE: refusing partial account graph')
    return { status: 'NO_CHANGE', actions: [], target: targetSummary() }
  }
  if (snapshot.membership || snapshot.positions.length > 0) {
    throw new Error('RELATIONSHIP_CONFLICT: target relationships exist without an exact account graph')
  }
  if (!snapshot.center || snapshot.center.slug !== QA_WHITE_ZE_MINISTER_TARGET.centerSlug || !snapshot.center.active) {
    throw new Error('CENTER_MISSING_OR_INACTIVE: baize-development must exist and be active')
  }
  if (!snapshot.qaOwner || snapshot.qaOwner.status !== 'ENABLED' || snapshot.qaOwner.adminLevel !== 'OWNER') {
    throw new Error('QA_OWNER_MISSING_OR_INVALID: enabled qa-owner is required as appointing account')
  }
  return { status: 'READY', actions: [...CREATION_ACTIONS], target: targetSummary() }
}

function targetSummary(): QaWhiteZeMinisterPlan['target'] {
  return {
    username: QA_WHITE_ZE_MINISTER_TARGET.username,
    studentId: QA_WHITE_ZE_MINISTER_TARGET.studentId,
    centerSlug: QA_WHITE_ZE_MINISTER_TARGET.centerSlug,
  }
}

function isExpectedPerson(person: NonNullable<QaWhiteZeMinisterSnapshot['person']>): boolean {
  return person.studentId === QA_WHITE_ZE_MINISTER_TARGET.studentId
    && person.name === QA_WHITE_ZE_MINISTER_TARGET.name
    && person.grade === QA_WHITE_ZE_MINISTER_TARGET.grade
    && person.className === QA_WHITE_ZE_MINISTER_TARGET.className
    && person.status === QA_WHITE_ZE_MINISTER_TARGET.personStatus
    && person.publicProfileEnabled === QA_WHITE_ZE_MINISTER_TARGET.publicProfileEnabled
}

function isExpectedAccount(
  account: NonNullable<QaWhiteZeMinisterSnapshot['account']>,
  snapshot: QaWhiteZeMinisterSnapshot,
): boolean {
  return account.username === QA_WHITE_ZE_MINISTER_TARGET.username
    && account.personId === snapshot.person?.id
    && account.status === QA_WHITE_ZE_MINISTER_TARGET.accountStatus
    && account.adminLevel === QA_WHITE_ZE_MINISTER_TARGET.adminLevel
    && account.adminCenterId === snapshot.center?.id
    && account.mustChangePassword === QA_WHITE_ZE_MINISTER_TARGET.mustChangePassword
}

function isCompleteGraph(snapshot: QaWhiteZeMinisterSnapshot): boolean {
  if (!snapshot.center || !snapshot.center.active || !snapshot.qaOwner) return false
  if (!snapshot.person || !isExpectedPerson(snapshot.person) || !snapshot.account) return false
  if (!isExpectedAccount(snapshot.account, snapshot)) return false
  if (!snapshot.membership || snapshot.membership.personId !== snapshot.person.id || snapshot.membership.centerId !== snapshot.center.id || snapshot.membership.duty !== QA_WHITE_ZE_MINISTER_TARGET.membershipDuty || snapshot.membership.source !== QA_WHITE_ZE_MINISTER_TARGET.membershipSource || snapshot.membership.endedAt !== null) return false
  const activePositions = snapshot.positions.filter((position) => position.revokedAt === null)
  return activePositions.length === 1
    && activePositions[0].personId === snapshot.person.id
    && activePositions[0].type === QA_WHITE_ZE_MINISTER_TARGET.positionType
    && activePositions[0].centerId === snapshot.center.id
}

type QaWhiteZeMinisterDatabase = Pick<PrismaClient, 'account' | 'center' | 'person'> & {
  centerMembership: PrismaClient['centerMembership']
  organizationPosition: PrismaClient['organizationPosition']
  $queryRaw<T>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>
}

async function currentDatabase(db: QaWhiteZeMinisterDatabase): Promise<string> {
  const rows = await db.$queryRaw<Array<{ database: string }>>`SELECT current_database() AS database`
  return rows[0]?.database ?? ''
}

async function readSnapshot(db: QaWhiteZeMinisterDatabase): Promise<QaWhiteZeMinisterSnapshot> {
  const [center, qaOwner, person, account] = await Promise.all([
    db.center.findUnique({ where: { slug: QA_WHITE_ZE_MINISTER_TARGET.centerSlug }, select: { id: true, slug: true, active: true } }),
    db.account.findUnique({ where: { username: QA_WHITE_ZE_MINISTER_TARGET.appointedByUsername }, select: { id: true, username: true, status: true, adminLevel: true } }),
    db.person.findUnique({ where: { studentId: QA_WHITE_ZE_MINISTER_TARGET.studentId }, select: { id: true, studentId: true, name: true, grade: true, className: true, status: true, publicProfileEnabled: true } }),
    db.account.findUnique({ where: { username: QA_WHITE_ZE_MINISTER_TARGET.username }, select: { id: true, username: true, personId: true, status: true, adminLevel: true, adminCenterId: true, mustChangePassword: true } }),
  ])
  const personId = person?.id ?? account?.personId
  const [membership, positions] = personId
    ? await Promise.all([
      db.centerMembership.findUnique({ where: { personId }, select: { personId: true, centerId: true, duty: true, source: true, endedAt: true } }),
      db.organizationPosition.findMany({ where: { personId, type: 'CENTER_MINISTER' }, select: { id: true, personId: true, type: true, centerId: true, revokedAt: true } }),
    ])
    : [null, []]
  return { database: await currentDatabase(db), center, qaOwner, person, account, membership, positions }
}

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name)
  return index === -1 ? undefined : process.argv[index + 1]
}

function requiredArgument(name: string): string {
  const value = argument(name)
  if (!value) throw new Error(`Missing required argument ${name}`)
  return value
}

function requiredPassword(environmentName: string): string {
  const password = process.env[environmentName]?.trim()
  if (!password || password.length < 8) throw new Error(`${environmentName} must be provided and contain at least 8 characters`)
  return password
}

async function applyAccount(db: PrismaClient, password: string): Promise<{ accountId: string; personId: string; positionId: string }> {
  const passwordHash = await new PasswordService().hash(password)
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('hsd:qa-white-ze-minister-account'))`
    const existingAccount = await tx.account.findUnique({ where: { username: QA_WHITE_ZE_MINISTER_TARGET.username }, select: { id: true } })
    if (existingAccount) throw new Error('ACCOUNT_CONFLICT: target account appeared during apply')
    const existingPerson = await tx.person.findUnique({ where: { studentId: QA_WHITE_ZE_MINISTER_TARGET.studentId }, select: { id: true } })
    if (existingPerson) throw new Error('PERSON_CONFLICT: target person appeared during apply')
    const center = await tx.center.findUnique({ where: { slug: QA_WHITE_ZE_MINISTER_TARGET.centerSlug }, select: { id: true, active: true } })
    if (!center?.active) throw new Error('CENTER_MISSING_OR_INACTIVE: baize-development must exist and be active')
    const owner = await tx.account.findUnique({ where: { username: QA_WHITE_ZE_MINISTER_TARGET.appointedByUsername }, select: { id: true, status: true, adminLevel: true } })
    if (!owner || owner.status !== 'ENABLED' || owner.adminLevel !== 'OWNER') throw new Error('QA_OWNER_MISSING_OR_INVALID: enabled qa-owner is required as appointing account')

    const person = await tx.person.create({ data: { studentId: QA_WHITE_ZE_MINISTER_TARGET.studentId, name: QA_WHITE_ZE_MINISTER_TARGET.name, grade: QA_WHITE_ZE_MINISTER_TARGET.grade, className: QA_WHITE_ZE_MINISTER_TARGET.className, status: QA_WHITE_ZE_MINISTER_TARGET.personStatus, publicProfileEnabled: QA_WHITE_ZE_MINISTER_TARGET.publicProfileEnabled }, select: { id: true } })
    await tx.centerMembership.create({ data: { personId: person.id, centerId: center.id, duty: QA_WHITE_ZE_MINISTER_TARGET.membershipDuty, source: QA_WHITE_ZE_MINISTER_TARGET.membershipSource } })
    const account = await tx.account.create({ data: { username: QA_WHITE_ZE_MINISTER_TARGET.username, personId: person.id, passwordHash, status: QA_WHITE_ZE_MINISTER_TARGET.accountStatus, adminLevel: QA_WHITE_ZE_MINISTER_TARGET.adminLevel, adminCenterId: center.id, mustChangePassword: QA_WHITE_ZE_MINISTER_TARGET.mustChangePassword }, select: { id: true } })
    const position = await tx.organizationPosition.create({ data: { personId: person.id, type: QA_WHITE_ZE_MINISTER_TARGET.positionType, centerId: center.id, appointedByAccountId: owner.id }, select: { id: true } })
    await tx.auditEvent.create({ data: { actorAccountId: owner.id, actorType: 'ACCOUNT', action: 'qa.white-ze-minister-account.created', targetType: 'qa_account_provisioning', targetId: account.id, after: { username: QA_WHITE_ZE_MINISTER_TARGET.username, studentId: QA_WHITE_ZE_MINISTER_TARGET.studentId, centerSlug: QA_WHITE_ZE_MINISTER_TARGET.centerSlug, personStatus: QA_WHITE_ZE_MINISTER_TARGET.personStatus, adminLevel: QA_WHITE_ZE_MINISTER_TARGET.adminLevel, positionType: QA_WHITE_ZE_MINISTER_TARGET.positionType }, reason: 'Approved synthetic QA white-ze center minister account', requestId: `qa-white-ze-minister-account:${randomUUID()}` } })
    return { accountId: account.id, personId: person.id, positionId: position.id }
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') throw new Error('QA white-ze minister account creation is disabled in production')
  const database = requiredArgument('--database')
  assertQaWhiteZeMinisterDatabase(database)
  const mode = requiredArgument('--mode')
  if (mode !== 'dry-run' && mode !== 'apply') throw new Error('--mode must be dry-run or apply')
  if (mode === 'apply' && requiredArgument('--confirm') !== database) throw new Error(`--confirm must equal ${database}`)
  const passwordEnv = argument('--password-env') ?? 'QA_WHITE_ZE_MINISTER_PASSWORD'
  const prisma = new PrismaClient()
  try {
    const configuredDatabase = databaseNameFromUrl()
    assertQaWhiteZeMinisterDatabase(configuredDatabase)
    if (configuredDatabase !== database) throw new Error(`DATABASE_URL target mismatch: expected ${database}, got ${configuredDatabase}`)
    const actualDatabase = await currentDatabase(prisma)
    assertQaWhiteZeMinisterDatabase(actualDatabase)
    if (actualDatabase !== database) throw new Error(`DATABASE_URL target mismatch: expected ${database}, got ${actualDatabase}`)
    const snapshot = await readSnapshot(prisma)
    const plan = buildQaWhiteZeMinisterPlan(snapshot)
    console.log(JSON.stringify({ database: actualDatabase, mode, ...plan }, null, 2))
    if (mode === 'dry-run' || plan.status === 'NO_CHANGE') return
    const result = await applyAccount(prisma, requiredPassword(passwordEnv))
    console.log(JSON.stringify({ database: actualDatabase, status: 'APPLIED', ...result }))
  } finally {
    await prisma.$disconnect()
  }
}

if (require.main === module) {
  void main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'QA white-ze minister account operation failed')
    process.exitCode = 1
  })
}

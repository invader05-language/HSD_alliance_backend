import { Prisma, PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { assertPasswordPolicy } from '../src/auth/password-policy'
import { PasswordService } from '../src/auth/password.service'
import {
  assertProductionRecoveryDatabase,
  buildAccountPasswordRecoveryPlan,
  buildRecoverySnapshotSha,
  databaseNameFromUrl,
  type AccountPasswordRecoveryPlan,
  type AccountPasswordRecoverySnapshot,
} from '../src/auth/account-password-recovery'

const EXPECTED_NAME = '李靖镖'

type AccountRow = {
  id: string
  username: string
  personId: string
  status: string
  adminLevel: string
  mustChangePassword: boolean
  failedLoginCount: number
  lockedUntil: Date | null
  version: number
  person: { id: string; studentId: string; name: string; status: string }
  sessions: Array<{ id: string }>
}

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name)
  return index === -1 ? undefined : process.argv[index + 1]
}

function hasFlag(name: string): boolean { return process.argv.includes(name) }

function requiredArgument(name: string): string {
  const value = argument(name)?.trim()
  if (!value) throw new Error(`Missing required argument ${name}`)
  return value
}

function maskIdentifier(value: string): string {
  if (value.length <= 4) return '****'
  return `${value.slice(0, 3)}****${value.slice(-2)}`
}

function accountSelection(account?: string): Prisma.AccountWhereInput {
  return account ? { OR: [{ username: account }, { person: { studentId: account } }] } : { person: { name: EXPECTED_NAME } }
}

async function currentDatabase(db: PrismaClient): Promise<string> {
  const rows = await db.$queryRaw<Array<{ database: string }>>`SELECT current_database() AS database`
  return rows[0]?.database ?? ''
}

async function readCandidate(db: PrismaClient, account: string | undefined): Promise<AccountRow> {
  const rows = await db.account.findMany({
    where: accountSelection(account),
    take: 2,
    select: {
      id: true, username: true, personId: true, status: true, adminLevel: true,
      mustChangePassword: true, failedLoginCount: true, lockedUntil: true, version: true,
      person: { select: { id: true, studentId: true, name: true, status: true } },
      sessions: { where: { revokedAt: null }, select: { id: true } },
    },
  })
  if (rows.length === 0) throw new Error(`TARGET_NOT_FOUND: no account matches ${account ?? EXPECTED_NAME}`)
  if (rows.length > 1) throw new Error(`TARGET_AMBIGUOUS: more than one account matches ${account ?? EXPECTED_NAME}`)
  return rows[0]
}

async function readSnapshot(db: PrismaClient, account: string, actorUsername: string): Promise<AccountPasswordRecoverySnapshot> {
  const [target, actor, database] = await Promise.all([
    readCandidate(db, account),
    db.account.findUnique({ where: { username: actorUsername }, select: { id: true, username: true, status: true, adminLevel: true, mustChangePassword: true } }),
    currentDatabase(db),
  ])
  return {
    database,
    target: {
      accountId: target.id,
      username: target.username,
      personId: target.personId,
      studentId: target.person.studentId,
      name: target.person.name,
      status: target.status,
      adminLevel: target.adminLevel,
      mustChangePassword: target.mustChangePassword,
      failedLoginCount: target.failedLoginCount,
      lockedUntil: target.lockedUntil?.toISOString() ?? null,
      version: target.version,
    },
    actor: actor ? { accountId: actor.id, username: actor.username, status: actor.status, adminLevel: actor.adminLevel, mustChangePassword: actor.mustChangePassword } : null,
    activeSessionCount: target.sessions.length,
  }
}

function safePlanOutput(plan: AccountPasswordRecoveryPlan, snapshot: AccountPasswordRecoverySnapshot, mode: string): object {
  return {
    database: snapshot.database,
    mode,
    status: plan.status,
    target: { account: plan.targetUsername, name: plan.targetName, studentId: maskIdentifier(plan.targetStudentId), accountId: `${plan.targetAccountId.slice(0, 8)}…` },
    activeSessionCount: plan.activeSessionCount,
    expectedVersion: plan.expectedVersion,
    snapshotSha: plan.snapshotSha,
  }
}

async function readPasswordFromStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk))
  const password = Buffer.concat(chunks).toString('utf8').replace(/[\r\n]+$/u, '')
  assertPasswordPolicy(password)
  return password
}

async function applyRecovery(db: PrismaClient, plan: AccountPasswordRecoveryPlan, snapshot: AccountPasswordRecoverySnapshot, password: string, reason: string): Promise<{ revokedSessionCount: number; version: number }> {
  const passwordHash = await new PasswordService().hash(password)
  const now = new Date()
  return db.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<Array<{ id: string; version: number; status: string; mustChangePassword: boolean; failedLoginCount: number; lockedUntil: Date | null }>>`
      SELECT id, version, status, must_change_password AS "mustChangePassword", failed_login_count AS "failedLoginCount", locked_until AS "lockedUntil"
      FROM accounts WHERE id = ${plan.targetAccountId} FOR UPDATE
    `
    const row = locked[0]
    if (!row) throw new Error('TARGET_NOT_FOUND_DURING_APPLY')
    if (row.version !== plan.expectedVersion || row.status !== snapshot.target.status || row.mustChangePassword !== snapshot.target.mustChangePassword || row.failedLoginCount !== snapshot.target.failedLoginCount) {
      throw new Error('SNAPSHOT_DRIFT: target account changed after dry-run')
    }
    const identity = await tx.account.findUnique({ where: { id: plan.targetAccountId }, select: { personId: true, person: { select: { studentId: true, name: true } } } })
    if (!identity || identity.personId !== snapshot.target.personId || identity.person.studentId !== snapshot.target.studentId || identity.person.name !== snapshot.target.name) {
      throw new Error('TARGET_IDENTITY_DRIFT: target identity changed after dry-run')
    }
    const actor = await tx.account.findUnique({ where: { id: plan.actorAccountId }, select: { status: true, adminLevel: true, mustChangePassword: true } })
    if (!actor || actor.status !== 'ENABLED' || actor.adminLevel !== 'OWNER' || actor.mustChangePassword) throw new Error('OWNER_ACTOR_REQUIRED_DURING_APPLY')
    const updated = await tx.account.update({ where: { id: plan.targetAccountId }, data: { passwordHash, mustChangePassword: true, failedLoginCount: 0, lockedUntil: null, version: { increment: 1 } }, select: { id: true, version: true, status: true } })
    const revoked = await tx.session.updateMany({ where: { accountId: plan.targetAccountId, revokedAt: null }, data: { revokedAt: now } })
    await tx.auditEvent.create({ data: {
      actorAccountId: plan.actorAccountId,
      actorType: 'ACCOUNT',
      action: 'account.password.reset',
      targetType: 'account',
      targetId: plan.targetAccountId,
      before: { status: row.status, version: row.version, mustChangePassword: row.mustChangePassword, failedLoginCount: row.failedLoginCount, locked: Boolean(row.lockedUntil) } as Prisma.InputJsonValue,
      after: { status: updated.status, version: updated.version, mustChangePassword: true, failedLoginCount: 0, locked: false } as Prisma.InputJsonValue,
      reason,
      requestId: `account-password-reset:${randomUUID()}`,
    } })
    return { revokedSessionCount: revoked.count, version: updated.version }
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
}

async function main(): Promise<void> {
  const mode = hasFlag('--apply') ? 'apply' : 'dry-run'
  if (hasFlag('--dry-run') && mode === 'apply') throw new Error('Choose only one of --dry-run or --apply')
  const account = argument('--account')?.trim()
  const expectedName = requiredArgument('--expected-name')
  if (expectedName !== EXPECTED_NAME) throw new Error(`EXPECTED_NAME_MISMATCH: this one-time command is restricted to ${EXPECTED_NAME}`)
  const actorUsername = requiredArgument('--actor-account')
  const database = databaseNameFromUrl()
  assertProductionRecoveryDatabase(database)
  const db = new PrismaClient()
  try {
    if (!account) {
      if (mode === 'apply') throw new Error('--account is required for --apply')
      const candidate = await readCandidate(db, undefined)
      console.log(JSON.stringify({ database, mode, candidate: { account: candidate.username, studentId: maskIdentifier(candidate.person.studentId), name: candidate.person.name, status: candidate.status, accountId: `${candidate.id.slice(0, 8)}…` } }, null, 2))
      return
    }
    const snapshot = await readSnapshot(db, account, actorUsername)
    if (snapshot.database !== database) throw new Error(`DATABASE_TARGET_MISMATCH: expected ${database}, got ${snapshot.database}`)
    const plan = buildAccountPasswordRecoveryPlan(snapshot, { account, expectedName })
    if (mode === 'dry-run') {
      console.log(JSON.stringify(safePlanOutput(plan, snapshot, mode), null, 2))
      return
    }
    if (argument('--confirm-database') !== 'hsd') throw new Error('--confirm-database hsd is required for --apply')
    if (argument('--snapshot-sha') !== buildRecoverySnapshotSha(snapshot)) throw new Error('SNAPSHOT_SHA_MISMATCH: run a fresh dry-run')
    if (!hasFlag('--password-stdin')) throw new Error('--password-stdin is required for --apply')
    const reason = requiredArgument('--reason')
    const password = await readPasswordFromStdin()
    const result = await applyRecovery(db, plan, snapshot, password, reason)
    console.log(JSON.stringify({ database, mode, status: 'APPLIED', target: { account: plan.targetUsername, name: plan.targetName }, revokedSessionCount: result.revokedSessionCount, version: result.version, request: 'account.password.reset' }, null, 2))
  } finally {
    await db.$disconnect()
  }
}

if (require.main === module) {
  void main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Account password recovery failed')
    process.exitCode = 1
  })
}

import { createHash } from 'node:crypto'

export type AccountPasswordRecoverySnapshot = {
  database: string
  target: {
    accountId: string
    username: string
    personId: string
    studentId: string
    name: string
    status: string
    adminLevel: string
    mustChangePassword: boolean
    failedLoginCount: number
    lockedUntil: string | null
    version: number
  }
  actor: {
    accountId: string
    username: string
    status: string
    adminLevel: string
    mustChangePassword: boolean
  } | null
  activeSessionCount: number
}

export type AccountPasswordRecoveryPlan = {
  status: 'READY'
  targetAccountId: string
  targetUsername: string
  targetStudentId: string
  targetName: string
  actorAccountId: string
  expectedVersion: number
  activeSessionCount: number
  before: {
    status: string
    version: number
    mustChangePassword: boolean
    failedLoginCount: number
    locked: boolean
  }
  snapshotSha: string
}

export type AccountPasswordRecoveryIdentity = {
  account: string
  expectedName: string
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

export function assertProductionRecoveryDatabase(database: string): asserts database is 'hsd' {
  if (database !== 'hsd') throw new Error('Account password recovery is restricted to hsd')
}

export function buildAccountPasswordRecoveryPlan(snapshot: AccountPasswordRecoverySnapshot, identity: AccountPasswordRecoveryIdentity): AccountPasswordRecoveryPlan {
  assertProductionRecoveryDatabase(snapshot.database)
  const target = snapshot.target
  if (target.name !== identity.expectedName || target.username !== identity.account && target.studentId !== identity.account) {
    throw new Error('TARGET_IDENTITY_MISMATCH: account and expected name do not identify the same person')
  }
  if (target.status !== 'ENABLED') throw new Error('TARGET_ACCOUNT_NOT_ENABLED')
  if (!snapshot.actor || snapshot.actor.status !== 'ENABLED' || snapshot.actor.adminLevel !== 'OWNER' || snapshot.actor.mustChangePassword) {
    throw new Error('OWNER_ACTOR_REQUIRED: an enabled owner account with a completed password change is required')
  }
  return {
    status: 'READY',
    targetAccountId: target.accountId,
    targetUsername: target.username,
    targetStudentId: target.studentId,
    targetName: target.name,
    actorAccountId: snapshot.actor.accountId,
    expectedVersion: target.version,
    activeSessionCount: snapshot.activeSessionCount,
    before: {
      status: target.status,
      version: target.version,
      mustChangePassword: target.mustChangePassword,
      failedLoginCount: target.failedLoginCount,
      locked: Boolean(target.lockedUntil),
    },
    snapshotSha: buildRecoverySnapshotSha(snapshot),
  }
}

export function buildRecoverySnapshotSha(snapshot: AccountPasswordRecoverySnapshot): string {
  return createHash('sha256').update(stableJson(snapshot)).digest('hex')
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

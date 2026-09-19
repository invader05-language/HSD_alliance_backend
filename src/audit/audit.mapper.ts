import type { Prisma } from '@prisma/client'
import type { SafeAuditActorDto, SafeAuditEventDto, SafeAuditSnapshot } from './dto/audit-response.dto'

const safeAuditKeys: Readonly<Record<string, readonly string[]>> = {
  account: ['status', 'version', 'adminLevel', 'adminCenterId', 'mustChangePassword', 'failedLoginCount', 'locked'],
  center: ['status', 'version', 'adminLevel', 'adminCenterId'],
  center_membership: ['centerId', 'duty', 'source', 'endedAt', 'version'],
  person: ['status', 'version', 'centerId', 'duty', 'source', 'endedAt', 'adminLevel', 'adminCenterId', 'publicConsent', 'deleted', 'physicallyDeleted'],
  RecruitmentBatch: ['name', 'startAt', 'endAt', 'timezone', 'lifecycleStatus', 'manualOverride', 'version', 'openCenterIds', 'responsibleAccountIds'],
  RecruitmentApplication: ['status', 'version', 'round', 'outcome', 'currentRound', 'decision', 'targetCenterId', 'source'],
  RecruitmentAssessmentBatch: ['status', 'version', 'currentRound'],
  ContentDocument: ['status', 'version', 'revisionNumber', 'title'],
  Resource: ['centerId', 'slug', 'status', 'version', 'versionLabel', 'availability'],
  Upload: ['centerId', 'status', 'version', 'failureCode'],
  Activity: ['centerId', 'slug', 'status', 'version', 'revisionNumber', 'registrationOpen', 'registrationExported', 'matchedRegistrationCount', 'statusFilter', 'searchApplied'],
  ActivityRegistration: ['status', 'version'],
  Project: ['centerId', 'slug', 'status', 'version', 'revisionNumber'],
  Gallery: ['centerId', 'slug', 'status', 'version', 'revisionNumber'],
  HelpDocument: ['status', 'version', 'revisionNumber', 'title'],
  Honor: ['centerId', 'status', 'version', 'publicConsent', 'deleted', 'physicallyDeleted'],
  GrowthRecord: ['centerId', 'status', 'version', 'deleted'],
  MediaAttachment: ['centerId', 'status', 'version', 'deleted'],
  PortalConfigurationDocument: ['centerId', 'status', 'version', 'deleted'],
}

export const batchLifecycleSnapshotKeys = [
  'name', 'startAt', 'endAt', 'timezone', 'lifecycleStatus', 'manualOverride',
  'version', 'openCenterIds', 'responsibleAccountIds',
] as const

export const batchLifecycleActions = [
  'recruitment.batch.created',
  'recruitment.batch.updated',
  'recruitment.batch.published',
  'recruitment.batch.opened',
  'recruitment.batch.paused',
  'recruitment.batch.resumed',
  'recruitment.batch.closed',
  'recruitment.batch.reopened',
  'recruitment.batch.archived',
] as const

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function isJsonScalar(value: unknown): value is string | number | boolean | null {
  return value === null || ['string', 'number', 'boolean'].includes(typeof value)
}

function projectAllowedKeys(value: Prisma.JsonValue | null, keys: readonly string[]): SafeAuditSnapshot | null {
  if (value === null) return null
  if (!isPlainObject(value)) return {}
  const projected: SafeAuditSnapshot = {}
  for (const key of keys) {
    const candidate = value[key]
    if (isJsonScalar(candidate)) projected[key] = candidate
    else if (Array.isArray(candidate) && candidate.every(isJsonScalar)) projected[key] = candidate
  }
  return projected
}

export function safeAuditProjection(targetType: string, value: Prisma.JsonValue | null): SafeAuditSnapshot | null {
  return projectAllowedKeys(value, safeAuditKeys[targetType] ?? [])
}

export function safeBatchLifecycleProjection(value: Prisma.JsonValue | null): SafeAuditSnapshot | null {
  return projectAllowedKeys(value, batchLifecycleSnapshotKeys)
}

type AuditRow = {
  id: string
  actorAccountId: string | null
  actorType: 'ACCOUNT' | 'SYSTEM'
  action: string
  targetType: string
  targetId: string
  before: Prisma.JsonValue | null
  after: Prisma.JsonValue | null
  reason: string | null
  createdAt: Date
}

type SafeAccount = { id: string; username: string; person: { name: string } }

export function safeAuditActor(row: Pick<AuditRow, 'actorType' | 'actorAccountId'>, accounts: ReadonlyMap<string, SafeAccount>): SafeAuditActorDto {
  if (row.actorType === 'SYSTEM') {
    return { type: 'system', accountId: null, username: null, displayName: 'System' }
  }
  const account = row.actorAccountId ? accounts.get(row.actorAccountId) : undefined
  return {
    type: 'account',
    accountId: row.actorAccountId,
    username: account?.username ?? null,
    displayName: account?.person.name ?? 'Unknown account',
  }
}

export function mapSafeAuditEvent(row: AuditRow, accounts: ReadonlyMap<string, SafeAccount>, lifecycle = false): SafeAuditEventDto {
  const projection = lifecycle ? safeBatchLifecycleProjection : (value: Prisma.JsonValue | null) => safeAuditProjection(row.targetType, value)
  return {
    id: row.id,
    actor: safeAuditActor(row, accounts),
    action: row.action,
    target: { type: row.targetType, id: row.targetId },
    before: projection(row.before),
    after: projection(row.after),
    reason: row.reason,
    createdAt: row.createdAt.toISOString(),
  }
}

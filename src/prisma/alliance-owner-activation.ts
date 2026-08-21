import { createHash } from 'node:crypto'
import { PrismaClient, Prisma } from '@prisma/client'

export const ACTIVATION_BATCH_KEY = 'alliance-owner-activation-20260815-v1'

export const ALLIANCE_OWNER_TARGETS = [
  { studentId: '202402210204', name: '徐一鸣', centerSlug: 'baize-development', position: 'ALLIANCE_OWNER' },
  { studentId: '202402210153', name: '郭展良', centerSlug: 'baize-development', position: 'ALLIANCE_OWNER' },
] as const

export const CENTER_MINISTER_TARGETS = [
  { studentId: '202502210167', name: '李靖镖', centerSlug: 'baize-development', position: 'CENTER_MINISTER' },
  { studentId: '202502210094', name: '李泽宇', centerSlug: 'new-media', position: 'CENTER_MINISTER' },
  { studentId: '202502210101', name: '陈奕伟', centerSlug: 'new-media', position: 'CENTER_MINISTER' },
  { studentId: '202502210064', name: '肖子妤', centerSlug: 'new-media', position: 'CENTER_MINISTER' },
  { studentId: '202402021117', name: '赵志文', centerSlug: 'tuowei-planning', position: 'CENTER_MINISTER' },
  { studentId: '202502210105', name: '梁欣然', centerSlug: 'tuowei-planning', position: 'CENTER_MINISTER' },
  { studentId: '202502210145', name: '陈旭涛', centerSlug: 'talent-development', position: 'CENTER_MINISTER' },
] as const

export const ACTIVATION_TARGETS = [...ALLIANCE_OWNER_TARGETS, ...CENTER_MINISTER_TARGETS] as const

export type ActivationPositionType = 'ALLIANCE_OWNER' | 'CENTER_MINISTER' | 'PROJECT_LEAD'
export type ActivationAdminLevel = 'MEMBER' | 'ADMIN' | 'OWNER'
export type ActivationAccountStatus = 'ENABLED' | 'DISABLED'
export type ActivationMemberDuty = 'REGULAR' | 'CORE'

export interface ActivationPositionSnapshot {
  id: string
  personId: string
  studentId: string
  type: ActivationPositionType
  centerSlug: string | null
}

export interface ActivationTargetSnapshot {
  studentId: string
  name: string
  personId: string
  centerSlug: string
  position: 'ALLIANCE_OWNER' | 'CENTER_MINISTER'
  membership: {
    id?: string
    active: boolean
    formal: boolean
    centerSlug: string
    duty: ActivationMemberDuty
    version: number
  }
  account: {
    id: string
    status: ActivationAccountStatus
    adminLevel: ActivationAdminLevel
    adminCenterSlug: string | null
    mustChangePassword: boolean
    version: number
    publicProfileEnabled: boolean
    activeSessionCount?: number
    activeSessionIds?: string[]
    adminCenterId?: string | null
  }
  coreMemberRelation: {
    id: string
    version: number
    retiredAt: string | null
  } | null
  activePositions: ActivationPositionSnapshot[]
}

export interface ActivationAccountSummary {
  id: string
  username: string
  personId: string
  adminCenterSlug?: string | null
}

export interface ActivationTestOwnerSnapshot {
  accountId: string
  personId: string
  username: string
  status: ActivationAccountStatus
  adminLevel: ActivationAdminLevel
  mustChangePassword: boolean
  activeSessionCount: number
  activeSessionIds?: string[]
  uploadCount: number
  projectCount: number
  appointedPositionCount: number
  version?: number
  adminCenterId?: string | null
  referenceBaseline?: {
    activeSessionCount: number
    uploadCount: number
    projectCount: number
    appointedPositionCount: number
  }
}

export interface ActivationSnapshot {
  database: string
  activeCenters: { slug: string; active: boolean }[]
  targets: ActivationTargetSnapshot[]
  enabledOwners: ActivationAccountSummary[]
  enabledAdmins: ActivationAccountSummary[]
  activeAllianceOwnerPositions: ActivationPositionSnapshot[]
  activeCenterMinisterPositions: ActivationPositionSnapshot[]
  testOwner: ActivationTestOwnerSnapshot | null
}

export type ActivationErrorCode =
  | 'DATABASE_NOT_ALLOWED'
  | 'TARGET_MISSING'
  | 'TARGET_DUPLICATE'
  | 'TARGET_PERSON_DUPLICATE'
  | 'TARGET_ACCOUNT_DUPLICATE'
  | 'TARGET_POSITION_DUPLICATE'
  | 'TARGET_IDENTITY_MISMATCH'
  | 'TARGET_NOT_FORMAL'
  | 'TARGET_ACCOUNT_NOT_ENABLED'
  | 'TARGET_MEMBERSHIP_INVALID'
  | 'UNEXPECTED_ENABLED_OWNER'
  | 'UNEXPECTED_ALLIANCE_OWNER_POSITION'
  | 'UNEXPECTED_ENABLED_ADMIN'
  | 'UNEXPECTED_CENTER_MINISTER_POSITION'
  | 'MINISTER_CENTER_MISMATCH'
  | 'MINISTER_LOWER_BOUND_VIOLATED'
  | 'TEST_OWNER_MISSING'
  | 'TEST_OWNER_STATE_INVALID'
  | 'TEST_OWNER_REFERENCE_SET_CHANGED'

export interface ActivationPlanError {
  code: ActivationErrorCode
  message: string
  studentId?: string
  personId?: string
  centerSlug?: string
}

export type ActivationWarningCode = 'OWNER_PASSWORD_CHANGE_PENDING'

export interface ActivationPlanWarning {
  code: ActivationWarningCode
  message: string
  studentId?: string
  personId?: string
  centerSlug?: string
}

export type ActivationActionKind =
  | 'DISABLE_TEST_OWNER'
  | 'REVOKE_SESSIONS'
  | 'SET_CORE'
  | 'CREATE_ALLIANCE_OWNER_POSITION'
  | 'SYNC_OWNER_PERMISSION'
  | 'CREATE_CENTER_MINISTER_POSITION'
  | 'SYNC_CENTER_ADMIN_PERMISSION'
  | 'ENABLE_PUBLIC_LEADERSHIP_PROFILE'
  | 'ASSERT_LEADERSHIP_INVARIANTS'

export interface ActivationPlanAction {
  kind: ActivationActionKind
  studentId?: string
  personId?: string
  accountId?: string
  centerSlug?: string | null
}

export type ActivationPlan =
  | {
      ok: true
      batchKey: string
      snapshotSha256: string
      alreadyApplied: boolean
      actions: ActivationPlanAction[]
      errors: []
      warnings: ActivationPlanWarning[]
      summary: { owners: number; ministers: number; coreMemberships: number }
    }
  | {
      ok: false
      batchKey: string
      snapshotSha256: string
      alreadyApplied: false
      actions: []
      errors: ActivationPlanError[]
      warnings: ActivationPlanWarning[]
      summary: { owners: number; ministers: number; coreMemberships: number }
    }

const summary = { owners: 2, ministers: 7, coreMemberships: ACTIVATION_TARGETS.length }

const expectedByStudentId = new Map<string, (typeof ACTIVATION_TARGETS)[number]>(ACTIVATION_TARGETS.map((target) => [target.studentId, target]))
const expectedOwnerIds: Set<string> = new Set(ALLIANCE_OWNER_TARGETS.map(({ studentId }) => studentId))
const expectedMinisterIds: Set<string> = new Set(CENTER_MINISTER_TARGETS.map(({ studentId }) => studentId))

const error = (code: ActivationErrorCode, message: string, details: Omit<ActivationPlanError, 'code' | 'message'> = {}): ActivationPlanError => ({ code, message, ...details })
const warning = (code: ActivationWarningCode, message: string, details: Omit<ActivationPlanWarning, 'code' | 'message'> = {}): ActivationPlanWarning => ({ code, message, ...details })

export const buildAllianceOwnerActivationPlan = (snapshot: ActivationSnapshot): ActivationPlan => {
  const snapshotSha256 = hashActivationSnapshot(snapshot)
  const errors: ActivationPlanError[] = []
  const warnings: ActivationPlanWarning[] = []
  const targetsByStudentId = new Map<string, ActivationTargetSnapshot[]>()

  for (const target of snapshot.targets) {
    const matches = targetsByStudentId.get(target.studentId) ?? []
    matches.push(target)
    targetsByStudentId.set(target.studentId, matches)
  }

  for (const expected of ACTIVATION_TARGETS) {
    const matches = targetsByStudentId.get(expected.studentId) ?? []
    if (matches.length === 0) {
      errors.push(error('TARGET_MISSING', `Target ${expected.studentId} is missing`, { studentId: expected.studentId }))
      continue
    }
    if (matches.length > 1) {
      errors.push(error('TARGET_DUPLICATE', `Target ${expected.studentId} is duplicated`, { studentId: expected.studentId }))
      continue
    }
    const target = matches[0]
    if (target.name !== expected.name || target.centerSlug !== expected.centerSlug || target.position !== expected.position) {
      errors.push(error('TARGET_IDENTITY_MISMATCH', `Target ${expected.studentId} does not match the confirmed identity`, { studentId: expected.studentId }))
    }
    if (!target.membership.formal) errors.push(error('TARGET_NOT_FORMAL', `Target ${expected.studentId} is not a formal member`, { studentId: expected.studentId }))
    if (!target.membership.active || target.membership.centerSlug !== expected.centerSlug) {
      errors.push(error('TARGET_MEMBERSHIP_INVALID', `Target ${expected.studentId} has an invalid membership`, { studentId: expected.studentId, centerSlug: expected.centerSlug }))
    }
    if (target.account.status !== 'ENABLED') errors.push(error('TARGET_ACCOUNT_NOT_ENABLED', `Target ${expected.studentId} account is not enabled`, { studentId: expected.studentId }))
    if (expected.position === 'ALLIANCE_OWNER' && target.account.mustChangePassword) {
      warnings.push(warning('OWNER_PASSWORD_CHANGE_PENDING', `Alliance owner ${expected.studentId} must complete first password change before using administrative capabilities`, { studentId: expected.studentId }))
    }
  }

  if (!snapshot.testOwner) {
    errors.push(error('TEST_OWNER_MISSING', 'Bootstrap test-owner account is missing'))
  } else {
    const bootstrap = snapshot.testOwner
    if (bootstrap.username !== 'test-owner' || bootstrap.status !== 'ENABLED' && bootstrap.status !== 'DISABLED' || bootstrap.adminLevel !== 'OWNER') {
      errors.push(error('TEST_OWNER_STATE_INVALID', 'Bootstrap test-owner account has an unexpected state'))
    }
    const baseline = bootstrap.referenceBaseline
    if (baseline && bootstrap.status === 'ENABLED' && (baseline.activeSessionCount !== bootstrap.activeSessionCount
      || baseline.uploadCount !== bootstrap.uploadCount
      || baseline.projectCount !== bootstrap.projectCount
      || baseline.appointedPositionCount !== bootstrap.appointedPositionCount)) {
      errors.push(error('TEST_OWNER_REFERENCE_SET_CHANGED', 'Bootstrap test-owner references changed', { personId: bootstrap.personId }))
    }
  }

  const targetByPersonId = new Map<string, ActivationTargetSnapshot>()
  for (const target of snapshot.targets) {
    if (expectedByStudentId.has(target.studentId)) targetByPersonId.set(target.personId, target)
  }

  const resolvedTargets = ACTIVATION_TARGETS
    .map(({ studentId }) => targetsByStudentId.get(studentId)?.[0])
    .filter((target): target is ActivationTargetSnapshot => Boolean(target))
  const personIds = new Map<string, string[]>()
  const accountIds = new Map<string, string[]>()
  for (const target of resolvedTargets) {
    personIds.set(target.personId, [...(personIds.get(target.personId) ?? []), target.studentId])
    accountIds.set(target.account.id, [...(accountIds.get(target.account.id) ?? []), target.studentId])
    const expectedPositionCount = target.activePositions.filter((position) => position.type === target.position
      && (target.position === 'ALLIANCE_OWNER' ? position.centerSlug === null : position.centerSlug === target.centerSlug)).length
    const globalPositionCount = (target.position === 'ALLIANCE_OWNER' ? snapshot.activeAllianceOwnerPositions : snapshot.activeCenterMinisterPositions)
      .filter((position) => position.personId === target.personId && position.type === target.position
        && (target.position === 'ALLIANCE_OWNER' ? position.centerSlug === null : position.centerSlug === target.centerSlug)).length
    if (expectedPositionCount > 1 || globalPositionCount > 1) {
      errors.push(error('TARGET_POSITION_DUPLICATE', `Target ${target.studentId} has duplicate active positions`, { studentId: target.studentId, personId: target.personId }))
    }
  }
  for (const [personId, studentIds] of personIds) {
    if (studentIds.length > 1) errors.push(error('TARGET_PERSON_DUPLICATE', `Multiple targets map to person ${personId}`, { personId }))
  }
  for (const [accountId, studentIds] of accountIds) {
    if (studentIds.length > 1) errors.push(error('TARGET_ACCOUNT_DUPLICATE', `Multiple targets map to account ${accountId}`, { personId: accountId }))
  }

  for (const owner of snapshot.enabledOwners) {
    const target = targetByPersonId.get(owner.personId)
    if (owner.username === 'test-owner' && snapshot.testOwner?.accountId === owner.id) continue
    if (!target || !expectedOwnerIds.has(target.studentId) || !target.activePositions.some((position) => position.type === 'ALLIANCE_OWNER')) {
      errors.push(error('UNEXPECTED_ENABLED_OWNER', `Unexpected enabled OWNER account ${owner.username}`, { personId: owner.personId }))
    }
  }

  for (const position of snapshot.activeAllianceOwnerPositions) {
    const target = targetByPersonId.get(position.personId)
    if (!target || !expectedOwnerIds.has(target.studentId) || position.centerSlug !== null) {
      errors.push(error('UNEXPECTED_ALLIANCE_OWNER_POSITION', 'Unexpected active alliance-owner position', { personId: position.personId }))
    }
  }

  for (const admin of snapshot.enabledAdmins) {
    const target = targetByPersonId.get(admin.personId)
    if (!target || !expectedMinisterIds.has(target.studentId)) {
      errors.push(error('UNEXPECTED_ENABLED_ADMIN', `Unexpected enabled ADMIN account ${admin.username}`, { personId: admin.personId }))
      continue
    }
    if (admin.adminCenterSlug !== target.centerSlug) {
      errors.push(error('MINISTER_CENTER_MISMATCH', `Admin projection for ${target.studentId} points to the wrong center`, { studentId: target.studentId, centerSlug: target.centerSlug }))
    }
  }

  for (const position of snapshot.activeCenterMinisterPositions) {
    const target = targetByPersonId.get(position.personId)
    if (!target || !expectedMinisterIds.has(target.studentId)) {
      errors.push(error('UNEXPECTED_CENTER_MINISTER_POSITION', 'Unexpected active center-minister position', { personId: position.personId }))
      continue
    }
    if (position.centerSlug !== target.centerSlug) {
      errors.push(error('MINISTER_CENTER_MISMATCH', `Minister ${target.studentId} points to the wrong center`, { studentId: target.studentId, centerSlug: target.centerSlug }))
    }
  }

  const expectedMinisterCenters: Set<string> = new Set(CENTER_MINISTER_TARGETS.map(({ centerSlug }) => centerSlug))
  for (const center of snapshot.activeCenters) {
    if (center.active && !expectedMinisterCenters.has(center.slug)) {
      errors.push(error('MINISTER_LOWER_BOUND_VIOLATED', `Active center ${center.slug} has no confirmed minister`, { centerSlug: center.slug }))
    }
  }

  const targetSnapshots = ACTIVATION_TARGETS.map(({ studentId }) => targetsByStudentId.get(studentId)?.[0]).filter((target): target is ActivationTargetSnapshot => Boolean(target))
  const actions: ActivationPlanAction[] = []
  const testOwner = snapshot.testOwner
  if (testOwner?.status === 'ENABLED') actions.push({ kind: 'DISABLE_TEST_OWNER', accountId: testOwner.accountId, personId: testOwner.personId })
  if ((testOwner?.activeSessionCount ?? 0) > 0 || targetSnapshots.some((target) => (target.account.activeSessionCount ?? 0) > 0)) {
    actions.push({ kind: 'REVOKE_SESSIONS' })
  }

  for (const target of targetSnapshots) {
    const relationActive = target.coreMemberRelation?.retiredAt === null
    if (target.membership.duty !== 'CORE' || !relationActive) {
      actions.push({ kind: 'SET_CORE', studentId: target.studentId, personId: target.personId })
    }
  }
  for (const target of targetSnapshots.filter(({ position }) => position === 'ALLIANCE_OWNER')) {
    if (!target.activePositions.some((position) => position.type === 'ALLIANCE_OWNER' && position.centerSlug === null)) {
      actions.push({ kind: 'CREATE_ALLIANCE_OWNER_POSITION', studentId: target.studentId, personId: target.personId, centerSlug: null })
    }
  }
  for (const target of targetSnapshots.filter(({ position }) => position === 'ALLIANCE_OWNER')) {
    if (target.account.adminLevel !== 'OWNER' || target.account.adminCenterSlug !== null) {
      actions.push({ kind: 'SYNC_OWNER_PERMISSION', studentId: target.studentId, personId: target.personId, accountId: target.account.id, centerSlug: null })
    }
  }
  for (const target of targetSnapshots.filter(({ position }) => position === 'CENTER_MINISTER')) {
    if (!target.activePositions.some((position) => position.type === 'CENTER_MINISTER' && position.centerSlug === target.centerSlug)) {
      actions.push({ kind: 'CREATE_CENTER_MINISTER_POSITION', studentId: target.studentId, personId: target.personId, centerSlug: target.centerSlug })
    }
  }
  for (const target of targetSnapshots.filter(({ position }) => position === 'CENTER_MINISTER')) {
    if (target.account.adminLevel !== 'ADMIN' || target.account.adminCenterSlug !== target.centerSlug) {
      actions.push({ kind: 'SYNC_CENTER_ADMIN_PERMISSION', studentId: target.studentId, personId: target.personId, accountId: target.account.id, centerSlug: target.centerSlug })
    }
  }
  for (const target of targetSnapshots) {
    if (!target.account.publicProfileEnabled) actions.push({ kind: 'ENABLE_PUBLIC_LEADERSHIP_PROFILE', studentId: target.studentId, personId: target.personId })
  }

  if (errors.length > 0) {
    return { ok: false, batchKey: ACTIVATION_BATCH_KEY, snapshotSha256, alreadyApplied: false, actions: [], errors, warnings, summary }
  }

  const alreadyApplied = actions.length === 0
  if (!alreadyApplied) actions.push({ kind: 'ASSERT_LEADERSHIP_INVARIANTS' })
  return { ok: true, batchKey: ACTIVATION_BATCH_KEY, snapshotSha256, alreadyApplied, actions, errors: [], warnings, summary }
}

export const hashActivationSnapshot = (snapshot: ActivationSnapshot): string => {
  const normalized = stableNormalize(snapshot)
  return createHash('sha256').update(JSON.stringify(normalized), 'utf8').digest('hex')
}

export const ACTIVATION_TEST_OWNER_USERNAME = 'test-owner'
const ACTIVATION_LOCK_KEY = 'hsd:alliance-owner-activation'
type ActivationDb = PrismaClient | Prisma.TransactionClient

export interface ActivationApplyOptions {
  expectedDatabase: string
  expectedSnapshotSha256: string
}

export interface ActivationApplyResult {
  ok: true
  alreadyApplied: boolean
  batchKey: string
  snapshotSha256: string
  createdPositionIds: string[]
}

export interface ActivationVerifyResult {
  ok: boolean
  snapshotSha256: string
  errors: ActivationPlanError[]
  warnings: ActivationPlanWarning[]
}

export interface ActivationRollbackResult {
  ok: true
  alreadyRolledBack: boolean
  batchKey: string
}

export interface ActivationRetirementOptions {
  expectedDatabase: string
  expectedSnapshotSha256: string
}

export interface ActivationRetirementResult {
  ok: true
  alreadyRetired: boolean
  batchKey: string
  transferredUploadCount: number
  transferredProjectCount: number
  transferredPositionCount: number
}

export class ActivationExecutionError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message)
    this.name = 'ActivationExecutionError'
  }
}

export async function readActivationSnapshot(db: ActivationDb): Promise<ActivationSnapshot> {
  const database = (await db.$queryRaw<Array<{ current_database: string }>>`SELECT current_database()`).at(0)?.current_database
  if (!database) throw new ActivationExecutionError('DATABASE_UNAVAILABLE', 'Unable to determine current database')
  const targetStudentIds = ACTIVATION_TARGETS.map(({ studentId }) => studentId)
  const [centers, people, owners, admins, positions, testOwner] = await Promise.all([
    db.center.findMany({ select: { slug: true, active: true }, orderBy: { slug: 'asc' } }),
    db.person.findMany({
      where: { studentId: { in: targetStudentIds } },
      select: {
        id: true,
        studentId: true,
        name: true,
        status: true,
        publicProfileEnabled: true,
        membership: { select: { id: true, centerId: true, center: { select: { slug: true } }, duty: true, version: true, endedAt: true } },
        account: {
          select: {
            id: true, status: true, adminLevel: true, adminCenterId: true,
            adminCenter: { select: { slug: true } }, mustChangePassword: true, version: true,
            sessions: { where: { revokedAt: null }, select: { id: true } },
          },
        },
        coreRelation: { select: { id: true, version: true, retiredAt: true } },
        organizationPositions: {
          where: { revokedAt: null },
          select: { id: true, personId: true, type: true, centerId: true, center: { select: { slug: true } } },
          orderBy: { id: 'asc' },
        },
      },
      orderBy: { studentId: 'asc' },
    }),
    db.account.findMany({
      where: { status: 'ENABLED', adminLevel: 'OWNER' },
      select: { id: true, username: true, personId: true },
      orderBy: { id: 'asc' },
    }),
    db.account.findMany({
      where: { status: 'ENABLED', adminLevel: 'ADMIN' },
      select: { id: true, username: true, personId: true, adminCenter: { select: { slug: true } } },
      orderBy: { id: 'asc' },
    }),
    db.organizationPosition.findMany({
      where: { revokedAt: null, type: { in: ['ALLIANCE_OWNER', 'CENTER_MINISTER'] } },
      select: { id: true, personId: true, type: true, center: { select: { slug: true } }, person: { select: { studentId: true } } },
      orderBy: { id: 'asc' },
    }),
    db.account.findUnique({ where: { username: ACTIVATION_TEST_OWNER_USERNAME }, select: { id: true, personId: true, username: true, status: true, adminLevel: true, mustChangePassword: true, adminCenterId: true, version: true, sessions: { where: { revokedAt: null }, select: { id: true } } } }),
  ])

  const testOwnerCounts = testOwner ? await Promise.all([
    db.session.count({ where: { accountId: testOwner.id, revokedAt: null } }),
    db.upload.count({ where: { createdByAccountId: testOwner.id } }),
    db.project.count({ where: { createdByAccountId: testOwner.id } }),
    db.organizationPosition.count({ where: { appointedByAccountId: testOwner.id } }),
  ]) : null

  const targetSnapshots: ActivationTargetSnapshot[] = []
  for (const person of people) {
    const expected = expectedByStudentId.get(person.studentId)
    if (!expected) continue
    targetSnapshots.push({
      studentId: person.studentId,
      name: person.name,
      personId: person.id,
      centerSlug: expected.centerSlug,
      position: expected.position,
      membership: {
        id: person.membership?.id,
        active: Boolean(person.membership && !person.membership.endedAt),
        formal: person.status === 'FORMAL_MEMBER',
        centerSlug: person.membership?.center.slug ?? '',
        duty: person.membership?.duty ?? 'REGULAR',
        version: person.membership?.version ?? 0,
      },
      account: {
        id: person.account?.id ?? '',
        status: person.account?.status ?? 'DISABLED',
        adminLevel: person.account?.adminLevel ?? 'MEMBER',
        adminCenterSlug: person.account?.adminCenter?.slug ?? null,
        adminCenterId: person.account?.adminCenterId ?? null,
        mustChangePassword: person.account?.mustChangePassword ?? true,
        version: person.account?.version ?? 0,
        publicProfileEnabled: person.publicProfileEnabled,
        activeSessionCount: person.account?.sessions.length ?? 0,
        activeSessionIds: person.account?.sessions.map(({ id }) => id) ?? [],
      },
      coreMemberRelation: person.coreRelation ? { id: person.coreRelation.id, version: person.coreRelation.version, retiredAt: person.coreRelation.retiredAt?.toISOString() ?? null } : null,
      activePositions: person.organizationPositions.map((position) => ({
        id: position.id,
        personId: position.personId,
        studentId: person.studentId,
        type: position.type,
        centerSlug: position.center?.slug ?? null,
      })),
    })
  }

  const activeAllianceOwnerPositions = positions.filter((position) => position.type === 'ALLIANCE_OWNER').map((position) => ({
    id: position.id, personId: position.personId, studentId: position.person.studentId, type: position.type, centerSlug: position.center?.slug ?? null,
  }))
  const activeCenterMinisterPositions = positions.filter((position) => position.type === 'CENTER_MINISTER').map((position) => ({
    id: position.id, personId: position.personId, studentId: position.person.studentId, type: position.type, centerSlug: position.center?.slug ?? null,
  }))

  return {
    database,
    activeCenters: centers,
    targets: targetSnapshots,
    enabledOwners: owners,
    enabledAdmins: admins.map((account) => ({ id: account.id, username: account.username, personId: account.personId, adminCenterSlug: account.adminCenter?.slug ?? null })),
    activeAllianceOwnerPositions,
    activeCenterMinisterPositions,
    testOwner: testOwner && testOwnerCounts ? {
      accountId: testOwner.id,
      personId: testOwner.personId,
      username: testOwner.username,
      status: testOwner.status,
      adminLevel: testOwner.adminLevel,
      mustChangePassword: testOwner.mustChangePassword,
      adminCenterId: testOwner.adminCenterId,
      version: testOwner.version,
      activeSessionCount: testOwnerCounts[0],
      activeSessionIds: testOwner.sessions.map(({ id }) => id),
      uploadCount: testOwnerCounts[1],
      projectCount: testOwnerCounts[2],
      appointedPositionCount: testOwnerCounts[3],
      referenceBaseline: {
        activeSessionCount: testOwnerCounts[0],
        uploadCount: testOwnerCounts[1],
        projectCount: testOwnerCounts[2],
        appointedPositionCount: testOwnerCounts[3],
      },
    } : null,
  }
}

export async function applyActivation(db: PrismaClient, options: ActivationApplyOptions): Promise<ActivationApplyResult> {
  const database = await currentDatabase(db)
  if (database !== options.expectedDatabase) throw new ActivationExecutionError('DATABASE_NOT_ALLOWED', `Expected ${options.expectedDatabase}, got ${database}`)
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('hsd:organization-positions'))`
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${ACTIVATION_LOCK_KEY}))`
    await lockActivationScope(tx)
    const fresh = await readActivationSnapshot(tx)
    if (hashActivationSnapshot(fresh) !== options.expectedSnapshotSha256) throw new ActivationExecutionError('SNAPSHOT_CONFLICT', 'Activation snapshot changed before apply')
    const plan = buildAllianceOwnerActivationPlan(fresh)
    if (!plan.ok) throw new ActivationExecutionError('PREFLIGHT_FAILED', plan.errors.map(({ code }) => code).join(','))
    if (plan.alreadyApplied) return { ok: true, alreadyApplied: true, batchKey: ACTIVATION_BATCH_KEY, snapshotSha256: plan.snapshotSha256, createdPositionIds: [] }
    const owner = fresh.testOwner
    if (!owner) throw new ActivationExecutionError('TEST_OWNER_MISSING', 'Bootstrap test-owner account is missing')
    const before = captureBeforeState(fresh)
    const targetStudentIds = ACTIVATION_TARGETS.map(({ studentId }) => studentId)
    const now = new Date()
    await tx.account.update({ where: { id: owner.accountId }, data: { status: 'DISABLED', version: { increment: 1 } } })
    await tx.session.updateMany({ where: { accountId: { in: [owner.accountId, ...fresh.targets.map(({ account }) => account.id).filter(Boolean)] }, revokedAt: null }, data: { revokedAt: now } })

    const createdPositionIds: string[] = []
    for (const expected of ACTIVATION_TARGETS) {
      const person = await tx.person.findUniqueOrThrow({ where: { studentId: expected.studentId }, select: { id: true, membership: { select: { id: true, duty: true, version: true } }, coreRelation: { select: { id: true, retiredAt: true } } } })
      if (!person.membership) throw new ActivationExecutionError('TARGET_MEMBERSHIP_INVALID', expected.studentId)
      if (person.membership.duty !== 'CORE') await tx.centerMembership.update({ where: { id: person.membership.id }, data: { duty: 'CORE', version: { increment: 1 } } })
      if (!person.coreRelation) await tx.coreMemberRelation.create({ data: { personId: person.id, createdByAccountId: owner.accountId } })
      else if (person.coreRelation.retiredAt) await tx.coreMemberRelation.update({ where: { id: person.coreRelation.id }, data: { retiredAt: null, version: { increment: 1 } } })
    }

    const centerIds = await tx.center.findMany({ where: { slug: { in: [...new Set(ACTIVATION_TARGETS.map(({ centerSlug }) => centerSlug))] } }, select: { id: true, slug: true } })
    const centerIdBySlug = new Map(centerIds.map((center) => [center.slug, center.id]))
    for (const expected of ALLIANCE_OWNER_TARGETS) {
      const person = await tx.person.findUniqueOrThrow({ where: { studentId: expected.studentId }, select: { id: true, organizationPositions: { where: { revokedAt: null, type: 'ALLIANCE_OWNER' }, select: { id: true, centerId: true } } } })
      if (person.organizationPositions.length === 0) {
        const created = await tx.organizationPosition.create({ data: { personId: person.id, type: 'ALLIANCE_OWNER', appointedByAccountId: owner.accountId }, select: { id: true } })
        createdPositionIds.push(created.id)
      }
    }
    for (const expected of CENTER_MINISTER_TARGETS) {
      const person = await tx.person.findUniqueOrThrow({ where: { studentId: expected.studentId }, select: { id: true, organizationPositions: { where: { revokedAt: null, type: 'CENTER_MINISTER' }, select: { id: true, centerId: true } } } })
      const centerId = centerIdBySlug.get(expected.centerSlug)
      if (!centerId) throw new ActivationExecutionError('MINISTER_CENTER_MISMATCH', expected.centerSlug)
      if (person.organizationPositions.length === 0) {
        const created = await tx.organizationPosition.create({ data: { personId: person.id, type: 'CENTER_MINISTER', centerId, appointedByAccountId: owner.accountId }, select: { id: true } })
        createdPositionIds.push(created.id)
      }
    }
    for (const expected of ACTIVATION_TARGETS) {
      const person = await tx.person.findUniqueOrThrow({ where: { studentId: expected.studentId }, select: { id: true, membership: { select: { centerId: true, endedAt: true } }, account: { select: { id: true, adminLevel: true, adminCenterId: true } } } })
      if (!person.account || !person.membership || person.membership.endedAt) throw new ActivationExecutionError('TARGET_MEMBERSHIP_INVALID', expected.studentId)
      const adminLevel = expected.position === 'ALLIANCE_OWNER' ? 'OWNER' : 'ADMIN'
      const adminCenterId = expected.position === 'ALLIANCE_OWNER' ? null : person.membership.centerId
      if (person.account.adminLevel !== adminLevel || person.account.adminCenterId !== adminCenterId) {
        await tx.account.update({ where: { id: person.account.id }, data: { adminLevel, adminCenterId, version: { increment: 1 } } })
      }
      await tx.person.update({ where: { id: person.id }, data: { publicProfileEnabled: true } })
    }
    const after = await readActivationSnapshot(tx)
    const verification = buildAllianceOwnerActivationPlan(after)
    if (!verification.ok || !verification.alreadyApplied) throw new ActivationExecutionError('INVARIANT_FAILED', verification.ok ? 'Activation did not reach no-op state' : verification.errors.map(({ code }) => code).join(','))
    await assertActivationInvariants(tx, after)
    await tx.auditEvent.create({ data: {
      actorAccountId: null,
      actorType: 'SYSTEM',
      action: 'governance.alliance-owner.activation-applied',
      targetType: 'governance_migration',
      targetId: ACTIVATION_BATCH_KEY,
      before: { ...before, createdPositionIds } as Prisma.InputJsonObject,
      after: captureAfterState(after, createdPositionIds) as Prisma.InputJsonObject,
      reason: 'Activate the confirmed two alliance owners and seven center ministers, replacing the bootstrap test owner',
      requestId: ACTIVATION_BATCH_KEY,
    } })
    return { ok: true, alreadyApplied: false, batchKey: ACTIVATION_BATCH_KEY, snapshotSha256: plan.snapshotSha256, createdPositionIds }
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
}

export async function verifyActivation(db: PrismaClient): Promise<ActivationVerifyResult> {
  const snapshot = await readActivationSnapshot(db)
  const plan = buildAllianceOwnerActivationPlan(snapshot)
  if (!plan.ok) return { ok: false, snapshotSha256: plan.snapshotSha256, errors: plan.errors, warnings: plan.warnings }
  return { ok: plan.alreadyApplied, snapshotSha256: plan.snapshotSha256, errors: plan.alreadyApplied ? [] : [{ code: 'TEST_OWNER_STATE_INVALID', message: 'Activation is not yet applied' }], warnings: plan.warnings }
}

export async function rollbackActivation(db: PrismaClient): Promise<ActivationRollbackResult> {
  const database = await currentDatabase(db)
  if (!database) throw new ActivationExecutionError('DATABASE_UNAVAILABLE', 'Unable to determine current database')
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('hsd:organization-positions'))`
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${ACTIVATION_LOCK_KEY}))`
    const rolledBack = await tx.auditEvent.findFirst({ where: { action: 'governance.alliance-owner.activation-rolled-back', targetType: 'governance_migration', targetId: ACTIVATION_BATCH_KEY } })
    if (rolledBack) return { ok: true, alreadyRolledBack: true, batchKey: ACTIVATION_BATCH_KEY }
    const applied = await tx.auditEvent.findFirst({ where: { action: 'governance.alliance-owner.activation-applied', targetType: 'governance_migration', targetId: ACTIVATION_BATCH_KEY }, orderBy: { createdAt: 'desc' } })
    if (!applied) return { ok: true, alreadyRolledBack: true, batchKey: ACTIVATION_BATCH_KEY }
    const before = asBeforeState(applied.before)
    const after = asAfterState(applied.after)
    const owner = await tx.account.findUnique({ where: { id: before.testOwner.accountId }, select: { id: true, status: true } })
    if (!owner) throw new ActivationExecutionError('TEST_OWNER_MISSING', 'Cannot rollback after test-owner deletion')
    const current = await readActivationSnapshot(tx)
    assertAfterStateUnchanged(current, after)
    const now = new Date()
    await tx.organizationPosition.updateMany({ where: { id: { in: after.createdPositionIds }, revokedAt: null }, data: { revokedAt: now, revokedByAccountId: before.testOwner.accountId, reason: 'activation_rollback', version: { increment: 1 } } })
    for (const target of before.targets) {
      await tx.account.update({ where: { id: target.accountId }, data: { adminLevel: target.adminLevel, adminCenterId: target.adminCenterId, version: { increment: 1 } } })
      await tx.centerMembership.update({ where: { id: target.membershipId }, data: { duty: target.membershipDuty, version: { increment: 1 } } })
      const afterTarget = after.targets.find(({ studentId }) => studentId === target.studentId)
      if (!target.coreRelationId) {
        if (!afterTarget?.coreRelationId) throw new ActivationExecutionError('ROLLBACK_STATE_INVALID', `Created core relation for ${target.studentId} is missing from the journal`)
        await tx.coreMemberRelation.delete({ where: { id: afterTarget.coreRelationId } })
      } else {
        await tx.coreMemberRelation.update({ where: { id: target.coreRelationId }, data: { retiredAt: target.coreRelationRetiredAt ? new Date(target.coreRelationRetiredAt) : null, version: { increment: 1 } } })
      }
      await tx.person.update({ where: { id: target.personId }, data: { publicProfileEnabled: target.publicProfileEnabled } })
    }
    const restoredSessionIds = [...before.testOwner.activeSessionIds, ...before.targets.flatMap(({ activeSessionIds }) => activeSessionIds)]
    if (restoredSessionIds.length > 0) {
      const existingSessions = await tx.session.count({ where: { id: { in: restoredSessionIds } } })
      if (existingSessions !== restoredSessionIds.length) throw new ActivationExecutionError('ROLLBACK_STATE_CHANGED', 'A pre-activation session no longer exists')
      await tx.session.updateMany({ where: { id: { in: restoredSessionIds } }, data: { revokedAt: null } })
    }
    await tx.account.update({ where: { id: before.testOwner.accountId }, data: { status: before.testOwner.status, adminLevel: before.testOwner.adminLevel, adminCenterId: before.testOwner.adminCenterId, version: { increment: 1 } } })
    await tx.session.updateMany({ where: { accountId: { in: [before.testOwner.accountId, ...before.targets.map(({ accountId }) => accountId)] }, revokedAt: null }, data: { revokedAt: now } })
    await tx.auditEvent.create({ data: {
      actorAccountId: null, actorType: 'SYSTEM', action: 'governance.alliance-owner.activation-rolled-back', targetType: 'governance_migration', targetId: ACTIVATION_BATCH_KEY,
      before: after as Prisma.InputJsonObject, after: before as Prisma.InputJsonObject, reason: 'Rollback the governed alliance owner activation', requestId: `${ACTIVATION_BATCH_KEY}:rollback`,
    } })
    return { ok: true, alreadyRolledBack: false, batchKey: ACTIVATION_BATCH_KEY }
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
}

export async function retireTestOwner(db: PrismaClient, options: ActivationRetirementOptions): Promise<ActivationRetirementResult> {
  if (!options.expectedSnapshotSha256) throw new ActivationExecutionError('SNAPSHOT_REQUIRED', 'A fresh retirement snapshot hash is required')
  const database = await currentDatabase(db)
  if (database !== options.expectedDatabase) throw new ActivationExecutionError('DATABASE_NOT_ALLOWED', `Expected ${options.expectedDatabase}, got ${database}`)
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('hsd:organization-positions'))`
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${ACTIVATION_LOCK_KEY}))`
    await lockActivationScope(tx)

    const retirementAudit = await tx.auditEvent.findFirst({
      where: { action: 'governance.alliance-owner.test-owner-retired', targetType: 'governance_migration', targetId: ACTIVATION_BATCH_KEY },
      orderBy: { createdAt: 'desc' },
    })
    const existingAccount = await tx.account.findUnique({ where: { username: ACTIVATION_TEST_OWNER_USERNAME }, select: { id: true, personId: true } })
    if (retirementAudit) {
      if (existingAccount) throw new ActivationExecutionError('RETIREMENT_STATE_CHANGED', 'Retirement audit exists but test-owner still exists')
      const retirementBefore = retirementAudit.before && typeof retirementAudit.before === 'object' && !Array.isArray(retirementAudit.before)
        ? retirementAudit.before as Record<string, unknown>
        : {}
      const retiredPersonId = typeof retirementBefore.personId === 'string' ? retirementBefore.personId : null
      if (!retiredPersonId) throw new ActivationExecutionError('RETIREMENT_STATE_INVALID', 'Retirement audit does not identify the retired person')
      const retiredPerson = retiredPersonId ? await tx.person.findUnique({ where: { id: retiredPersonId }, select: { id: true } }) : null
      if (retiredPerson) throw new ActivationExecutionError('RETIREMENT_STATE_CHANGED', 'Retirement audit exists but test-owner person still exists')
      const after = retirementAudit.after && typeof retirementAudit.after === 'object' && !Array.isArray(retirementAudit.after)
        ? retirementAudit.after as Record<string, unknown>
        : {}
      return {
        ok: true,
        alreadyRetired: true,
        batchKey: ACTIVATION_BATCH_KEY,
        transferredUploadCount: numberFromJson(after.transferredUploadCount),
        transferredProjectCount: numberFromJson(after.transferredProjectCount),
        transferredPositionCount: numberFromJson(after.transferredPositionCount),
      }
    }

    const snapshot = await readActivationSnapshot(tx)
    if (hashActivationSnapshot(snapshot) !== options.expectedSnapshotSha256) {
      throw new ActivationExecutionError('SNAPSHOT_CONFLICT', 'Retirement snapshot changed before apply')
    }
    const plan = buildAllianceOwnerActivationPlan(snapshot)
    if (!plan.ok) throw new ActivationExecutionError('PREFLIGHT_FAILED', plan.errors.map(({ code }) => code).join(','))
    if (!plan.alreadyApplied) throw new ActivationExecutionError('RETIREMENT_NOT_READY', 'Activation verify must pass before retiring test-owner')
    const bootstrap = snapshot.testOwner
    if (!bootstrap) throw new ActivationExecutionError('TEST_OWNER_MISSING', 'Bootstrap test-owner account is missing')
    if (bootstrap.status !== 'DISABLED' || bootstrap.adminLevel !== 'OWNER' || bootstrap.activeSessionCount !== 0) {
      throw new ActivationExecutionError('RETIREMENT_NOT_READY', 'Bootstrap test-owner must be disabled with no active sessions')
    }
    const replacement = snapshot.targets.find(({ studentId }) => studentId === ALLIANCE_OWNER_TARGETS[0].studentId)
    if (!replacement || replacement.account.status !== 'ENABLED' || replacement.account.adminLevel !== 'OWNER' || replacement.account.adminCenterId !== null) {
      throw new ActivationExecutionError('RETIREMENT_NOT_READY', 'The first confirmed alliance owner is not ready to receive bootstrap references')
    }
    await lockRetirementReferences(tx, bootstrap.accountId)

    const applied = await tx.auditEvent.findFirst({
      where: { action: 'governance.alliance-owner.activation-applied', targetType: 'governance_migration', targetId: ACTIVATION_BATCH_KEY },
      orderBy: { createdAt: 'desc' },
    })
    if (!applied) throw new ActivationExecutionError('RETIREMENT_NOT_READY', 'Activation audit is missing')
    const activationAfter = asAfterState(applied.after)
    const createdPositionIds = [...activationAfter.createdPositionIds]
    if (createdPositionIds.length !== ACTIVATION_TARGETS.length) {
      throw new ActivationExecutionError('RETIREMENT_STATE_INVALID', 'Activation audit does not contain the complete position batch')
    }

    const accountReferences = await readForeignKeyReferences(tx, 'accounts', bootstrap.accountId)
    const unexpectedAccountReferences = accountReferences.filter((reference) => {
      if (reference.tableName === 'sessions' && reference.columnName === 'account_id') return false
      if (reference.tableName === 'uploads' && reference.columnName === 'created_by_account_id') return false
      if (reference.tableName === 'projects' && reference.columnName === 'created_by_account_id') return false
      if (reference.tableName === 'organization_positions' && reference.columnName === 'appointed_by_account_id') return false
      return reference.count > 0
    })
    if (unexpectedAccountReferences.length > 0) {
      throw new ActivationExecutionError('TEST_OWNER_ACCOUNT_REFERENCES_UNEXPECTED', unexpectedAccountReferences.map(formatForeignKeyReference).join(','))
    }

    const appointedPositions = await tx.organizationPosition.findMany({
      where: { appointedByAccountId: bootstrap.accountId },
      select: { id: true },
      orderBy: { id: 'asc' },
    })
    const appointedPositionIds = appointedPositions.map(({ id }) => id).sort()
    const expectedPositionIds = [...createdPositionIds].sort()
    if (appointedPositionIds.length !== expectedPositionIds.length || appointedPositionIds.some((id, index) => id !== expectedPositionIds[index])) {
      throw new ActivationExecutionError('TEST_OWNER_REFERENCE_SET_CHANGED', 'Bootstrap account has an unexpected organization-position reference set')
    }

    const personReferences = await readForeignKeyReferences(tx, 'people', bootstrap.personId)
    const unexpectedPersonReferences = personReferences.filter((reference) => !(reference.tableName === 'accounts' && reference.columnName === 'person_id') && reference.count > 0)
    if (unexpectedPersonReferences.length > 0) {
      throw new ActivationExecutionError('TEST_OWNER_PERSON_REFERENCES_UNEXPECTED', unexpectedPersonReferences.map(formatForeignKeyReference).join(','))
    }

    const transferredUploadCount = (await tx.upload.updateMany({ where: { createdByAccountId: bootstrap.accountId }, data: { createdByAccountId: replacement.account.id } })).count
    const transferredProjectCount = (await tx.project.updateMany({ where: { createdByAccountId: bootstrap.accountId }, data: { createdByAccountId: replacement.account.id } })).count
    const transferredPositionCount = (await tx.organizationPosition.updateMany({ where: { id: { in: createdPositionIds }, appointedByAccountId: bootstrap.accountId }, data: { appointedByAccountId: replacement.account.id, version: { increment: 1 } } })).count
    if (transferredPositionCount !== createdPositionIds.length) throw new ActivationExecutionError('TEST_OWNER_REFERENCE_SET_CHANGED', 'Not all activation positions were transferred')

    await tx.session.deleteMany({ where: { accountId: bootstrap.accountId } })
    await tx.account.delete({ where: { id: bootstrap.accountId } })
    await tx.person.delete({ where: { id: bootstrap.personId } })
    await tx.auditEvent.create({ data: {
      actorAccountId: null,
      actorType: 'SYSTEM',
      action: 'governance.alliance-owner.test-owner-retired',
      targetType: 'governance_migration',
      targetId: ACTIVATION_BATCH_KEY,
      before: {
        accountId: bootstrap.accountId,
        personId: bootstrap.personId,
        username: bootstrap.username,
        status: bootstrap.status,
        adminLevel: bootstrap.adminLevel,
        uploadCount: bootstrap.uploadCount,
        projectCount: bootstrap.projectCount,
        appointedPositionIds: createdPositionIds,
      } as Prisma.InputJsonObject,
      after: {
        deleted: true,
        replacementAccountId: replacement.account.id,
        transferredUploadCount,
        transferredProjectCount,
        transferredPositionCount,
        createdPositionIds,
      } as Prisma.InputJsonObject,
      reason: 'Transfer bootstrap-owned records to the first confirmed alliance owner and retire test-owner',
      requestId: `${ACTIVATION_BATCH_KEY}:retire-test-owner`,
    } })
    return { ok: true, alreadyRetired: false, batchKey: ACTIVATION_BATCH_KEY, transferredUploadCount, transferredProjectCount, transferredPositionCount }
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
}

async function currentDatabase(db: ActivationDb): Promise<string> {
  const row = (await db.$queryRaw<Array<{ current_database: string }>>`SELECT current_database()`).at(0)
  if (!row) throw new ActivationExecutionError('DATABASE_UNAVAILABLE', 'Unable to determine current database')
  return row.current_database
}

async function lockActivationScope(tx: Prisma.TransactionClient): Promise<void> {
  const ids = ACTIVATION_TARGETS.map(({ studentId }) => studentId)
  await tx.$queryRaw`SELECT id FROM people WHERE student_id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`
  await tx.$queryRaw`SELECT id FROM accounts WHERE username = ${ACTIVATION_TEST_OWNER_USERNAME} OR person_id IN (SELECT id FROM people WHERE student_id IN (${Prisma.join(ids)})) ORDER BY id FOR UPDATE`
  await tx.$queryRaw`SELECT id FROM center_memberships WHERE person_id IN (SELECT id FROM people WHERE student_id IN (${Prisma.join(ids)})) ORDER BY id FOR UPDATE`
  await tx.$queryRaw`SELECT id FROM organization_positions WHERE person_id IN (SELECT id FROM people WHERE student_id IN (${Prisma.join(ids)})) AND revoked_at IS NULL ORDER BY id FOR UPDATE`
}

async function lockRetirementReferences(tx: Prisma.TransactionClient, accountId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM uploads WHERE created_by_account_id = ${accountId}::uuid ORDER BY id FOR UPDATE`
  await tx.$queryRaw`SELECT id FROM projects WHERE created_by_account_id = ${accountId}::uuid ORDER BY id FOR UPDATE`
  await tx.$queryRaw`SELECT id FROM organization_positions WHERE appointed_by_account_id = ${accountId}::uuid ORDER BY id FOR UPDATE`
}

type ForeignKeyReference = { tableSchema: string; tableName: string; columnName: string; constraintName: string; count: number }

async function readForeignKeyReferences(tx: Prisma.TransactionClient, parentTable: 'accounts' | 'people', parentId: string): Promise<ForeignKeyReference[]> {
  const columns = await tx.$queryRaw<Array<{ tableSchema: string; tableName: string; columnName: string; constraintName: string }>>`
    SELECT child_namespace.nspname AS "tableSchema",
           child_table.relname AS "tableName",
           child_column.attname AS "columnName",
           constraint_info.conname AS "constraintName"
    FROM pg_constraint constraint_info
    JOIN pg_class child_table ON child_table.oid = constraint_info.conrelid
    JOIN pg_namespace child_namespace ON child_namespace.oid = child_table.relnamespace
    JOIN pg_class parent_table ON parent_table.oid = constraint_info.confrelid
    JOIN pg_namespace parent_namespace ON parent_namespace.oid = parent_table.relnamespace
    JOIN LATERAL unnest(constraint_info.conkey) WITH ORDINALITY AS child_key(attnum, ordinality) ON TRUE
    JOIN LATERAL unnest(constraint_info.confkey) WITH ORDINALITY AS parent_key(attnum, ordinality) ON parent_key.ordinality = child_key.ordinality
    JOIN pg_attribute child_column ON child_column.attrelid = child_table.oid AND child_column.attnum = child_key.attnum
    JOIN pg_attribute parent_column ON parent_column.attrelid = parent_table.oid AND parent_column.attnum = parent_key.attnum
    WHERE constraint_info.contype = 'f'
      AND child_namespace.nspname = 'public'
      AND parent_namespace.nspname = 'public'
      AND parent_table.relname = ${parentTable}
      AND parent_column.attname = 'id'
    ORDER BY child_namespace.nspname, child_table.relname, child_column.attname, constraint_info.conname
  `
  const references: ForeignKeyReference[] = []
  for (const column of columns) {
    if (![column.tableSchema, column.tableName, column.columnName].every((value) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(value))) {
      throw new ActivationExecutionError('RETIREMENT_STATE_INVALID', 'Unexpected identifier in account foreign-key metadata')
    }
    const qualifiedTable = `"${column.tableSchema}"."${column.tableName}"`
    const qualifiedColumn = `"${column.columnName}"`
    const rows = await tx.$queryRawUnsafe<Array<{ count: bigint }>>(`SELECT COUNT(*)::bigint AS count FROM ${qualifiedTable} WHERE ${qualifiedColumn} = $1::uuid`, parentId)
    references.push({ tableSchema: column.tableSchema, tableName: column.tableName, columnName: column.columnName, constraintName: column.constraintName, count: Number(rows[0]?.count ?? 0n) })
  }
  return references
}

const formatForeignKeyReference = (reference: ForeignKeyReference): string => `${reference.tableName}.${reference.columnName}=${reference.count}`

const numberFromJson = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) ? value : 0

async function assertActivationInvariants(tx: Prisma.TransactionClient, snapshot: ActivationSnapshot): Promise<void> {
  const ownerIds = new Set(snapshot.enabledOwners.map(({ personId }) => personId))
  const expectedOwnerIds = new Set(snapshot.targets.filter(({ position }) => position === 'ALLIANCE_OWNER').map(({ personId }) => personId))
  const ministerIds = new Set(snapshot.activeCenterMinisterPositions.map(({ personId }) => personId))
  if (snapshot.enabledOwners.length !== 2 || snapshot.activeAllianceOwnerPositions.length !== 2 || ownerIds.size !== 2 || ![...ownerIds].every((id) => expectedOwnerIds.has(id))) throw new ActivationExecutionError('INVARIANT_FAILED', 'Alliance owner invariant failed')
  if (snapshot.activeCenterMinisterPositions.length !== 7 || snapshot.enabledAdmins.length !== 7 || ministerIds.size !== 7) throw new ActivationExecutionError('INVARIANT_FAILED', 'Center minister invariant failed')
  const targetPersonIds = snapshot.targets.map(({ personId }) => personId)
  const legacyLeadershipCount = await tx.centerLeadership.count({ where: { personId: { in: targetPersonIds } } })
  if (legacyLeadershipCount !== 0) throw new ActivationExecutionError('INVARIANT_FAILED', 'Legacy center leadership must not be created')
}

type BeforeState = {
  testOwner: { accountId: string; status: 'ENABLED' | 'DISABLED'; adminLevel: 'MEMBER' | 'ADMIN' | 'OWNER'; adminCenterId: string | null; activeSessionIds: string[] }
  targets: Array<{ studentId: string; personId: string; accountId: string; membershipId: string; membershipDuty: 'REGULAR' | 'CORE'; coreRelationId: string | null; coreRelationRetiredAt: string | null; adminLevel: 'MEMBER' | 'ADMIN' | 'OWNER'; adminCenterId: string | null; publicProfileEnabled: boolean; activeSessionIds: string[] }>
  createdPositionIds?: string[]
}
type AfterState = {
  createdPositionIds: string[]
  targets: Array<{ studentId: string; accountId: string; membershipVersion: number; coreRelationId: string; coreRelationVersion: number; accountVersion: number; adminLevel: 'MEMBER' | 'ADMIN' | 'OWNER'; adminCenterId: string | null; publicProfileEnabled: boolean; positionIds: string[] }>
  testOwner: { accountId: string; status: string; version: number; adminLevel: 'MEMBER' | 'ADMIN' | 'OWNER'; adminCenterId: string | null; activeSessionCount: number }
}

function captureBeforeState(snapshot: ActivationSnapshot): BeforeState {
  if (!snapshot.testOwner) throw new ActivationExecutionError('TEST_OWNER_MISSING', 'Bootstrap test-owner account is missing')
  return {
    testOwner: { accountId: snapshot.testOwner.accountId, status: snapshot.testOwner.status, adminLevel: snapshot.testOwner.adminLevel, adminCenterId: snapshot.testOwner.adminCenterId ?? null, activeSessionIds: snapshot.testOwner.activeSessionIds ?? [] },
    targets: snapshot.targets.map((target) => ({
      studentId: target.studentId, personId: target.personId, accountId: target.account.id, membershipId: target.membership.id ?? '', membershipDuty: target.membership.duty,
      coreRelationId: target.coreMemberRelation?.id ?? null, coreRelationRetiredAt: target.coreMemberRelation?.retiredAt ?? null,
      adminLevel: target.account.adminLevel, adminCenterId: target.account.adminCenterId ?? null, publicProfileEnabled: target.account.publicProfileEnabled, activeSessionIds: target.account.activeSessionIds ?? [],
    })),
  }
}

function captureAfterState(snapshot: ActivationSnapshot, createdPositionIds: string[]): AfterState {
  return {
    createdPositionIds,
    targets: snapshot.targets.map((target) => ({ studentId: target.studentId, accountId: target.account.id, membershipVersion: target.membership.version, coreRelationId: target.coreMemberRelation?.id ?? '', coreRelationVersion: target.coreMemberRelation?.version ?? 0, accountVersion: target.account.version, adminLevel: target.account.adminLevel, adminCenterId: target.account.adminCenterId ?? null, publicProfileEnabled: target.account.publicProfileEnabled, positionIds: target.activePositions.filter((position) => position.type === target.position).map(({ id }) => id) })),
    testOwner: { accountId: snapshot.testOwner!.accountId, status: snapshot.testOwner!.status, version: snapshot.testOwner!.version ?? 0, adminLevel: snapshot.testOwner!.adminLevel, adminCenterId: snapshot.testOwner!.adminCenterId ?? null, activeSessionCount: snapshot.testOwner!.activeSessionCount },
  }
}

function asBeforeState(value: Prisma.JsonValue | null): BeforeState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ActivationExecutionError('ROLLBACK_STATE_INVALID', 'Activation audit before state is invalid')
  return value as unknown as BeforeState
}
function asAfterState(value: Prisma.JsonValue | null): AfterState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ActivationExecutionError('ROLLBACK_STATE_INVALID', 'Activation audit after state is invalid')
  return value as unknown as AfterState
}
function assertAfterStateUnchanged(snapshot: ActivationSnapshot, after: AfterState): void {
  if (!snapshot.testOwner || snapshot.testOwner.accountId !== after.testOwner.accountId || snapshot.testOwner.status !== after.testOwner.status || snapshot.testOwner.version !== after.testOwner.version || snapshot.testOwner.adminLevel !== after.testOwner.adminLevel || (snapshot.testOwner.adminCenterId ?? null) !== after.testOwner.adminCenterId || snapshot.testOwner.activeSessionCount !== after.testOwner.activeSessionCount) {
    throw new ActivationExecutionError('ROLLBACK_STATE_CHANGED', 'Bootstrap account changed after activation')
  }
  for (const target of after.targets) {
    const current = snapshot.targets.find(({ studentId }) => studentId === target.studentId)
    if (!current || current.account.id !== target.accountId || current.membership.version !== target.membershipVersion || current.coreMemberRelation?.id !== target.coreRelationId || current.coreMemberRelation?.version !== target.coreRelationVersion || current.account.version !== target.accountVersion || current.account.adminLevel !== target.adminLevel || (current.account.adminCenterId ?? null) !== target.adminCenterId || current.account.publicProfileEnabled !== target.publicProfileEnabled) throw new ActivationExecutionError('ROLLBACK_STATE_CHANGED', `Target ${target.studentId} changed after activation`)
    if (!target.positionIds.every((id) => current.activePositions.some((position) => position.id === id))) throw new ActivationExecutionError('ROLLBACK_STATE_CHANGED', `Position state for ${target.studentId} changed after activation`)
  }
}

const stableNormalize = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return [...value].map(stableNormalize).sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)))
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, entry]) => [key, stableNormalize(entry)]))
  }
  return value
}

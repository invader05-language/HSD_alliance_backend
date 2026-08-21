import { createHash } from 'node:crypto'
import { Prisma, PrismaClient } from '@prisma/client'

export type CoreMemberRosterTarget = {
  studentId: string
  name: string
  centerSlug: 'baize-development' | 'new-media' | 'tuowei-planning'
}

export const CORE_MEMBER_ROSTER_TARGETS = [
  { studentId: '202402210347', name: '周颖琦', centerSlug: 'baize-development' },
  { studentId: '202402210136', name: '郭仙鹤', centerSlug: 'baize-development' },
  { studentId: '202402210074', name: '黄依雯', centerSlug: 'baize-development' },
  { studentId: '202402210332', name: '刘欣羽', centerSlug: 'baize-development' },
  { studentId: '202402210396', name: '陈绮婷', centerSlug: 'baize-development' },
  { studentId: '202402210080', name: '邓繁', centerSlug: 'baize-development' },
  { studentId: '202402151071', name: '李慧', centerSlug: 'baize-development' },
  { studentId: '202402210200', name: '梁本洋', centerSlug: 'baize-development' },
  { studentId: '202402151095', name: '林楚泰', centerSlug: 'baize-development' },
  { studentId: '202402210007', name: '郑周游', centerSlug: 'baize-development' },
  { studentId: '202402210387', name: '胡彦捷', centerSlug: 'new-media' },
  { studentId: '202402210021', name: '李嘉颖', centerSlug: 'new-media' },
  { studentId: '202402210264', name: '洪璟瑜', centerSlug: 'new-media' },
  { studentId: '202402210348', name: '周涵知', centerSlug: 'new-media' },
  { studentId: '202402210366', name: '卫潇霖', centerSlug: 'new-media' },
  { studentId: '202402210069', name: '吴浩', centerSlug: 'new-media' },
  { studentId: '202402210037', name: '彭子恒', centerSlug: 'new-media' },
  { studentId: '202402210326', name: '伍炳旭', centerSlug: 'tuowei-planning' },
] as const satisfies readonly CoreMemberRosterTarget[]

export type CoreMemberRosterSnapshotTarget = CoreMemberRosterTarget & {
  personId: string
  personVersion?: number
  account: {
    id: string
    status: string
    adminLevel: string
    version?: number
  }
  center: {
    slug: string
    active: boolean
  }
  membership: {
    id: string
    centerSlug: string
    formal: boolean
    active: boolean
    duty: string
    version?: number
  }
  coreMemberRelation: {
    id: string
    retiredAt: string | null
    version?: number
  } | null
  publicMemberProjection: {
    exists: boolean
    enabled: boolean
  }
  activePositions: Array<{
    id: string
    type: string
    centerSlug: string | null
  }>
}

export type CoreMemberRosterSnapshot = {
  targets: CoreMemberRosterSnapshotTarget[]
}

export type CoreRosterAction =
  | { type: 'SET_MEMBERSHIP_CORE'; personId: string; membershipId: string }
  | { type: 'CREATE_CORE_RELATION'; personId: string }
  | { type: 'REACTIVATE_CORE_RELATION'; personId: string; relationId: string }
  | { type: 'ENABLE_PUBLIC_PROFILE'; personId: string }
  | { type: 'ASSERT_CORE_ROSTER_INVARIANTS' }

export type CoreMemberRosterValidationErrorCode =
  | 'TARGET_MISSING'
  | 'TARGET_UNEXPECTED'
  | 'TARGET_DUPLICATE'
  | 'TARGET_IDENTITY_MISMATCH'
  | 'TARGET_CENTER_MISMATCH'
  | 'TARGET_NOT_FORMAL'
  | 'TARGET_ACCOUNT_NOT_ENABLED'
  | 'TARGET_ACCOUNT_LEVEL_INVALID'
  | 'TARGET_MEMBERSHIP_INVALID'
  | 'TARGET_CENTER_NOT_ACTIVE'
  | 'TARGET_ACTIVE_POSITION_CONFLICT'
  | 'PUBLIC_PROJECTION_MISSING'

export type CoreMemberRosterValidationError = {
  code: CoreMemberRosterValidationErrorCode
  studentId: string
}

export type CoreMemberRosterPlan =
  | {
      ok: false
      alreadyApplied: false
      snapshotSha256: string
      actions: []
      errors: CoreMemberRosterValidationError[]
    }
  | {
      ok: true
      alreadyApplied: boolean
      snapshotSha256: string
      actions: CoreRosterAction[]
      errors: []
    }

const targetOrder = (left: CoreMemberRosterSnapshotTarget, right: CoreMemberRosterSnapshotTarget) =>
  left.centerSlug.localeCompare(right.centerSlug) || left.studentId.localeCompare(right.studentId)

export const buildCoreMemberRosterPlan = (snapshot: CoreMemberRosterSnapshot): CoreMemberRosterPlan => {
  const snapshotSha256 = hashCoreMemberRosterSnapshot(snapshot)
  const errors: CoreMemberRosterValidationError[] = []
  const expectedByStudentId = new Map<string, CoreMemberRosterTarget>(
    CORE_MEMBER_ROSTER_TARGETS.map((target) => [target.studentId, target]),
  )
  const actualByStudentId = new Map<string, CoreMemberRosterSnapshotTarget[]>()

  for (const target of snapshot.targets) {
    const matches = actualByStudentId.get(target.studentId) ?? []
    matches.push(target)
    actualByStudentId.set(target.studentId, matches)
  }

  for (const expected of CORE_MEMBER_ROSTER_TARGETS) {
    const matches = actualByStudentId.get(expected.studentId) ?? []
    if (matches.length === 0) {
      errors.push({ code: 'TARGET_MISSING', studentId: expected.studentId })
      continue
    }
    if (matches.length > 1) errors.push({ code: 'TARGET_DUPLICATE', studentId: expected.studentId })

    for (const actual of matches) {
      if (actual.name !== expected.name) {
        errors.push({ code: 'TARGET_IDENTITY_MISMATCH', studentId: expected.studentId })
      }
      if (
        actual.centerSlug !== expected.centerSlug
        || actual.center.slug !== expected.centerSlug
        || actual.membership.centerSlug !== expected.centerSlug
      ) {
        errors.push({ code: 'TARGET_CENTER_MISMATCH', studentId: expected.studentId })
      }
      if (!actual.membership.formal) errors.push({ code: 'TARGET_NOT_FORMAL', studentId: expected.studentId })
      if (actual.account.status !== 'ENABLED') {
        errors.push({ code: 'TARGET_ACCOUNT_NOT_ENABLED', studentId: expected.studentId })
      }
      if (actual.account.adminLevel !== 'MEMBER') {
        errors.push({ code: 'TARGET_ACCOUNT_LEVEL_INVALID', studentId: expected.studentId })
      }
      if (!actual.membership.active) {
        errors.push({ code: 'TARGET_MEMBERSHIP_INVALID', studentId: expected.studentId })
      }
      if (!actual.center.active) errors.push({ code: 'TARGET_CENTER_NOT_ACTIVE', studentId: expected.studentId })
      if (actual.activePositions.length > 0) {
        errors.push({ code: 'TARGET_ACTIVE_POSITION_CONFLICT', studentId: expected.studentId })
      }
      if (!actual.publicMemberProjection.exists) {
        errors.push({ code: 'PUBLIC_PROJECTION_MISSING', studentId: expected.studentId })
      }
    }
  }

  for (const studentId of actualByStudentId.keys()) {
    if (!expectedByStudentId.has(studentId)) errors.push({ code: 'TARGET_UNEXPECTED', studentId })
  }

  if (errors.length > 0) {
    errors.sort((left, right) => left.studentId.localeCompare(right.studentId) || left.code.localeCompare(right.code))
    return { ok: false, alreadyApplied: false, snapshotSha256, actions: [], errors }
  }

  const actions: CoreRosterAction[] = []
  for (const target of [...snapshot.targets].sort(targetOrder)) {
    if (target.membership.duty !== 'CORE') {
      actions.push({ type: 'SET_MEMBERSHIP_CORE', personId: target.personId, membershipId: target.membership.id })
    }
    if (target.coreMemberRelation === null) {
      actions.push({ type: 'CREATE_CORE_RELATION', personId: target.personId })
    } else if (target.coreMemberRelation.retiredAt !== null) {
      actions.push({
        type: 'REACTIVATE_CORE_RELATION',
        personId: target.personId,
        relationId: target.coreMemberRelation.id,
      })
    }
    if (!target.publicMemberProjection.enabled) {
      actions.push({ type: 'ENABLE_PUBLIC_PROFILE', personId: target.personId })
    }
  }

  if (actions.length === 0) return { ok: true, alreadyApplied: true, snapshotSha256, actions: [], errors: [] }
  actions.push({ type: 'ASSERT_CORE_ROSTER_INVARIANTS' })
  return { ok: true, alreadyApplied: false, snapshotSha256, actions, errors: [] }
}

const canonicalize = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(canonicalize).sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)))
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, nestedValue]) => [key, canonicalize(nestedValue)]),
    )
  }
  return value
}

export const hashCoreMemberRosterSnapshot = (snapshot: CoreMemberRosterSnapshot) =>
  createHash('sha256').update(JSON.stringify(canonicalize(snapshot))).digest('hex')

export const CORE_MEMBER_ROSTER_BATCH_KEY = 'core-member-roster-20260816-v1'
export const CORE_MEMBER_ROSTER_LOCK_KEY = 'hsd:core-member-roster'

export type CoreMemberRosterExecutionErrorCode =
  | 'DATABASE_NOT_ALLOWED'
  | 'DATABASE_UNAVAILABLE'
  | 'SNAPSHOT_REQUIRED'
  | 'SNAPSHOT_CONFLICT'
  | 'PREFLIGHT_FAILED'
  | 'INVARIANT_FAILED'
  | 'ROLLBACK_STATE_CHANGED'
  | 'ROLLBACK_STATE_INVALID'

export class CoreMemberRosterExecutionError extends Error {
  constructor(public readonly code: CoreMemberRosterExecutionErrorCode, message: string) {
    super(message)
    this.name = 'CoreMemberRosterExecutionError'
  }
}

type CoreMemberRosterDb = PrismaClient | Prisma.TransactionClient

const targetIds = CORE_MEMBER_ROSTER_TARGETS.map(({ studentId }) => studentId)

export async function currentCoreMemberRosterDatabase(db: CoreMemberRosterDb): Promise<string> {
  const row = (await db.$queryRaw<Array<{ current_database: string }>>`SELECT current_database()`).at(0)
  if (!row?.current_database) throw new CoreMemberRosterExecutionError('DATABASE_UNAVAILABLE', 'Unable to determine current database')
  return row.current_database
}

export async function readCoreMemberRosterSnapshot(db: CoreMemberRosterDb): Promise<CoreMemberRosterSnapshot> {
  const people = await db.person.findMany({
    where: { studentId: { in: targetIds } },
    select: {
      id: true,
      studentId: true,
      name: true,
      version: true,
      status: true,
      publicProfileEnabled: true,
      account: { select: { id: true, status: true, adminLevel: true, version: true } },
      membership: {
        select: {
          id: true,
          centerId: true,
          duty: true,
          version: true,
          endedAt: true,
          center: { select: { slug: true, active: true } },
        },
      },
      coreRelation: { select: { id: true, retiredAt: true, version: true } },
      publicMemberProjection: { select: { id: true } },
      organizationPositions: {
        where: { revokedAt: null },
        select: { id: true, type: true, center: { select: { slug: true } } },
      },
    },
  })

  const expectedByStudentId = new Map<string, CoreMemberRosterTarget>(CORE_MEMBER_ROSTER_TARGETS.map((target) => [target.studentId, target]))
  return {
    targets: people
      .sort((left, right) => left.studentId.localeCompare(right.studentId))
      .map((person) => {
        const expected = expectedByStudentId.get(person.studentId)
        const membership = person.membership
        return {
          studentId: person.studentId,
          name: person.name,
          centerSlug: (expected?.centerSlug ?? membership?.center.slug ?? '') as CoreMemberRosterTarget['centerSlug'],
          personId: person.id,
          personVersion: person.version,
          account: {
            id: person.account?.id ?? '',
            status: person.account?.status ?? 'DISABLED',
            adminLevel: person.account?.adminLevel ?? 'MEMBER',
            version: person.account?.version,
          },
          center: {
            slug: membership?.center.slug ?? '',
            active: membership?.center.active ?? false,
          },
          membership: {
            id: membership?.id ?? '',
            centerSlug: membership?.center.slug ?? '',
            formal: person.status === 'FORMAL_MEMBER',
            active: membership?.endedAt === null,
            duty: membership?.duty ?? 'REGULAR',
            version: membership?.version,
          },
          coreMemberRelation: person.coreRelation
            ? { id: person.coreRelation.id, retiredAt: person.coreRelation.retiredAt?.toISOString() ?? null, version: person.coreRelation.version }
            : null,
          publicMemberProjection: { exists: Boolean(person.publicMemberProjection), enabled: person.publicProfileEnabled },
          activePositions: person.organizationPositions.map((position) => ({
            id: position.id,
            type: position.type,
            centerSlug: position.center?.slug ?? null,
          })),
        }
      }),
  }
}

export type CoreMemberRosterApplyOptions = {
  expectedDatabase: string
  expectedSnapshotSha256: string
}

export type CoreMemberRosterApplyResult = {
  ok: true
  alreadyApplied: boolean
  batchKey: string
  snapshotSha256: string
  changedCount: number
}

type CoreMemberRosterJournalTarget = {
  studentId: string
  personId: string
  personVersion?: number
  membershipId: string
  membershipDuty: string
  membershipVersion?: number
  coreRelationId: string | null
  coreRelationRetiredAt: string | null
  coreRelationVersion?: number
  publicProfileEnabled: boolean
}

const journalTarget = (target: CoreMemberRosterSnapshotTarget): CoreMemberRosterJournalTarget => ({
  studentId: target.studentId,
  personId: target.personId,
  personVersion: target.personVersion,
  membershipId: target.membership.id,
  membershipDuty: target.membership.duty,
  membershipVersion: target.membership.version,
  coreRelationId: target.coreMemberRelation?.id ?? null,
  coreRelationRetiredAt: target.coreMemberRelation?.retiredAt ?? null,
  coreRelationVersion: target.coreMemberRelation?.version,
  publicProfileEnabled: target.publicMemberProjection.enabled,
})

const journalObject = (targets: CoreMemberRosterJournalTarget[]): Prisma.InputJsonObject => ({
  targets: targets as unknown as Prisma.InputJsonValue[],
})

const readBatchJournal = (value: Prisma.JsonValue | null | undefined): CoreMemberRosterJournalTarget[] => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CoreMemberRosterExecutionError('ROLLBACK_STATE_INVALID', 'Core roster batch journal is malformed')
  const targets = (value as Record<string, unknown>).targets
  if (!Array.isArray(targets)) throw new CoreMemberRosterExecutionError('ROLLBACK_STATE_INVALID', 'Core roster batch journal targets are missing')
  return targets as CoreMemberRosterJournalTarget[]
}

const assertJournalMatchesSnapshot = (snapshot: CoreMemberRosterSnapshot, expected: CoreMemberRosterJournalTarget[], message: string): void => {
  const byStudentId = new Map(snapshot.targets.map((target) => [target.studentId, target]))
  for (const journal of expected) {
    const target = byStudentId.get(journal.studentId)
    if (!target
      || target.personId !== journal.personId
      || (journal.personVersion !== undefined && target.personVersion !== journal.personVersion)
      || target.membership.id !== journal.membershipId
      || target.membership.duty !== journal.membershipDuty
      || (journal.membershipVersion !== undefined && target.membership.version !== journal.membershipVersion)
      || (target.coreMemberRelation?.id ?? null) !== journal.coreRelationId
      || (target.coreMemberRelation?.retiredAt ?? null) !== journal.coreRelationRetiredAt
      || (journal.coreRelationVersion !== undefined && target.coreMemberRelation?.version !== journal.coreRelationVersion)
      || target.publicMemberProjection.enabled !== journal.publicProfileEnabled) {
      throw new CoreMemberRosterExecutionError('ROLLBACK_STATE_CHANGED', message)
    }
  }
}

const lockCoreMemberRosterScope = async (tx: Prisma.TransactionClient): Promise<void> => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${CORE_MEMBER_ROSTER_LOCK_KEY}))`
  await tx.$queryRaw`SELECT id FROM people WHERE student_id IN (${Prisma.join(targetIds)}) FOR UPDATE`
  await tx.$queryRaw`SELECT id FROM center_memberships WHERE person_id IN (SELECT id FROM people WHERE student_id IN (${Prisma.join(targetIds)})) FOR UPDATE`
  await tx.$queryRaw`SELECT id FROM core_member_relations WHERE person_id IN (SELECT id FROM people WHERE student_id IN (${Prisma.join(targetIds)})) FOR UPDATE`
}

export async function applyCoreMemberRoster(db: PrismaClient, options: CoreMemberRosterApplyOptions): Promise<CoreMemberRosterApplyResult> {
  if (!options.expectedDatabase) throw new CoreMemberRosterExecutionError('DATABASE_NOT_ALLOWED', 'Expected database is required')
  if (!options.expectedSnapshotSha256) throw new CoreMemberRosterExecutionError('SNAPSHOT_REQUIRED', 'A fresh snapshot hash is required')
  const database = await currentCoreMemberRosterDatabase(db)
  if (database !== options.expectedDatabase) throw new CoreMemberRosterExecutionError('DATABASE_NOT_ALLOWED', `Expected ${options.expectedDatabase}, got ${database}`)

  return db.$transaction(async (tx) => {
    await lockCoreMemberRosterScope(tx)
    const fresh = await readCoreMemberRosterSnapshot(tx)
    const snapshotSha256 = hashCoreMemberRosterSnapshot(fresh)
    if (snapshotSha256 !== options.expectedSnapshotSha256) throw new CoreMemberRosterExecutionError('SNAPSHOT_CONFLICT', 'Core member roster snapshot changed before apply')
    const plan = buildCoreMemberRosterPlan(fresh)
    if (!plan.ok) throw new CoreMemberRosterExecutionError('PREFLIGHT_FAILED', plan.errors.map(({ code }) => code).join(','))
    if (plan.alreadyApplied) return { ok: true, alreadyApplied: true, batchKey: CORE_MEMBER_ROSTER_BATCH_KEY, snapshotSha256, changedCount: 0 }

    const before = fresh.targets.map(journalTarget)
    for (const expected of CORE_MEMBER_ROSTER_TARGETS) {
      const target = fresh.targets.find(({ studentId }) => studentId === expected.studentId)
      if (!target) throw new CoreMemberRosterExecutionError('PREFLIGHT_FAILED', `Target ${expected.studentId} is missing`)
      if (target.membership.duty !== 'CORE') {
        await tx.centerMembership.update({ where: { id: target.membership.id }, data: { duty: 'CORE', version: { increment: 1 } } })
      }
      if (!target.coreMemberRelation) {
        await tx.coreMemberRelation.create({ data: { personId: target.personId } })
      } else if (target.coreMemberRelation.retiredAt !== null) {
        await tx.coreMemberRelation.update({ where: { id: target.coreMemberRelation.id }, data: { retiredAt: null, version: { increment: 1 } } })
      }
      if (!target.publicMemberProjection.enabled) {
        await tx.person.update({ where: { id: target.personId }, data: { publicProfileEnabled: true, version: { increment: 1 } } })
      }
      await tx.auditEvent.create({ data: {
        actorAccountId: null,
        actorType: 'SYSTEM',
        action: 'governance.core-member-roster.person-synced',
        targetType: 'core_member',
        targetId: target.personId,
        before: journalObject([journalTarget(target)]),
        after: { studentId: target.studentId, personId: target.personId, membershipDuty: 'CORE', publicProfileEnabled: true } as Prisma.InputJsonObject,
        reason: 'Promote the confirmed formal member to core member without changing account permissions or positions',
        requestId: `${CORE_MEMBER_ROSTER_BATCH_KEY}:${target.studentId}`,
      } })
    }

    const after = await readCoreMemberRosterSnapshot(tx)
    const verification = buildCoreMemberRosterPlan(after)
    if (!verification.ok || !verification.alreadyApplied) throw new CoreMemberRosterExecutionError('INVARIANT_FAILED', verification.ok ? 'Core roster did not reach a no-op state' : verification.errors.map(({ code }) => code).join(','))
    await tx.auditEvent.create({ data: {
      actorAccountId: null,
      actorType: 'SYSTEM',
      action: 'governance.core-member-roster.sync-applied',
      targetType: 'core_member_roster',
      targetId: CORE_MEMBER_ROSTER_BATCH_KEY,
      before: journalObject(before),
      after: journalObject(after.targets.map(journalTarget)),
      reason: 'Apply the confirmed fixed core member roster',
      requestId: CORE_MEMBER_ROSTER_BATCH_KEY,
    } })
    return { ok: true, alreadyApplied: false, batchKey: CORE_MEMBER_ROSTER_BATCH_KEY, snapshotSha256, changedCount: CORE_MEMBER_ROSTER_TARGETS.length }
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
}

export type CoreMemberRosterVerifyResult = {
  ok: boolean
  batchKey: string
  snapshotSha256: string
  total: number
  errors: string[]
}

export async function verifyCoreMemberRoster(db: PrismaClient): Promise<CoreMemberRosterVerifyResult> {
  const snapshot = await readCoreMemberRosterSnapshot(db)
  const plan = buildCoreMemberRosterPlan(snapshot)
  const errors = plan.ok
    ? (plan.alreadyApplied ? [] : ['ROSTER_NOT_APPLIED'])
    : plan.errors.map(({ code }) => code)
  return { ok: errors.length === 0, batchKey: CORE_MEMBER_ROSTER_BATCH_KEY, snapshotSha256: hashCoreMemberRosterSnapshot(snapshot), total: snapshot.targets.length, errors }
}

export type CoreMemberRosterRollbackResult = {
  ok: true
  alreadyRolledBack: boolean
  batchKey: string
}

export async function rollbackCoreMemberRoster(db: PrismaClient, options: { expectedDatabase: string }): Promise<CoreMemberRosterRollbackResult> {
  const database = await currentCoreMemberRosterDatabase(db)
  if (database !== options.expectedDatabase) throw new CoreMemberRosterExecutionError('DATABASE_NOT_ALLOWED', `Expected ${options.expectedDatabase}, got ${database}`)
  return db.$transaction(async (tx) => {
    await lockCoreMemberRosterScope(tx)
    const rolledBack = await tx.auditEvent.findFirst({ where: { action: 'governance.core-member-roster.sync-rolled-back', targetType: 'core_member_roster', targetId: CORE_MEMBER_ROSTER_BATCH_KEY } })
    if (rolledBack) return { ok: true, alreadyRolledBack: true, batchKey: CORE_MEMBER_ROSTER_BATCH_KEY }
    const applied = await tx.auditEvent.findFirst({ where: { action: 'governance.core-member-roster.sync-applied', targetType: 'core_member_roster', targetId: CORE_MEMBER_ROSTER_BATCH_KEY }, orderBy: { createdAt: 'desc' } })
    if (!applied) return { ok: true, alreadyRolledBack: true, batchKey: CORE_MEMBER_ROSTER_BATCH_KEY }
    const before = readBatchJournal(applied.before)
    const after = readBatchJournal(applied.after)
    const current = await readCoreMemberRosterSnapshot(tx)
    assertJournalMatchesSnapshot(current, after, 'A core member target changed after the roster sync')

    for (const target of before) {
      await tx.centerMembership.update({ where: { id: target.membershipId }, data: { duty: target.membershipDuty as 'REGULAR' | 'CORE', version: { increment: 1 } } })
      const currentRelation = await tx.coreMemberRelation.findUnique({ where: { personId: target.personId }, select: { id: true } })
      if (!target.coreRelationId) {
        if (!currentRelation) throw new CoreMemberRosterExecutionError('ROLLBACK_STATE_INVALID', `Core relation for ${target.studentId} is missing`)
        await tx.coreMemberRelation.delete({ where: { id: currentRelation.id } })
      } else {
        if (!currentRelation || currentRelation.id !== target.coreRelationId) throw new CoreMemberRosterExecutionError('ROLLBACK_STATE_INVALID', `Core relation for ${target.studentId} changed identity`)
        await tx.coreMemberRelation.update({ where: { id: target.coreRelationId }, data: { retiredAt: target.coreRelationRetiredAt ? new Date(target.coreRelationRetiredAt) : null, version: { increment: 1 } } })
      }
      await tx.person.update({ where: { id: target.personId }, data: { publicProfileEnabled: target.publicProfileEnabled, version: { increment: 1 } } })
    }

    await tx.auditEvent.create({ data: {
      actorAccountId: null,
      actorType: 'SYSTEM',
      action: 'governance.core-member-roster.sync-rolled-back',
      targetType: 'core_member_roster',
      targetId: CORE_MEMBER_ROSTER_BATCH_KEY,
      before: journalObject(after),
      after: journalObject(before),
      reason: 'Rollback only the state changed by the core member roster sync',
      requestId: `${CORE_MEMBER_ROSTER_BATCH_KEY}:rollback`,
    } })
    return { ok: true, alreadyRolledBack: false, batchKey: CORE_MEMBER_ROSTER_BATCH_KEY }
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
}

export type MigrationPositionType = 'ALLIANCE_OWNER' | 'CENTER_MINISTER'

export interface MigrationPosition {
  type: MigrationPositionType
  centerSlug: string | null
}

export interface MigrationCandidate {
  studentId: string
  name: string
  centerSlug: string
  formal: boolean
  accountEnabled: boolean
  membershipActive: boolean
  duty: 'REGULAR' | 'CORE'
  activePositions: MigrationPosition[]
}

export interface OrganizationPositionsMigrationTarget {
  studentId: string
  name: string
  centerSlug: string
  position: MigrationPositionType | null
  requiresCore: true
}

export interface MigrationPlanError {
  code: 'TARGET_MISSING' | 'TARGET_DUPLICATE' | 'TARGET_NAME_MISMATCH' | 'TARGET_CENTER_MISMATCH' | 'TARGET_NOT_FORMAL' | 'TARGET_MEMBERSHIP_INACTIVE' | 'TARGET_ACCOUNT_DISABLED' | 'OWNER_LIMIT_EXCEEDED' | 'MINISTER_LOWER_BOUND_VIOLATED'
  studentId?: string
  centerSlug?: string
}

export interface MigrationPlanAction {
  studentId: string
  kind: 'SET_CORE' | 'APPOINT_ALLIANCE_OWNER' | 'APPOINT_CENTER_MINISTER'
  centerSlug?: string
}

export type OrganizationPositionsMigrationPlan =
  | { ok: true, actions: MigrationPlanAction[], summary: { owners: number, ministers: number, coreMemberships: number, excludedStudentIds: string[] } }
  | { ok: false, actions: [], errors: MigrationPlanError[] }

const target = (studentId: string, name: string, centerSlug: string, position: MigrationPositionType | null): OrganizationPositionsMigrationTarget => ({
  studentId, name, centerSlug, position, requiresCore: true,
})

export const ORGANIZATION_POSITIONS_MIGRATION_TARGETS = [
  target('202402210204', '徐一鸣', 'baize-development', 'ALLIANCE_OWNER'),
  target('202402210153', '郭展良', 'baize-development', 'ALLIANCE_OWNER'),
  target('202502210167', '李靖镖', 'baize-development', 'CENTER_MINISTER'),
  target('202502210094', '李泽宇', 'new-media', 'CENTER_MINISTER'),
  target('202502210101', '陈奕伟', 'new-media', 'CENTER_MINISTER'),
  target('202502210064', '肖子妤', 'new-media', 'CENTER_MINISTER'),
  target('202402021117', '赵志文', 'tuowei-planning', 'CENTER_MINISTER'),
  target('202502210105', '梁欣然', 'tuowei-planning', 'CENTER_MINISTER'),
  target('202502210145', '陈旭涛', 'talent-development', 'CENTER_MINISTER'),
] as const satisfies readonly OrganizationPositionsMigrationTarget[]

/**
 * Builds an auditable, database-free preflight plan. It intentionally cannot
 * execute writes: real data migration, account login checks and test-owner
 * retirement require a separately approved hsd_test-only runtime procedure.
 */
export const buildOrganizationPositionsMigrationPlan = (
  candidates: readonly MigrationCandidate[],
  enabledCenterSlugs: readonly string[] = [...new Set(ORGANIZATION_POSITIONS_MIGRATION_TARGETS.map((target) => target.centerSlug))],
): OrganizationPositionsMigrationPlan => {
  const errors: MigrationPlanError[] = []
  const candidatesByStudentId = new Map<string, MigrationCandidate[]>()
  for (const candidate of candidates) {
    const matches = candidatesByStudentId.get(candidate.studentId) ?? []
    matches.push(candidate)
    candidatesByStudentId.set(candidate.studentId, matches)
  }

  for (const expected of ORGANIZATION_POSITIONS_MIGRATION_TARGETS) {
    const matches = candidatesByStudentId.get(expected.studentId) ?? []
    if (matches.length === 0) {
      errors.push({ code: 'TARGET_MISSING', studentId: expected.studentId })
      continue
    }
    if (matches.length > 1) {
      errors.push({ code: 'TARGET_DUPLICATE', studentId: expected.studentId })
      continue
    }
    const found = matches[0]
    if (found.name !== expected.name) errors.push({ code: 'TARGET_NAME_MISMATCH', studentId: expected.studentId })
    if (found.centerSlug !== expected.centerSlug) errors.push({ code: 'TARGET_CENTER_MISMATCH', studentId: expected.studentId, centerSlug: expected.centerSlug })
    if (!found.formal) errors.push({ code: 'TARGET_NOT_FORMAL', studentId: expected.studentId })
    if (!found.membershipActive) errors.push({ code: 'TARGET_MEMBERSHIP_INACTIVE', studentId: expected.studentId })
    if (!found.accountEnabled) errors.push({ code: 'TARGET_ACCOUNT_DISABLED', studentId: expected.studentId })
  }

  const activeOwners = candidates.filter((candidate) => candidate.accountEnabled && candidate.activePositions.some((position) => position.type === 'ALLIANCE_OWNER')).length
  if (activeOwners > 2) errors.push({ code: 'OWNER_LIMIT_EXCEEDED' })

  const ministerTargetsByCenter = new Map<string, number>()
  for (const expected of ORGANIZATION_POSITIONS_MIGRATION_TARGETS) {
    if (expected.position !== 'CENTER_MINISTER') continue
    ministerTargetsByCenter.set(expected.centerSlug, (ministerTargetsByCenter.get(expected.centerSlug) ?? 0) + 1)
  }
  for (const centerSlug of [...new Set(enabledCenterSlugs)].sort()) {
    if ((ministerTargetsByCenter.get(centerSlug) ?? 0) < 1) {
      errors.push({ code: 'MINISTER_LOWER_BOUND_VIOLATED', centerSlug })
    }
  }
  if (errors.length > 0) return { ok: false, errors, actions: [] }

  const actions = ORGANIZATION_POSITIONS_MIGRATION_TARGETS.flatMap((expected): MigrationPlanAction[] => {
    const existing = candidatesByStudentId.get(expected.studentId)![0]
    const core = existing.duty === 'CORE' ? [] : [{ studentId: expected.studentId, kind: 'SET_CORE' as const }]
    if (expected.position === 'ALLIANCE_OWNER' && !existing.activePositions.some((position) => position.type === 'ALLIANCE_OWNER')) {
      return [...core, { studentId: expected.studentId, kind: 'APPOINT_ALLIANCE_OWNER' }]
    }
    if (expected.position === 'CENTER_MINISTER' && !existing.activePositions.some((position) => position.type === 'CENTER_MINISTER' && position.centerSlug === expected.centerSlug)) {
      return [...core, { studentId: expected.studentId, kind: 'APPOINT_CENTER_MINISTER', centerSlug: expected.centerSlug }]
    }
    return core
  })
  return {
    ok: true,
    actions,
    summary: { owners: 2, ministers: 7, coreMemberships: ORGANIZATION_POSITIONS_MIGRATION_TARGETS.length, excludedStudentIds: [] },
  }
}

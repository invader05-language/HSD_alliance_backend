import { describe, expect, it } from 'vitest'
import {
  buildOrganizationPositionsMigrationPlan,
  ORGANIZATION_POSITIONS_MIGRATION_TARGETS,
  type MigrationCandidate,
} from '../src/prisma/organization-positions-migration'

const candidate = (overrides: Partial<MigrationCandidate> = {}): MigrationCandidate => ({
  studentId: '202402210204',
  name: '徐一鸣',
  centerSlug: 'baize-development',
  formal: true,
  accountEnabled: true,
  membershipActive: true,
  duty: 'CORE',
  activePositions: [],
  ...overrides,
})

const completeRoster = (): MigrationCandidate[] => ORGANIZATION_POSITIONS_MIGRATION_TARGETS.map((target, index) => candidate({
  studentId: target.studentId,
  name: target.name,
  centerSlug: target.centerSlug,
  duty: target.requiresCore ? 'CORE' : 'REGULAR',
  activePositions: index === 0 ? [{ type: 'ALLIANCE_OWNER', centerSlug: null }] : [],
}))

describe('organization positions migration planner', () => {
  it('builds one deterministic, idempotent plan for the confirmed roster and excludes 多睿新', () => {
    const first = buildOrganizationPositionsMigrationPlan(completeRoster())
    const second = buildOrganizationPositionsMigrationPlan([...completeRoster()].reverse())

    expect(first.ok).toBe(true)
    expect(first).toMatchObject({
      ok: true,
      summary: { owners: 2, ministers: 7, coreMemberships: ORGANIZATION_POSITIONS_MIGRATION_TARGETS.length, excludedStudentIds: [] },
    })
    expect(first).toEqual(second)
    expect(JSON.stringify(first)).not.toContain('多睿新')
  })

  it.each([
    ['missing', [] as MigrationCandidate[], 'TARGET_MISSING'],
    ['duplicate', [candidate(), candidate({ name: '同学甲' })], 'TARGET_DUPLICATE'],
    ['center mismatch', [candidate({ centerSlug: 'new-media' })], 'TARGET_CENTER_MISMATCH'],
  ])('aborts without actions on a %s target', (_caseName, input, code) => {
    const result = buildOrganizationPositionsMigrationPlan(input)
    expect(result).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.objectContaining({ code })]), actions: [] })
  })

  it('aborts before writing when a target is inactive or not a formal active member', () => {
    const disabled = completeRoster()
    disabled[0] = candidate({
      studentId: ORGANIZATION_POSITIONS_MIGRATION_TARGETS[0].studentId,
      name: ORGANIZATION_POSITIONS_MIGRATION_TARGETS[0].name,
      centerSlug: ORGANIZATION_POSITIONS_MIGRATION_TARGETS[0].centerSlug,
      accountEnabled: false,
    })
    const result = buildOrganizationPositionsMigrationPlan(disabled)
    expect(result).toMatchObject({ ok: false, errors: [expect.objectContaining({ code: 'TARGET_ACCOUNT_DISABLED' })], actions: [] })
  })

  it('rejects a target state that would leave an enabled center without a minister', () => {
    const result = buildOrganizationPositionsMigrationPlan(completeRoster(), [
      'baize-development', 'new-media', 'tuowei-planning', 'talent-development', 'new-enabled-center',
    ])
    expect(result).toMatchObject({ ok: false, errors: [expect.objectContaining({ code: 'MINISTER_LOWER_BOUND_VIOLATED' })], actions: [] })
  })

  it('rejects a third active owner rather than planning a non-compliant write', () => {
    const roster = completeRoster()
    roster.push(candidate({
      studentId: 'unrelated-existing-owner',
      name: 'Existing owner outside the migration roster',
      centerSlug: 'baize-development',
      activePositions: [{ type: 'ALLIANCE_OWNER', centerSlug: null }],
    }))
    roster.push(candidate({
      studentId: 'another-existing-owner',
      name: 'Another existing owner outside the migration roster',
      centerSlug: 'baize-development',
      activePositions: [{ type: 'ALLIANCE_OWNER', centerSlug: null }],
    }))
    const result = buildOrganizationPositionsMigrationPlan(roster)
    expect(result).toMatchObject({ ok: false, errors: [expect.objectContaining({ code: 'OWNER_LIMIT_EXCEEDED' })], actions: [] })
  })
})

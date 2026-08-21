import { describe, expect, it } from 'vitest'
import {
  CORE_MEMBER_ROSTER_TARGETS,
  type CoreMemberRosterSnapshot,
  buildCoreMemberRosterPlan,
  hashCoreMemberRosterSnapshot,
} from '../src/prisma/core-member-roster-sync'

const countByCenter = (targets: readonly { centerSlug: string }[]) => Object.fromEntries(
  [...new Set(targets.map(({ centerSlug }) => centerSlug))]
    .sort()
    .map((centerSlug) => [centerSlug, targets.filter((target) => target.centerSlug === centerSlug).length]),
)

const baseSnapshot = (): CoreMemberRosterSnapshot => ({
  targets: CORE_MEMBER_ROSTER_TARGETS.map((target, index) => ({
    ...target,
    personId: `person-${index + 1}`,
    account: { id: `account-${index + 1}`, status: 'ENABLED', adminLevel: 'MEMBER' },
    center: { slug: target.centerSlug, active: true },
    membership: { id: `membership-${index + 1}`, centerSlug: target.centerSlug, formal: true, active: true, duty: 'REGULAR' },
    coreMemberRelation: null,
    publicMemberProjection: { exists: true, enabled: false },
    activePositions: [],
  })),
})

describe('core member roster planner', () => {
  it('locks exactly the confirmed eighteen students and center distribution', () => {
    expect(CORE_MEMBER_ROSTER_TARGETS).toHaveLength(18)
    expect(new Set(CORE_MEMBER_ROSTER_TARGETS.map((target) => target.studentId)).size).toBe(18)
    expect(countByCenter(CORE_MEMBER_ROSTER_TARGETS)).toEqual({
      'baize-development': 10,
      'new-media': 7,
      'tuowei-planning': 1,
    })
    expect(CORE_MEMBER_ROSTER_TARGETS.map(({ studentId }) => studentId)).not.toContain('202402210285')
    expect(CORE_MEMBER_ROSTER_TARGETS.map(({ studentId }) => studentId)).not.toContain('202402210258')
    expect(CORE_MEMBER_ROSTER_TARGETS.map(({ studentId }) => studentId)).not.toContain('202402210256')
  })

  it('rejects every invalid precondition without producing actions', () => {
    const cases: Array<[string, (snapshot: CoreMemberRosterSnapshot) => void, string]> = [
      ['missing target', (snapshot) => { snapshot.targets.pop() }, 'TARGET_MISSING'],
      ['student and name mismatch', (snapshot) => { snapshot.targets[0].name = '错误姓名' }, 'TARGET_IDENTITY_MISMATCH'],
      ['center mismatch', (snapshot) => { snapshot.targets[0].membership.centerSlug = 'new-media' }, 'TARGET_CENTER_MISMATCH'],
      ['not formal', (snapshot) => { snapshot.targets[0].membership.formal = false }, 'TARGET_NOT_FORMAL'],
      ['disabled account', (snapshot) => { snapshot.targets[0].account.status = 'DISABLED' }, 'TARGET_ACCOUNT_NOT_ENABLED'],
      ['ended membership', (snapshot) => { snapshot.targets[0].membership.active = false }, 'TARGET_MEMBERSHIP_INVALID'],
      ['inactive center', (snapshot) => { snapshot.targets[0].center.active = false }, 'TARGET_CENTER_NOT_ACTIVE'],
      ['duplicate target', (snapshot) => { snapshot.targets.push({ ...snapshot.targets[0], personId: 'duplicate-person' }) }, 'TARGET_DUPLICATE'],
      ['conflicting active position', (snapshot) => { snapshot.targets[0].activePositions.push({ id: 'position-1', type: 'CENTER_MINISTER', centerSlug: 'baize-development' }) }, 'TARGET_ACTIVE_POSITION_CONFLICT'],
      ['missing public projection', (snapshot) => { snapshot.targets[0].publicMemberProjection = { exists: false, enabled: false } }, 'PUBLIC_PROJECTION_MISSING'],
    ]

    for (const [label, mutate, code] of cases) {
      const snapshot = baseSnapshot()
      mutate(snapshot)
      const plan = buildCoreMemberRosterPlan(snapshot)
      expect(plan.ok, label).toBe(false)
      expect(plan.actions, label).toEqual([])
      if (!plan.ok) expect(plan.errors.map((error) => error.code, label)).toContain(code)
    }
  })

  it('creates a stable action sequence sorted by center then student id', () => {
    const plan = buildCoreMemberRosterPlan(baseSnapshot())
    expect(plan.ok).toBe(true)
    if (!plan.ok) throw new Error('expected valid plan')
    expect(plan.alreadyApplied).toBe(false)
    expect(plan.actions).toHaveLength(55)
    expect(plan.actions.slice(0, 3)).toEqual([
      { type: 'SET_MEMBERSHIP_CORE', personId: 'person-7', membershipId: 'membership-7' },
      { type: 'CREATE_CORE_RELATION', personId: 'person-7' },
      { type: 'ENABLE_PUBLIC_PROFILE', personId: 'person-7' },
    ])
    expect(plan.actions.at(-1)).toEqual({ type: 'ASSERT_CORE_ROSTER_INVARIANTS' })
  })

  it('reactivates retired relations and avoids actions that are already satisfied', () => {
    const snapshot = baseSnapshot()
    snapshot.targets = snapshot.targets.map((target, index) => ({
      ...target,
      membership: { ...target.membership, duty: 'CORE' },
      coreMemberRelation: { id: `core-${index + 1}`, retiredAt: null },
      publicMemberProjection: { exists: true, enabled: true },
    }))
    snapshot.targets[0].coreMemberRelation = { id: 'retired-core', retiredAt: '2026-08-16T00:00:00.000Z' }

    const partial = buildCoreMemberRosterPlan(snapshot)
    expect(partial).toMatchObject({ ok: true, alreadyApplied: false })
    if (!partial.ok) throw new Error('expected valid plan')
    expect(partial.actions).toEqual([
      { type: 'REACTIVATE_CORE_RELATION', personId: 'person-1', relationId: 'retired-core' },
      { type: 'ASSERT_CORE_ROSTER_INVARIANTS' },
    ])

    snapshot.targets[0].coreMemberRelation = { id: 'retired-core', retiredAt: null }
    expect(buildCoreMemberRosterPlan(snapshot)).toMatchObject({ ok: true, alreadyApplied: true, actions: [] })
  })

  it('is deterministic and hashes normalized snapshots', () => {
    const first = baseSnapshot()
    const second = { ...first, targets: [...first.targets].reverse() }
    expect(hashCoreMemberRosterSnapshot(first)).toBe(hashCoreMemberRosterSnapshot(second))
    expect(buildCoreMemberRosterPlan(first)).toEqual(buildCoreMemberRosterPlan(second))
  })
})

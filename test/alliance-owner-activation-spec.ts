import { describe, expect, it } from 'vitest'
import {
  ALLIANCE_OWNER_TARGETS,
  CENTER_MINISTER_TARGETS,
  type ActivationSnapshot,
  buildAllianceOwnerActivationPlan,
  hashActivationSnapshot,
} from '../src/prisma/alliance-owner-activation'

const targetIds = [...ALLIANCE_OWNER_TARGETS, ...CENTER_MINISTER_TARGETS].map(({ studentId }) => studentId)

const baseSnapshot = (): ActivationSnapshot => ({
  database: 'hsd_test',
  activeCenters: [
    { slug: 'baize-development', active: true },
    { slug: 'new-media', active: true },
    { slug: 'tuowei-planning', active: true },
    { slug: 'talent-development', active: true },
  ],
  targets: [...ALLIANCE_OWNER_TARGETS, ...CENTER_MINISTER_TARGETS].map((target, index) => ({
    ...target,
    personId: `person-${index + 1}`,
    membership: { active: true, formal: true, centerSlug: target.centerSlug, duty: 'REGULAR' as const, version: 1 },
    account: {
      id: `account-${index + 1}`,
      status: 'ENABLED' as const,
      adminLevel: 'MEMBER' as const,
      adminCenterSlug: null,
      mustChangePassword: target.studentId === '202402210204' || target.studentId === '202402210153',
      version: 1,
      publicProfileEnabled: false,
    },
    coreMemberRelation: null,
    activePositions: [],
  })),
  enabledOwners: [{ id: 'test-account', username: 'test-owner', personId: 'test-person' }],
  enabledAdmins: [],
  activeAllianceOwnerPositions: [],
  activeCenterMinisterPositions: [],
  testOwner: {
    accountId: 'test-account',
    personId: 'test-person',
    username: 'test-owner',
    status: 'ENABLED',
    adminLevel: 'OWNER',
    mustChangePassword: false,
    activeSessionCount: 2,
    uploadCount: 34,
    projectCount: 6,
    appointedPositionCount: 0,
    referenceBaseline: { activeSessionCount: 2, uploadCount: 34, projectCount: 6, appointedPositionCount: 0 },
  },
})

describe('alliance owner activation planner', () => {
  it('builds the fixed nine-person action order and supports multiple ministers per center', () => {
    const snapshot = baseSnapshot()

    const plan = buildAllianceOwnerActivationPlan(snapshot)

    expect(plan).toMatchObject({
      ok: true,
      alreadyApplied: false,
      summary: { owners: 2, ministers: 7, coreMemberships: 9 },
      warnings: [
        { code: 'OWNER_PASSWORD_CHANGE_PENDING', studentId: '202402210204' },
        { code: 'OWNER_PASSWORD_CHANGE_PENDING', studentId: '202402210153' },
      ],
    })
    if (!plan.ok) throw new Error('expected a valid activation plan')
    expect(plan.actions.map(({ kind }) => kind)).toEqual([
      'DISABLE_TEST_OWNER',
      'REVOKE_SESSIONS',
      'SET_CORE',
      'SET_CORE',
      'SET_CORE',
      'SET_CORE',
      'SET_CORE',
      'SET_CORE',
      'SET_CORE',
      'SET_CORE',
      'SET_CORE',
      'CREATE_ALLIANCE_OWNER_POSITION',
      'CREATE_ALLIANCE_OWNER_POSITION',
      'SYNC_OWNER_PERMISSION',
      'SYNC_OWNER_PERMISSION',
      'CREATE_CENTER_MINISTER_POSITION',
      'CREATE_CENTER_MINISTER_POSITION',
      'CREATE_CENTER_MINISTER_POSITION',
      'CREATE_CENTER_MINISTER_POSITION',
      'CREATE_CENTER_MINISTER_POSITION',
      'CREATE_CENTER_MINISTER_POSITION',
      'CREATE_CENTER_MINISTER_POSITION',
      'SYNC_CENTER_ADMIN_PERMISSION',
      'SYNC_CENTER_ADMIN_PERMISSION',
      'SYNC_CENTER_ADMIN_PERMISSION',
      'SYNC_CENTER_ADMIN_PERMISSION',
      'SYNC_CENTER_ADMIN_PERMISSION',
      'SYNC_CENTER_ADMIN_PERMISSION',
      'SYNC_CENTER_ADMIN_PERMISSION',
      'ENABLE_PUBLIC_LEADERSHIP_PROFILE',
      'ENABLE_PUBLIC_LEADERSHIP_PROFILE',
      'ENABLE_PUBLIC_LEADERSHIP_PROFILE',
      'ENABLE_PUBLIC_LEADERSHIP_PROFILE',
      'ENABLE_PUBLIC_LEADERSHIP_PROFILE',
      'ENABLE_PUBLIC_LEADERSHIP_PROFILE',
      'ENABLE_PUBLIC_LEADERSHIP_PROFILE',
      'ENABLE_PUBLIC_LEADERSHIP_PROFILE',
      'ENABLE_PUBLIC_LEADERSHIP_PROFILE',
      'ASSERT_LEADERSHIP_INVARIANTS',
    ])
    expect(plan.actions.filter(({ kind }) => kind === 'CREATE_CENTER_MINISTER_POSITION'))
      .toHaveLength(7)
    expect(plan.actions.filter(({ kind, centerSlug }) => kind === 'CREATE_CENTER_MINISTER_POSITION' && centerSlug === 'new-media'))
      .toHaveLength(3)
  })

  it('rejects every preflight identity, permission, ownership, and reference violation without actions', () => {
    const cases: Array<[string, (snapshot: ActivationSnapshot) => void, string]> = [
      ['missing target', (snapshot) => { snapshot.targets = snapshot.targets.slice(1) }, 'TARGET_MISSING'],
      ['duplicate person identity', (snapshot) => { snapshot.targets[1].personId = snapshot.targets[0].personId }, 'TARGET_PERSON_DUPLICATE'],
      ['duplicate account identity', (snapshot) => { snapshot.targets[1].account.id = snapshot.targets[0].account.id }, 'TARGET_ACCOUNT_DUPLICATE'],
      ['identity mismatch', (snapshot) => { snapshot.targets[0] = { ...snapshot.targets[0], name: '另一个人' } }, 'TARGET_IDENTITY_MISMATCH'],
      ['non-formal target', (snapshot) => { snapshot.targets[0].membership.formal = false }, 'TARGET_NOT_FORMAL'],
      ['disabled target account', (snapshot) => { snapshot.targets[0].account.status = 'DISABLED' }, 'TARGET_ACCOUNT_NOT_ENABLED'],
      ['invalid target membership', (snapshot) => { snapshot.targets[0].membership.centerSlug = 'new-media' }, 'TARGET_MEMBERSHIP_INVALID'],
      ['unexpected owner', (snapshot) => { snapshot.enabledOwners.push({ id: 'other', username: 'other-owner', personId: 'other-person' }) }, 'UNEXPECTED_ENABLED_OWNER'],
      ['unexpected alliance owner position', (snapshot) => { snapshot.activeAllianceOwnerPositions.push({ id: 'position', personId: 'other-person', studentId: '999', type: 'ALLIANCE_OWNER', centerSlug: null }) }, 'UNEXPECTED_ALLIANCE_OWNER_POSITION'],
      ['unexpected admin', (snapshot) => { snapshot.enabledAdmins.push({ id: 'other', username: 'other-admin', personId: 'other-person', adminCenterSlug: 'new-media' }) }, 'UNEXPECTED_ENABLED_ADMIN'],
      ['unexpected minister position', (snapshot) => { snapshot.activeCenterMinisterPositions.push({ id: 'position', personId: 'other-person', studentId: '999', type: 'CENTER_MINISTER', centerSlug: 'new-media' }) }, 'UNEXPECTED_CENTER_MINISTER_POSITION'],
      ['duplicate active target position', (snapshot) => {
        snapshot.targets[0].activePositions.push({ id: 'duplicate', personId: snapshot.targets[0].personId, studentId: snapshot.targets[0].studentId, type: 'ALLIANCE_OWNER', centerSlug: null })
        snapshot.activeAllianceOwnerPositions.push({ id: 'duplicate', personId: snapshot.targets[0].personId, studentId: snapshot.targets[0].studentId, type: 'ALLIANCE_OWNER', centerSlug: null })
        snapshot.activeAllianceOwnerPositions.push({ id: 'duplicate-2', personId: snapshot.targets[0].personId, studentId: snapshot.targets[0].studentId, type: 'ALLIANCE_OWNER', centerSlug: null })
      }, 'TARGET_POSITION_DUPLICATE'],
      ['changed test owner references', (snapshot) => { snapshot.testOwner!.uploadCount = 35 }, 'TEST_OWNER_REFERENCE_SET_CHANGED'],
      ['missing test owner', (snapshot) => { snapshot.testOwner = null }, 'TEST_OWNER_MISSING'],
    ]

    for (const [label, mutate, code] of cases) {
      const snapshot = baseSnapshot()
      mutate(snapshot)
      const plan = buildAllianceOwnerActivationPlan(snapshot)
      expect(plan.ok, label).toBe(false)
      expect(plan.actions, label).toEqual([])
      if (plan.ok) continue
      expect(plan.errors.map((error) => error.code), label).toContain(code)
    }
  })

  it('is deterministic regardless of input ordering and hashes only the normalized snapshot', () => {
    const first = baseSnapshot()
    const second: ActivationSnapshot = {
      ...first,
      targets: [...first.targets].reverse(),
      activeCenters: [...first.activeCenters].reverse(),
      enabledOwners: [...first.enabledOwners].reverse(),
    }

    expect(hashActivationSnapshot(first)).toBe(hashActivationSnapshot(second))
    expect(buildAllianceOwnerActivationPlan(first)).toEqual(buildAllianceOwnerActivationPlan(second))
  })

  it('returns an idempotent no-op after all nine identities and projections are already applied', () => {
    const snapshot = baseSnapshot()
    snapshot.targets = snapshot.targets.map((target) => ({
      ...target,
      membership: { ...target.membership, duty: 'CORE' },
      account: {
        ...target.account,
        mustChangePassword: false,
        adminLevel: target.position === 'ALLIANCE_OWNER' ? 'OWNER' : 'ADMIN',
        adminCenterSlug: target.position === 'ALLIANCE_OWNER' ? null : target.centerSlug,
        publicProfileEnabled: true,
      },
      coreMemberRelation: { id: `core-${target.studentId}`, version: 1, retiredAt: null },
      activePositions: [{ id: `position-${target.studentId}`, personId: target.personId, studentId: target.studentId, type: target.position!, centerSlug: target.position === 'ALLIANCE_OWNER' ? null : target.centerSlug }],
    }))
    snapshot.enabledOwners = snapshot.targets.filter(({ position }) => position === 'ALLIANCE_OWNER').map(({ account, personId }) => ({ id: account.id, username: personId, personId }))
    snapshot.enabledAdmins = snapshot.targets.filter(({ position }) => position === 'CENTER_MINISTER').map(({ account, personId, centerSlug }) => ({ id: account.id, username: personId, personId, adminCenterSlug: centerSlug }))
    snapshot.activeAllianceOwnerPositions = snapshot.targets.filter(({ position }) => position === 'ALLIANCE_OWNER').map(({ activePositions, personId, studentId }) => ({ ...activePositions[0], personId, studentId }))
    snapshot.activeCenterMinisterPositions = snapshot.targets.filter(({ position }) => position === 'CENTER_MINISTER').map(({ activePositions, personId, studentId }) => ({ ...activePositions[0], personId, studentId }))
    snapshot.testOwner = { ...snapshot.testOwner!, status: 'DISABLED', activeSessionCount: 0, uploadCount: 34, projectCount: 6, appointedPositionCount: 0 }

    const plan = buildAllianceOwnerActivationPlan(snapshot)

    expect(plan).toMatchObject({ ok: true, alreadyApplied: true, actions: [] })
  })

  it('exports exactly the confirmed nine student ids', () => {
    expect(targetIds).toEqual([
      '202402210204', '202402210153', '202502210167', '202502210094', '202502210101',
      '202502210064', '202402021117', '202502210105', '202502210145',
    ])
  })
})

import { describe, expect, it } from 'vitest'
import {
  QA_WHITE_ZE_MINISTER_TARGET,
  assertQaWhiteZeMinisterDatabase,
  buildQaWhiteZeMinisterPlan,
  databaseNameFromUrl,
  type QaWhiteZeMinisterSnapshot,
} from '../scripts/qa-white-ze-minister-account'

const baseSnapshot = (): QaWhiteZeMinisterSnapshot => ({
  database: 'hsd_test',
  center: { id: 'center-baize', slug: 'baize-development', active: true },
  qaOwner: { id: 'owner', username: 'qa-owner', status: 'ENABLED', adminLevel: 'OWNER' },
  person: null,
  account: null,
  membership: null,
  positions: [],
})

describe('QA white-ze minister account planner', () => {
  it('exposes the approved identity and produces a complete creation plan', () => {
    const plan = buildQaWhiteZeMinisterPlan(baseSnapshot())

    expect(QA_WHITE_ZE_MINISTER_TARGET).toMatchObject({
      username: '202699990010',
      studentId: '999900000010',
      name: 'QA 白泽开发中心部长',
      centerSlug: 'baize-development',
      positionType: 'CENTER_MINISTER',
      membershipDuty: 'CORE',
      personStatus: 'FORMAL_MEMBER',
      adminLevel: 'ADMIN',
    })
    expect(plan).toMatchObject({
      status: 'READY',
      actions: [
        'CREATE_PERSON',
        'CREATE_CENTER_MEMBERSHIP',
        'CREATE_ACCOUNT',
        'CREATE_CENTER_MINISTER_POSITION',
        'CREATE_AUDIT_EVENT',
      ],
    })
  })

  it('returns NO_CHANGE for the exact already-applied graph', () => {
    const snapshot = baseSnapshot()
    snapshot.person = {
      id: 'person-qa-white-ze',
      studentId: '999900000010',
      name: 'QA 白泽开发中心部长',
      grade: '2026',
      className: 'QA 测试班',
      status: 'FORMAL_MEMBER',
      publicProfileEnabled: false,
    }
    snapshot.account = {
      id: 'account-qa-white-ze',
      username: '202699990010',
      personId: 'person-qa-white-ze',
      status: 'ENABLED',
      adminLevel: 'ADMIN',
      adminCenterId: 'center-baize',
      mustChangePassword: false,
    }
    snapshot.membership = {
      personId: 'person-qa-white-ze',
      centerId: 'center-baize',
      duty: 'CORE',
      source: 'DIRECT_ENTRY',
      endedAt: null,
    }
    snapshot.positions = [{
      id: 'position-qa-white-ze',
      personId: 'person-qa-white-ze',
      type: 'CENTER_MINISTER',
      centerId: 'center-baize',
      revokedAt: null,
    }]

    expect(buildQaWhiteZeMinisterPlan(snapshot)).toMatchObject({ status: 'NO_CHANGE', actions: [] })
  })

  it('rejects any partial identity or relationship conflict instead of overwriting it', () => {
    const accountConflict = baseSnapshot()
    accountConflict.account = {
      id: 'existing-account',
      username: '202699990010',
      personId: 'other-person',
      status: 'ENABLED',
      adminLevel: 'MEMBER',
      adminCenterId: null,
      mustChangePassword: true,
    }
    expect(() => buildQaWhiteZeMinisterPlan(accountConflict)).toThrow('ACCOUNT_CONFLICT')

    const personConflict = baseSnapshot()
    personConflict.person = {
      id: 'existing-person',
      studentId: '999900000010',
      name: '真实人员',
      grade: '2026',
      className: '真实班级',
      status: 'FORMAL_MEMBER',
      publicProfileEnabled: true,
    }
    expect(() => buildQaWhiteZeMinisterPlan(personConflict)).toThrow('PERSON_CONFLICT')
  })

  it('requires an active Baize center before producing a creation plan', () => {
    const snapshot = baseSnapshot()
    snapshot.center = null
    expect(() => buildQaWhiteZeMinisterPlan(snapshot)).toThrow('CENTER_MISSING_OR_INACTIVE')
  })

  it('guards every execution to the named hsd_test database', () => {
    expect(() => assertQaWhiteZeMinisterDatabase('hsd_test')).not.toThrow()
    expect(() => assertQaWhiteZeMinisterDatabase('hsd')).toThrow('hsd_test')
    expect(() => assertQaWhiteZeMinisterDatabase('hsd_dev')).toThrow('hsd_test')
  })

  it('parses a named PostgreSQL database without exposing connection details', () => {
    expect(databaseNameFromUrl('postgresql://user:secret@db.example/hsd_test?schema=public')).toBe('hsd_test')
    expect(() => databaseNameFromUrl('postgresql://user:secret@db.example/')).toThrow('named database')
    expect(() => databaseNameFromUrl('not-a-url')).toThrow('valid PostgreSQL URL')
  })
})

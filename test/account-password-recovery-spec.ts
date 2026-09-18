import { describe, expect, it } from 'vitest'
import {
  assertProductionRecoveryDatabase,
  buildAccountPasswordRecoveryPlan,
  buildRecoverySnapshotSha,
  databaseNameFromUrl,
  type AccountPasswordRecoverySnapshot,
} from '../src/auth/account-password-recovery'

const snapshot = (overrides: Partial<AccountPasswordRecoverySnapshot> = {}): AccountPasswordRecoverySnapshot => ({
  database: 'hsd',
  target: {
    accountId: 'account-1',
    username: '202402210204',
    personId: 'person-1',
    studentId: '202402210204',
    name: '李靖镖',
    status: 'ENABLED',
    adminLevel: 'MEMBER',
    mustChangePassword: false,
    failedLoginCount: 5,
    lockedUntil: '2026-09-19T00:00:00.000Z',
    version: 3,
  },
  actor: { accountId: 'owner-1', username: 'owner', status: 'ENABLED', adminLevel: 'OWNER', mustChangePassword: false },
  activeSessionCount: 2,
  ...overrides,
})

describe('account password recovery safety gates', () => {
  it('extracts a named database from a postgres URL', () => {
    expect(databaseNameFromUrl('postgresql://user:secret@db.example/hsd?schema=public')).toBe('hsd')
  })

  it('rejects any database other than the production hsd database', () => {
    expect(() => assertProductionRecoveryDatabase('hsd_test')).toThrow('restricted to hsd')
    expect(() => assertProductionRecoveryDatabase('hsd')).not.toThrow()
  })

  it('requires an exact target identity and enabled owner actor', () => {
    expect(buildAccountPasswordRecoveryPlan(snapshot(), { account: '202402210204', expectedName: '李靖镖' })).toMatchObject({ status: 'READY', activeSessionCount: 2 })
    expect(() => buildAccountPasswordRecoveryPlan(snapshot({ target: { ...snapshot().target, name: '其他人' } }), { account: '202402210204', expectedName: '李靖镖' })).toThrow('TARGET_IDENTITY_MISMATCH')
    expect(() => buildAccountPasswordRecoveryPlan(snapshot({ actor: { accountId: 'owner-1', username: 'owner', status: 'ENABLED', adminLevel: 'ADMIN', mustChangePassword: false } }), { account: '202402210204', expectedName: '李靖镖' })).toThrow('OWNER_ACTOR_REQUIRED')
  })

  it('creates a stable sha for dry-run to apply confirmation', () => {
    const first = buildRecoverySnapshotSha(snapshot())
    const second = buildRecoverySnapshotSha(snapshot())
    expect(first).toHaveLength(64)
    expect(second).toBe(first)
  })
})

import { describe, expect, it } from 'vitest'
import { AccountStatus, AdminLevel, PasswordRecoveryRequestStatus } from '@prisma/client'
import { AccountPasswordResetService } from '../src/password-recovery/account-password-reset.service'

describe('admin password reset V2 cleanup', () => {
  it('clears the target account policy state in the reset transaction', async () => {
    const calls: string[] = []
    const actor = { id: 'owner-id', username: 'owner', status: AccountStatus.ENABLED, adminLevel: AdminLevel.OWNER, mustChangePassword: false }
    const target = {
      id: 'target-id', username: '001Member', status: AccountStatus.ENABLED, version: 1,
      mustChangePassword: false, failedLoginCount: 2, lockedUntil: null, person: { name: 'Member' },
    }
    const transaction = {
      account: { findUnique: async () => actor, updateMany: async () => ({ count: 1 }) },
      passwordRecoveryRequest: {
        findUnique: async () => ({ id: 'request-id', status: PasswordRecoveryRequestStatus.PENDING, version: 1, targetAccountId: target.id, targetAccount: target }),
        updateMany: async () => ({ count: 1 }),
      },
      session: { count: async () => 2 },
    }
    const prisma = { $transaction: async (callback: (tx: unknown) => Promise<unknown>) => callback(transaction) }
    const policy = { isV2Enabled: () => true, clearAccount: async (name: string, txArg: unknown) => {
      calls.push(name); expect(txArg).toBe(transaction)
    } }
    const reset = new AccountPasswordResetService(prisma as never,
      { hash: async () => 'new-hash' } as never, { revokeAll: async () => undefined } as never,
      { record: async () => undefined } as never, policy as never)
    const result = await reset.reset(actor.id, 'request-id', {
      requestVersion: 1, accountVersion: 1, contactedInPerson: true, identityMatched: true,
      organizationMatched: true, resolutionReason: 'In-person verification',
    } as never)
    expect(result.status).toBe('COMPLETED')
    expect(calls).toEqual(['001Member'])
  })
})

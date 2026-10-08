import { describe, expect, it } from 'vitest'
import { AuthService } from '../src/auth/auth.service'
import { AuditService } from '../src/audit/audit.service'
import { DomainError } from '../src/common/errors/domain-error'
import { LoginDiagnosticsService } from '../src/auth/login-diagnostics.service'
import type { LoginPolicyDecision } from '../src/auth/login-policy.service'

const context = { now: new Date('2026-10-07T00:00:00.000Z'), ipAddress: ' 203.0.113.1 ', requestId: 'req-v2' }
const account = { id: 'account-id', username: 'member', passwordHash: 'hash', status: 'ENABLED', mustChangePassword: false, failedLoginCount: 0, lockedUntil: null, version: 1 }

const session = { sessionId: 'session', sessionToken: 'token', csrfToken: 'csrf', expiresAt: context.now, mustChangePassword: false }

const tx = (overrides: Record<string, unknown> = {}) => ({
  $queryRaw: async () => [account],
  account: { update: async () => account, ...(overrides.account ?? {}) },
  ...(overrides as object),
})

describe('AuthService V2 policy integration', () => {
  it('does not use the legacy shared IP bucket in v2 and blocks before Argon2', async () => {
    let verified = 0
    const policy = {
      isV2Enabled: () => true,
      check: async () => ({ kind: 'BLOCKED', scope: 'combo', retryAfterSeconds: 42 } as const),
      recordFailure: async () => ({ kind: 'ALLOW' } as const),
      clearAccount: async () => undefined,
    }
    const prisma = {
      account: { findUnique: async () => account },
      $transaction: async () => { throw new Error('must not transact while blocked') },
      $queryRaw: async () => { throw new Error('legacy IP bucket must not be used') },
    }
    const auth = new AuthService(prisma as never, { verify: async () => { verified += 1; return false } } as never,
      {} as never, new AuditService(), undefined, policy as never, { run: async (work: () => Promise<boolean>) => work() } as never)
    await expect(auth.login(' member ', 'password', context)).rejects.toMatchObject({ code: 'LOGIN_RATE_LIMITED', status: 429, retryAfterSeconds: 42 })
    expect(verified).toBe(0)
  })

  it('records one V2 failure, avoids legacy account mutation, and keeps public 401', async () => {
    const recorded: string[] = []
    const policy = {
      isV2Enabled: () => true,
      check: async () => ({ kind: 'ALLOW' } as const),
      recordFailure: async (username: string, source: string | undefined) => { recorded.push(`${username}|${source}`); return { kind: 'ALLOW' } as const },
      clearAccount: async () => undefined,
    }
    let accountUpdates = 0
    const prisma = {
      account: { findUnique: async () => account },
      $transaction: async (callback: (transaction: unknown) => Promise<unknown>) => callback(tx({ account: { update: async () => { accountUpdates += 1; return account } } })),
      loginRateLimit: { updateMany: async () => { throw new Error('legacy IP bucket must not be used') } },
    }
    const auth = new AuthService(prisma as never, { verify: async () => false } as never,
      {} as never, new AuditService(), undefined, policy as never, { run: async (work: () => Promise<boolean>) => work() } as never)
    await expect(auth.login(' member ', 'password', context)).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS', status: 401 })
    expect(recorded).toEqual(['member|203.0.113.1'])
    expect(accountUpdates).toBe(0)
  })

  it('returns capacity 503 without recording a credential failure', async () => {
    let recorded = 0
    let verified = 0
    const policy = { isV2Enabled: () => true, check: async () => ({ kind: 'ALLOW' } as const), recordFailure: async () => { recorded += 1; return { kind: 'ALLOW' } as const }, clearAccount: async () => undefined }
    const capacity = { run: async () => { throw new DomainError('AUTHENTICATION_BUSY', 'busy', 503) } }
    const auth = new AuthService({ account: { findUnique: async () => account } } as never,
      { verify: async () => { verified += 1; return false } } as never, {} as never, new AuditService(), undefined, policy as never, capacity as never)
    await expect(auth.login('member', 'password', context)).rejects.toMatchObject({ code: 'AUTHENTICATION_BUSY', status: 503 })
    expect(verified).toBe(0)
    expect(recorded).toBe(0)
  })

  it('does not misclassify a runtime V2 login failure as a policy configuration failure', async () => {
    const events: Array<{ reason: string }> = []
    const diagnostics = LoginDiagnosticsService.forTesting({
      accountHmacKey: '0123456789abcdef0123456789abcdef',
      sourceHmacKey: 'abcdef0123456789abcdef0123456789',
      sink: { write: (event) => { events.push({ reason: event.reason }) } },
    })
    const policy = {
      isV2Enabled: () => true,
      check: async () => { throw new Error('state unavailable') },
      recordFailure: async () => ({ kind: 'ALLOW' } as const),
      clearAccount: async () => undefined,
    }
    const auth = new AuthService({ account: { findUnique: async () => account } } as never,
      { verify: async () => false } as never, {} as never, new AuditService(), diagnostics, policy as never,
      { run: async (work: () => Promise<boolean>) => work() } as never)
    await expect(auth.login('member', 'password', context)).rejects.toMatchObject({ code: 'AUTHENTICATION_FAILED', status: 500 })
    expect(events.map((event) => event.reason)).not.toContain('login_policy_configuration')
  })

  it('preserves the v1 shared IP bucket decision when policy is not v2', async () => {
    let verified = 0
    const policy = { isV2Enabled: () => false }
    const auth = new AuthService({
      $queryRaw: async () => [],
      loginRateLimit: { findUnique: async () => ({ windowStartedAt: context.now }) },
    } as never, { verify: async () => { verified += 1; return false } } as never,
    {} as never, new AuditService(), undefined, policy as never)
    await expect(auth.login('member', 'password', context)).rejects.toMatchObject({ code: 'LOGIN_RATE_LIMITED', status: 429 })
    expect(verified).toBe(0)
  })

  it('uses the same public 401 and bounded password capacity for unknown accounts without creating per-name policy state', async () => {
    const calls: string[] = []
    const policy = {
      isV2Enabled: () => true,
      check: async (name: string, source: string) => { calls.push(`check:${name}|${source}`); return { kind: 'ALLOW' } as const },
      recordFailure: async (name: string, source: string) => { calls.push(`fail:${name}|${source}`); return { kind: 'ALLOW' } as const },
      clearAccount: async () => undefined,
    }
    const hashes: string[] = []
    let unknownRuns = 0
    const auth = new AuthService({ account: { findUnique: async () => null } } as never,
      { verify: async (hash: string) => { hashes.push(hash); return false } } as never,
      {} as never, new AuditService(), undefined, policy as never, {
        run: async (work: () => Promise<boolean>) => work(),
        runUnknown: async (work: () => Promise<boolean>) => { unknownRuns += 1; return work() },
      } as never)
    await expect(auth.login(' 001AbC ', 'password', context)).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS', status: 401 })
    expect(calls).toEqual([])
    expect(hashes).toHaveLength(1)
    expect(unknownRuns).toBe(1)
  })

  it('preserves the unknown-account diagnostic reason through the public 401 error', async () => {
    const events: Array<{ outcome: string; reason: string; httpStatus: number }> = []
    const diagnostics = LoginDiagnosticsService.forTesting({
      accountHmacKey: '0123456789abcdef0123456789abcdef',
      sourceHmacKey: 'abcdef0123456789abcdef0123456789',
      sink: { write: (event) => { events.push({ outcome: event.outcome, reason: event.reason, httpStatus: event.httpStatus }) } },
    })
    const policy = { isV2Enabled: () => true, check: async () => ({ kind: 'ALLOW' } as const), recordFailure: async () => ({ kind: 'ALLOW' } as const) }
    const auth = new AuthService({ account: { findUnique: async () => null } } as never,
      { verify: async () => false } as never, {} as never, new AuditService(), diagnostics, policy as never,
      { run: async (work: () => Promise<boolean>) => work(), runUnknown: async (work: () => Promise<boolean>) => work() } as never)

    await expect(auth.login('missing', 'password', context)).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS', status: 401 })
    expect(events).toMatchObject([{ outcome: 'INVALID_CREDENTIALS', reason: 'unknown_account', httpStatus: 401 }])
  })

  it('clears V2 state and legacy lock fields inside the login transaction', async () => {
    let clearTx: unknown
    let clears = 0
    const policy = {
      isV2Enabled: () => true,
      check: async () => ({ kind: 'ALLOW' } as const),
      recordFailure: async () => ({ kind: 'ALLOW' } as const),
      clearAccount: async (name: string, txArg: unknown) => { expect(name).toBe('member'); clearTx = txArg; clears += 1 },
    }
    const prisma = {
      account: { findUnique: async () => account },
      $transaction: async (callback: (transaction: unknown) => Promise<unknown>) => {
        return callback(tx())
      },
    }
    const sessions = { revokeAll: async () => undefined, create: async () => session }
    const auth = new AuthService(prisma as never, { verify: async () => true } as never,
      sessions as never, new AuditService(), undefined, policy as never, { run: async (work: () => Promise<boolean>) => work() } as never)
    await expect(auth.login('member', 'password', context)).resolves.toBe(session)
    expect(clears).toBe(1)
    expect(clearTx).toBeDefined()
  })

  it('clears only the target V2 account inside a change-password transaction', async () => {
    const calls: string[] = []
    const transaction = {
      account: { findUnique: async () => account, update: async () => ({ ...account, version: 2 }) },
    }
    const policy = {
      isV2Enabled: () => true,
      clearAccount: async (name: string, txArg: unknown) => { calls.push(name); expect(txArg).toBe(transaction) },
    }
    const prisma = { $transaction: async (callback: (txArg: unknown) => Promise<unknown>) => callback(transaction) }
    const sessions = { revokeAll: async () => undefined, create: async () => session }
    const audit = { record: async () => undefined }
    const auth = new AuthService(prisma as never, { hash: async () => 'new-hash' } as never,
      sessions as never, audit as never, undefined, policy as never)
    await expect(auth.changePassword(account.id, 'a-long-password-123', context)).resolves.toBe(session)
    expect(calls).toEqual(['member'])
  })
})

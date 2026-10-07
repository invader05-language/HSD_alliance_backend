import { describe, expect, it } from 'vitest'
import { AuthService } from '../src/auth/auth.service'
import { AuditService } from '../src/audit/audit.service'
import { DomainError } from '../src/common/errors/domain-error'
import { LoginDiagnosticsService, type LoginDiagnosticEvent } from '../src/auth/login-diagnostics.service'

const key = '0123456789abcdef0123456789abcdef'

describe('login diagnostics', () => {
  it('stores only the whitelisted structured fields and redacts credentials and identifiers', async () => {
    const events: LoginDiagnosticEvent[] = []
    const diagnostics = LoginDiagnosticsService.forTesting({
      accountHmacKey: key,
      sourceHmacKey: `${key}-source`,
      keyVersion: '2026-10',
      releaseId: 'release-test',
      strategyVersion: 'login-v2',
      sink: { write: (event) => events.push(event) },
    })

    await diagnostics.record({
      startedAt: Date.now() - 5,
      requestId: 'req-safe',
      username: 'student-2026012042',
      source: '203.0.113.10',
      outcome: 'INVALID_CREDENTIALS',
      reason: 'wrong_password',
      httpStatus: 401,
      verificationAttemptCount: 1,
    })

    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      occurredAt: expect.any(String),
      releaseId: 'release-test',
      strategyVersion: 'login-v2',
      attemptId: expect.any(String),
      requestId: 'req-safe',
      accountRef: expect.stringMatching(/^[a-f0-9]{64}$/),
      sourceRef: expect.stringMatching(/^[a-f0-9]{64}$/),
      keyVersion: '2026-10',
      outcome: 'INVALID_CREDENTIALS',
      reason: 'wrong_password',
      httpStatus: 401,
      durationMs: expect.any(Number),
      verificationAttemptCount: 1,
    })
    expect(JSON.stringify(events[0])).not.toContain('student-2026012042')
    expect(JSON.stringify(events[0])).not.toContain('203.0.113.10')
    expect(Object.keys(events[0]).sort()).toEqual([
      'accountRef', 'attemptId', 'durationMs', 'httpStatus', 'keyVersion', 'occurredAt',
      'outcome', 'reason', 'releaseId', 'requestId', 'sourceRef', 'strategyVersion', 'verificationAttemptCount',
    ].sort())
  })

  it('keeps the outlet bounded and records sink failures as drops without throwing', async () => {
    const diagnostics = LoginDiagnosticsService.forTesting({
      accountHmacKey: key,
      sourceHmacKey: `${key}-source`,
      maxEvents: 2,
      sink: { write: async () => { throw new Error('journal unavailable') } },
    })

    await expect(diagnostics.record({
      startedAt: Date.now(), requestId: 'req-1', username: 'one', source: 'one',
      outcome: 'SUCCESS', reason: 'authenticated', httpStatus: 200, verificationAttemptCount: 1,
    })).resolves.toBeUndefined()
    await diagnostics.record({
      startedAt: Date.now(), requestId: 'req-2', username: 'two', source: 'two',
      outcome: 'INVALID_CREDENTIALS', reason: 'wrong_password', httpStatus: 401, verificationAttemptCount: 1,
    })
    await diagnostics.record({
      startedAt: Date.now(), requestId: 'req-3', username: 'three', source: 'three',
      outcome: 'INVALID_CREDENTIALS', reason: 'wrong_password', httpStatus: 401, verificationAttemptCount: 1,
    })

    expect(diagnostics.snapshot()).toHaveLength(2)
    expect(diagnostics.snapshot().map((event) => event.requestId)).toEqual(['req-2', 'req-3'])
    expect(diagnostics.getDropCount()).toBe(3)
  })

  it('drops events with invalid request IDs and never stores plaintext refs without keys', async () => {
    const diagnostics = LoginDiagnosticsService.forTesting({ maxEvents: 2 })
    await diagnostics.record({
      startedAt: Date.now(), requestId: 'bad request id', username: 'student', source: '127.0.0.1',
      outcome: 'DATABASE_ERROR', reason: 'database_error', httpStatus: 500, verificationAttemptCount: 0,
    })
    expect(diagnostics.snapshot()).toEqual([])
    expect(diagnostics.getDropCount()).toBe(1)
  })

  it('maps database failures to 500 instead of treating them as bad credentials', async () => {
    const events: LoginDiagnosticEvent[] = []
    const diagnostics = LoginDiagnosticsService.forTesting({
      accountHmacKey: key,
      sourceHmacKey: `${key}-source`,
      sink: { write: (event) => events.push(event) },
    })
    const prisma = {
      loginRateLimit: { updateMany: async () => ({ count: 1 }) },
      $queryRaw: async () => { throw new Error('database offline') },
    }
    const auth = new AuthService(
      prisma as never,
      { verify: async () => true } as never,
      {} as never,
      new AuditService(),
      diagnostics,
    )

    await expect(auth.login('member', 'password', { now: new Date(), requestId: 'req-db' }))
      .rejects.toMatchObject({ code: 'AUTHENTICATION_FAILED', status: 500 })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ outcome: 'DATABASE_ERROR', httpStatus: 500 })
  })

  it('does not let a diagnostic sink failure turn a committed login into an error', async () => {
    const diagnostics = { record: async () => { throw new Error('journal unavailable') } }
    const account = {
      id: 'account-id', username: 'member', passwordHash: 'hash', status: 'ENABLED', mustChangePassword: false,
      failedLoginCount: 0, lockedUntil: null, version: 1,
    }
    const current = { ...account }
    const tx = {
      $queryRaw: async () => [current],
      account: { update: async () => current },
    }
    const prisma = {
      loginRateLimit: { updateMany: async () => ({ count: 1 }) },
      $queryRaw: async () => [{ windowStartedAt: new Date() }],
      account: { findUnique: async () => account },
      $transaction: async (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx),
    }
    const sessions = {
      revokeAll: async () => undefined,
      create: async () => ({ sessionId: 'session-id', sessionToken: 'session', csrfToken: 'csrf', expiresAt: new Date(), mustChangePassword: false }),
    }
    const auth = new AuthService(
      prisma as never,
      { verify: async () => true } as never,
      sessions as never,
      new AuditService(),
      diagnostics as never,
    )

    await expect(auth.login('member', 'password', { now: new Date(), requestId: 'req-sink' }))
      .resolves.toMatchObject({ sessionToken: 'session' })
  })
})

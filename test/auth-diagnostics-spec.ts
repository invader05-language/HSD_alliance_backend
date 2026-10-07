import { describe, expect, it, vi } from 'vitest'
import { Logger } from '@nestjs/common'
import { AuthService } from '../src/auth/auth.service'
import { AuditService } from '../src/audit/audit.service'
import { assertLoginDiagnosticsConfiguration, LoginDiagnosticsService, type LoginDiagnosticEvent } from '../src/auth/login-diagnostics.service'
import { DomainError } from '../src/common/errors/domain-error'
import { HttpErrorFilter, toErrorResponse } from '../src/common/errors/http-error.filter'

const key = '0123456789abcdef0123456789abcdef'

describe('login diagnostics', () => {
  it('stores only the whitelisted structured fields and redacts credentials and identifiers', async () => {
    const events: LoginDiagnosticEvent[] = []
    const diagnostics = LoginDiagnosticsService.forTesting({
      accountHmacKey: key,
      sourceHmacKey: `${key}-source`,
      keyVersion: '2026-10',
      releaseId: 'release-test',
      strategyVersion: 'login-v1',
      sink: { write: (event) => { events.push(event) } },
    })

    await diagnostics.record({
      startedAt: Date.now() - 5,
      requestId: 'req_server_opaque_001',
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
      strategyVersion: 'login-v1',
      attemptId: expect.any(String),
      requestId: 'req_server_opaque_001',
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
    expect(diagnostics.snapshot().map((event) => event.requestId)).toEqual([
      'req-2',
      'req-3',
    ])
    expect(diagnostics.getDropCount()).toBe(3)
    expect(diagnostics.getEvictionCount()).toBe(1)
  })

  it('bounds the time spent on a sink that never settles', async () => {
    const diagnostics = LoginDiagnosticsService.forTesting({
      accountHmacKey: key,
      sourceHmacKey: `${key}-source`,
      sinkTimeoutMs: 10,
      sink: { write: () => new Promise<void>(() => undefined) },
      logger: { warn: () => undefined, error: () => undefined },
    })
    const started = Date.now()
    await diagnostics.record({
      startedAt: started, requestId: 'req-hung', username: 'member', source: '127.0.0.1',
      outcome: 'SUCCESS', reason: 'authenticated', httpStatus: 200, verificationAttemptCount: 1,
    })
    expect(Date.now() - started).toBeLessThan(200)
    expect(diagnostics.getDropCount()).toBe(1)
  })

  it('bounds pending sink writes when the outlet stays stalled', async () => {
    let writes = 0
    const diagnostics = LoginDiagnosticsService.forTesting({
      accountHmacKey: key,
      sourceHmacKey: `${key}-source`,
      sinkTimeoutMs: 1,
      maxConcurrentWrites: 1,
      sink: { write: () => {
        writes += 1
        return new Promise<void>(() => undefined)
      } },
      logger: { warn: () => undefined, error: () => undefined },
    })
    for (const requestId of ['req-first', 'req-second']) {
      await diagnostics.record({
        startedAt: Date.now(), requestId, username: 'member', source: '127.0.0.1',
        outcome: 'SUCCESS', reason: 'authenticated', httpStatus: 201, verificationAttemptCount: 1,
      })
    }
    expect(writes).toBe(1)
    expect(diagnostics.getDropCount()).toBe(2)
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
      sink: { write: (event) => { events.push(event) } },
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

    const failure = new Error('database offline')
    prisma.$queryRaw = async () => { throw failure }
    await expect(auth.login('member', 'password', { now: new Date(), ipAddress: '203.0.113.10', requestId: 'req-db' }))
      .rejects.toMatchObject({ code: 'AUTHENTICATION_FAILED', status: 500, cause: failure })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ outcome: 'DATABASE_ERROR', httpStatus: 500 })
  })

  it('classifies password verification crashes as internal errors while preserving the cause', async () => {
    const events: LoginDiagnosticEvent[] = []
    const failure = new Error('verification crashed')
    const diagnostics = LoginDiagnosticsService.forTesting({
      accountHmacKey: key, sourceHmacKey: `${key}-source`,
      sink: { write: (event) => { events.push(event) } },
    })
    const auth = new AuthService({ account: { findUnique: async () => null } } as never,
      { verify: async () => { throw failure } } as never, {} as never, new AuditService(), diagnostics)
    await expect(auth.login('member', 'secret', { now: new Date(), requestId: 'req-internal' }))
      .rejects.toMatchObject({ code: 'AUTHENTICATION_FAILED', status: 500, cause: failure })
    expect(events[0]).toMatchObject({ outcome: 'INTERNAL_ERROR', reason: 'unexpected_error' })
    expect(JSON.stringify(events[0])).not.toContain('secret')
  })

  it('keeps a raw exception message out of the public response and operator log', () => {
    const secret = 'secret-password-123'
    const error = new DomainError('AUTHENTICATION_FAILED', 'Authentication could not be completed', 500,
      undefined, new Error(`driver failed for ${secret}`))
    expect(JSON.stringify(toErrorResponse(error, 'req-safe'))).not.toContain(secret)
    const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    const reply = { status: () => reply, send: () => undefined }
    const host = { switchToHttp: () => ({ getRequest: () => ({ requestId: `${secret}-request` }), getResponse: () => reply }) }
    try {
      new HttpErrorFilter().catch(error, host as never)
      expect(log).toHaveBeenCalled()
      expect(JSON.stringify(log.mock.calls)).not.toContain(secret)
    } finally { log.mockRestore() }
  })

  it('returns only safe retry metadata for login limits and sets Retry-After', () => {
    const limited = Object.assign(new DomainError('LOGIN_RATE_LIMITED', 'Too many attempts', 429), { retryAfterSeconds: 42 })
    expect(toErrorResponse(limited, 'req-retry')).toMatchObject({
      status: 429, body: { retryAfterSeconds: 42 },
    })
    const headers: Record<string, string> = {}
    const reply = { header: (name: string, value: string) => { headers[name] = value; return reply }, status: () => reply, send: () => undefined }
    const host = { switchToHttp: () => ({ getRequest: () => ({ requestId: 'req-retry' }), getResponse: () => reply }) }
    new HttpErrorFilter().catch(limited, host as never)
    expect(headers['Retry-After']).toBe('42')
    const bad = Object.assign(new DomainError('AUTHENTICATION_FAILED', 'Authentication failed', 500), { retryAfterSeconds: 42 })
    expect(toErrorResponse(bad, 'req-retry').body).not.toHaveProperty('retryAfterSeconds')
  })

  it('requires diagnostic HMAC keys in production but permits local test startup', () => {
    expect(() => assertLoginDiagnosticsConfiguration({ nodeEnv: 'production' })).toThrow(/HMAC_KEY/)
    expect(() => assertLoginDiagnosticsConfiguration({ nodeEnv: 'test' })).not.toThrow()
    expect(() => assertLoginDiagnosticsConfiguration({ nodeEnv: 'production', accountHmacKey: key, sourceHmacKey: `${key}-source` })).not.toThrow()
  })

  it('preserves a state-changed response and matching diagnostic when IP reservation cleanup fails', async () => {
    const events: LoginDiagnosticEvent[] = []
    const warnings: string[] = []
    const diagnostics = LoginDiagnosticsService.forTesting({
      accountHmacKey: key,
      sourceHmacKey: `${key}-source`,
      sink: { write: (event) => { events.push(event) } },
      logger: { warn: (message) => { warnings.push(String(message)) }, error: () => undefined },
    })
    const account = {
      id: 'account-id', username: 'member', passwordHash: 'old-hash', status: 'ENABLED', mustChangePassword: false,
      failedLoginCount: 0, lockedUntil: null, version: 1,
    }
    const prisma = {
      $queryRaw: async () => [{ windowStartedAt: new Date() }],
      loginRateLimit: { updateMany: async () => { throw new Error('cleanup database offline for 203.0.113.10') } },
      account: { findUnique: async () => account },
      $transaction: async (callback: (transaction: unknown) => Promise<unknown>) => callback({
        $queryRaw: async () => [{ ...account, passwordHash: 'new-hash', version: 2 }],
      }),
    }
    const auth = new AuthService(
      prisma as never,
      { verify: async () => true } as never,
      {} as never,
      new AuditService(),
      diagnostics,
    )

    await expect(auth.login('member', 'password', {
      now: new Date(), ipAddress: '203.0.113.10', requestId: 'req-cleanup',
    })).rejects.toMatchObject({ code: 'AUTH_STATE_CHANGED', status: 409 })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ outcome: 'AUTH_STATE_CHANGED', httpStatus: 409 })
    expect(warnings).toEqual(['Login IP reservation cleanup failed; count=1'])
  })

  it('returns a committed session and records success when IP reservation cleanup fails', async () => {
    const events: LoginDiagnosticEvent[] = []
    const warnings: string[] = []
    const diagnostics = LoginDiagnosticsService.forTesting({
      accountHmacKey: key,
      sourceHmacKey: `${key}-source`,
      sink: { write: (event) => { events.push(event) } },
      logger: { warn: (message) => { warnings.push(String(message)) }, error: () => undefined },
    })
    const account = {
      id: 'account-id', username: 'member', passwordHash: 'hash', status: 'ENABLED', mustChangePassword: false,
      failedLoginCount: 0, lockedUntil: null, version: 1,
    }
    let committed = false
    const prisma = {
      $queryRaw: async () => [{ windowStartedAt: new Date() }],
      loginRateLimit: { updateMany: async () => { throw new Error('cleanup database offline for 203.0.113.10') } },
      account: { findUnique: async () => account },
      $transaction: async (callback: (transaction: unknown) => Promise<unknown>) => {
        const result = await callback({
          $queryRaw: async () => [account],
          account: { update: async () => account },
        })
        committed = true
        return result
      },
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
      diagnostics,
    )

    await expect(auth.login('member', 'password', {
      now: new Date(), ipAddress: '203.0.113.10', requestId: 'req-cleanup-success',
    })).resolves.toMatchObject({ sessionToken: 'session' })
    expect(committed).toBe(true)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ outcome: 'SUCCESS', httpStatus: 201 })
    expect(warnings).toEqual(['Login IP reservation cleanup failed; count=1'])
  })

  it('uses the actual IP window for retryAfterSeconds', async () => {
    const events: LoginDiagnosticEvent[] = []
    const diagnostics = LoginDiagnosticsService.forTesting({
      accountHmacKey: key,
      sourceHmacKey: `${key}-source`,
      sink: { write: (event) => { events.push(event) } },
    })
    const now = new Date('2026-10-07T12:00:00.000Z')
    const prisma = {
      $queryRaw: async () => [],
      loginRateLimit: {
        findUnique: async () => ({ windowStartedAt: new Date('2026-10-07T11:48:00.000Z') }),
      },
    }
    const auth = new AuthService(prisma as never, {} as never, {} as never, new AuditService(), diagnostics)

    await expect(auth.login('member', 'password', {
      now, ipAddress: '203.0.113.10', requestId: 'req-ip-window',
    })).rejects.toMatchObject({ code: 'LOGIN_RATE_LIMITED', status: 429 })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      outcome: 'RATE_LIMITED', limitScope: 'ip', retryAfterSeconds: 180,
      requestId: 'req-ip-window',
    })
    expect(JSON.stringify(events[0])).not.toContain('203.0.113.10')
  })

  it('keeps the 429 when the optional retry-after lookup fails', async () => {
    const events: LoginDiagnosticEvent[] = []
    const diagnostics = LoginDiagnosticsService.forTesting({
      accountHmacKey: key, sourceHmacKey: `${key}-source`,
      sink: { write: (event) => { events.push(event) } },
    })
    const auth = new AuthService({
      $queryRaw: async () => [],
      loginRateLimit: { findUnique: async () => { throw new Error('metadata unavailable for secret') } },
    } as never, {} as never, {} as never, new AuditService(), diagnostics)
    await expect(auth.login('member', 'secret', {
      now: new Date(), ipAddress: '203.0.113.10', requestId: 'req-rate',
    })).rejects.toMatchObject({ code: 'LOGIN_RATE_LIMITED', status: 429 })
    expect(events[0]).toMatchObject({ outcome: 'RATE_LIMITED', httpStatus: 429 })
    expect(JSON.stringify(events[0])).not.toContain('secret')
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

  it('emits success only after the login transaction commits with the public status', async () => {
    let committed = false
    const events: LoginDiagnosticEvent[] = []
    const diagnostics = LoginDiagnosticsService.forTesting({
      accountHmacKey: key,
      sourceHmacKey: `${key}-source`,
      sink: { write: (event) => {
        expect(committed).toBe(true)
        events.push(event)
      } },
    })
    const account = {
      id: 'account-id', username: 'member', passwordHash: 'hash', status: 'ENABLED', mustChangePassword: false,
      failedLoginCount: 0, lockedUntil: null, version: 1,
    }
    const tx = {
      $queryRaw: async () => [account],
      account: { update: async () => account },
    }
    const prisma = {
      account: { findUnique: async () => account },
      $transaction: async (callback: (transaction: typeof tx) => Promise<unknown>) => {
        const result = await callback(tx)
        committed = true
        return result
      },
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
      diagnostics,
    )

    await expect(auth.login('member', 'password', { now: new Date(), requestId: 'req-success' }))
      .resolves.toMatchObject({ sessionToken: 'session' })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ outcome: 'SUCCESS', httpStatus: 201 })
  })
})

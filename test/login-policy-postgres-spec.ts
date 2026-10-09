import 'reflect-metadata'
import { createHmac } from 'node:crypto'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { ConfigService } from '@nestjs/config'
import { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { AuditService } from '../src/audit/audit.service'
import { AuthService } from '../src/auth/auth.service'
import { LoginCapacityService } from '../src/auth/login-capacity.service'
import { LoginDiagnosticsService } from '../src/auth/login-diagnostics.service'
import { LoginPolicyService, PrismaLoginPolicyStateStore } from '../src/auth/login-policy.service'
import { PasswordService } from '../src/auth/password.service'
import { SessionService } from '../src/auth/session.service'
import { DomainError } from '../src/common/errors/domain-error'
import type { PrismaService } from '../src/prisma/prisma.service'
import { createLoginAccount } from './helpers/auth'
import { resetDatabase } from './helpers/database'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl || new URL(testDatabaseUrl).pathname !== '/hsd_test') {
  throw new Error('TEST_DATABASE_URL must target the hsd_test database')
}

const accountKey = '0123456789abcdef0123456789abcdef'
const sourceKey = 'abcdef0123456789abcdef0123456789'
const testOrigin = 'http://frontend.test'
const originalEnvironment = new Map<string, string | undefined>()
const configuredEnvironment: Record<string, string> = {
  DATABASE_URL: testDatabaseUrl,
  CORS_ORIGIN: testOrigin,
  AUTH_LOGIN_POLICY: 'v2',
  LOGIN_POLICY_ACCOUNT_HMAC_KEY: accountKey,
  LOGIN_POLICY_SOURCE_HMAC_KEY: sourceKey,
}

for (const [name, value] of Object.entries(configuredEnvironment)) {
  originalEnvironment.set(name, process.env[name])
  process.env[name] = value
}

const prisma = new PrismaClient({ datasources: { db: { url: testDatabaseUrl } } })
const at = (minute = 0, second = 0) => new Date(Date.UTC(2026, 9, 7, 0, minute, second))
const accountRef = (username: string) => createHmac('sha256', accountKey)
  .update('login-policy-account-v2\0')
  .update(username.trim())
  .digest('hex')
const sourceRef = (source: string) => createHmac('sha256', sourceKey)
  .update('login-policy-source-v2\0')
  .update(source.trim())
  .digest('hex')

const waitForAdvisoryWaiters = async (expected: number) => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const rows = await prisma.$queryRaw<Array<{ waiters: number }>>`
      SELECT count(*)::int AS waiters FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock' AND wait_event = 'advisory'
        AND pid <> pg_backend_pid()`
    if (rows[0]?.waiters >= expected) return
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  throw new Error(`Timed out waiting for ${expected} PostgreSQL advisory lock waiters`)
}

const policyRows = (account: string) => prisma.$queryRaw<Array<{
  scope: string
  sourceRef: string
  failureCount: number
  windowStartedAt: Date
  cooldownUntil: Date | null
  expiresAt: Date
}>>`
  SELECT scope, source_ref AS "sourceRef", failure_count AS "failureCount",
    window_started_at AS "windowStartedAt", cooldown_until AS "cooldownUntil", expires_at AS "expiresAt"
  FROM login_policy_states WHERE identifier = ${accountRef(account)}
  ORDER BY scope, source_ref
`

const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

function controlledPasswords(pausedCalls: number[]) {
  const real = new PasswordService()
  const gates = new Map(pausedCalls.map((call) => [call, { entered: deferred(), released: deferred() }]))
  let verificationCount = 0
  const service = {
    hash: (value: string) => real.hash(value),
    verify: async (hash: string, password: string) => {
      const verified = await real.verify(hash, password)
      verificationCount += 1
      const gate = gates.get(verificationCount)
      if (gate) {
        gate.entered.resolve()
        await gate.released.promise
      }
      return verified
    },
  } as PasswordService
  return {
    service,
    verificationCount: () => verificationCount,
    waitFor: (call: number) => {
      const gate = gates.get(call)
      if (!gate) throw new Error(`No verification barrier configured for call ${call}`)
      return gate.entered.promise
    },
    release: (call: number) => {
      const gate = gates.get(call)
      if (!gate) throw new Error(`No verification barrier configured for call ${call}`)
      gate.released.resolve()
    },
  }
}

describe('V2 login policy with disposable PostgreSQL', () => {
  const appHolder: { app?: NestFastifyApplication } = {}
  let policy: LoginPolicyService
  let createApp: typeof import('../src/app.factory').createApp

  beforeAll(async () => {
    await prisma.$connect()
    ;({ createApp } = await import('../src/app.factory'))
    appHolder.app = await createApp()
    await appHolder.app.init()
    await appHolder.app.getHttpAdapter().getInstance().ready()
    policy = appHolder.app.get(LoginPolicyService)
  })

  beforeEach(async () => {
    await resetDatabase(prisma)
    await prisma.$executeRaw`DELETE FROM login_policy_states`
  })

  afterAll(async () => {
    await appHolder.app?.close()
    await prisma.$disconnect()
    for (const [name, value] of originalEnvironment) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })

  it('persists the tenth wrong login and returns 429 with a 30-second Retry-After over HTTP', async () => {
    const account = await createLoginAccount(prisma, 'pg-policy-http')
    const responses = []

    for (let attempt = 0; attempt < 10; attempt += 1) {
      responses.push(await appHolder.app!.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { 'x-forwarded-for': '203.0.113.41' },
        payload: { account: account.username, password: 'wrong-password' },
      }))
    }

    expect(responses.slice(0, 9).map((response) => response.statusCode)).toEqual(Array(9).fill(401))
    const tenth = responses[9]
    expect(tenth.statusCode).toBe(429)
    expect(tenth.headers['retry-after']).toBe('30')
    expect(tenth.json()).toMatchObject({ code: 'LOGIN_RATE_LIMITED', retryAfterSeconds: 30 })
    const rows = await policyRows(account.username)
    expect(rows).toHaveLength(2)
    expect(rows.find((row) => row.scope === 'account')).toMatchObject({ failureCount: 10, cooldownUntil: null })
    expect(rows.find((row) => row.scope === 'combo')).toMatchObject({ failureCount: 10 })
    expect(rows.find((row) => row.scope === 'combo')!.cooldownUntil!.getTime()).toBeGreaterThan(Date.now())
    expect(await prisma.loginRateLimit.count()).toBe(0)
    expect((await prisma.account.findUniqueOrThrow({ where: { id: account.id } })).failedLoginCount).toBe(0)
  }, 30_000)

  it('serializes concurrent failures in PostgreSQL and keeps account totals across sources', async () => {
    const outcomes = await Promise.all(Array.from({ length: 30 }, (_, index) =>
      policy.recordFailure('pg-concurrent-account', `source-${index}`, at())))

    expect(outcomes.filter((result) => result.kind === 'ALLOW')).toHaveLength(29)
    expect(outcomes.filter((result) => result.kind === 'BLOCKED' && result.scope === 'account')).toHaveLength(1)
    const rows = await policyRows('pg-concurrent-account')
    const accountState = rows.find((row) => row.scope === 'account')!
    expect(accountState).toMatchObject({ failureCount: 30, cooldownUntil: at(1) })
    expect(rows.filter((row) => row.scope === 'combo')).toHaveLength(30)
    expect(rows.filter((row) => row.scope === 'combo').every((row) => row.failureCount === 1)).toBe(true)
    expect(await policy.check('pg-concurrent-account', 'new-source', at(0, 59))).toMatchObject({
      kind: 'BLOCKED', scope: 'account', retryAfterSeconds: 1,
    })
  })

  it('returns the account cooldown when one source reaches its third round of ten failures', async () => {
    let last: Awaited<ReturnType<typeof policy.recordFailure>> | undefined
    for (let round = 0; round < 3; round += 1) {
      const now = at(0, round * 30)
      for (let attempt = 0; attempt < 10; attempt += 1) {
        last = await policy.recordFailure('pg-three-combo-rounds', 'same-source', now)
      }
      if (round < 2) expect(last).toMatchObject({ kind: 'BLOCKED', scope: 'combo', retryAfterSeconds: 30 })
    }

    expect(last).toEqual({ kind: 'BLOCKED', scope: 'account', retryAfterSeconds: 60 })
    expect(await policyRows('pg-three-combo-rounds')).toEqual(expect.arrayContaining([
      expect.objectContaining({ scope: 'account', failureCount: 30, cooldownUntil: at(2) }),
      expect.objectContaining({ scope: 'combo', failureCount: 10, cooldownUntil: at(1, 30) }),
    ]))
  })

  it('serializes concurrent failures for one combo and does not increase counts while blocked', async () => {
    const outcomes = await Promise.all(Array.from({ length: 20 }, () =>
      policy.recordFailure('pg-concurrent-combo', 'one-source', at())))

    expect(outcomes.filter((result) => result.kind === 'ALLOW')).toHaveLength(9)
    expect(outcomes.filter((result) => result.kind === 'BLOCKED' && result.scope === 'combo')).toHaveLength(11)
    const rows = await policyRows('pg-concurrent-combo')
    expect(rows.find((row) => row.scope === 'combo')).toMatchObject({ failureCount: 10, cooldownUntil: at(0, 30) })
    expect(rows.find((row) => row.scope === 'account')).toMatchObject({ failureCount: 10, cooldownUntil: null })
  })

  it('clears a combo count when its 30-second cooldown expires and allows a new round', async () => {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await policy.recordFailure('pg-combo-window', 'shared-source', at())
    }

    expect(await policy.check('pg-combo-window', 'shared-source', at(0, 29))).toMatchObject({
      kind: 'BLOCKED', scope: 'combo', retryAfterSeconds: 1,
    })
    expect(await policy.check('pg-combo-window', 'shared-source', at(0, 30))).toEqual({ kind: 'ALLOW' })
    expect(await policy.recordFailure('pg-combo-window', 'shared-source', at(0, 30))).toEqual({ kind: 'ALLOW' })
    expect(await policyRows('pg-combo-window')).toEqual(expect.arrayContaining([
      expect.objectContaining({ scope: 'account', failureCount: 11, cooldownUntil: null }),
      expect.objectContaining({ scope: 'combo', failureCount: 1, cooldownUntil: null, windowStartedAt: at(0, 30) }),
    ]))
  })

  it('starts a new account observation window after the 60-second cooldown expires', async () => {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await policy.recordFailure('pg-account-window', `source-${attempt}`, at())
    }

    expect(await policy.check('pg-account-window', 'new-source', at(1))).toEqual({ kind: 'ALLOW' })
    const refreshed = (await policyRows('pg-account-window')).find((row) => row.scope === 'account')!
    expect(refreshed).toMatchObject({ failureCount: 0, windowStartedAt: at(1), cooldownUntil: null })
    expect(await policy.recordFailure('pg-account-window', 'new-source', at(1))).toEqual({ kind: 'ALLOW' })
    expect((await policyRows('pg-account-window')).find((row) => row.scope === 'account')).toMatchObject({ failureCount: 1 })
  })

  it('starts the observation window at the first failure, not when a blank row was inserted', async () => {
    expect(await policy.check('pg-delayed-first-failure', 'same-source', at())).toEqual({ kind: 'ALLOW' })
    expect(await policy.recordFailure('pg-delayed-first-failure', 'same-source', at(10))).toEqual({ kind: 'ALLOW' })

    expect(await policyRows('pg-delayed-first-failure')).toEqual(expect.arrayContaining([
      expect.objectContaining({ scope: 'account', failureCount: 1, windowStartedAt: at(10) }),
      expect.objectContaining({ scope: 'combo', failureCount: 1, windowStartedAt: at(10) }),
    ]))
  })

  it('preserves an active account cooldown across the fifteen-minute window boundary', async () => {
    for (let attempt = 0; attempt < 29; attempt += 1) {
      await policy.recordFailure('pg-account-boundary', `source-${attempt}`, at())
    }
    await policy.recordFailure('pg-account-boundary', 'last-source', at(14, 59))

    expect(await policy.check('pg-account-boundary', 'new-source', at(15, 0))).toMatchObject({
      kind: 'BLOCKED', scope: 'account', retryAfterSeconds: 59,
    })
    const duringCooldown = (await policyRows('pg-account-boundary')).find((row) => row.scope === 'account')!
    expect(duringCooldown).toMatchObject({ failureCount: 30, windowStartedAt: at(), cooldownUntil: at(15, 59) })
    expect(await policy.check('pg-account-boundary', 'new-source', at(15, 59))).toEqual({ kind: 'ALLOW' })
    expect((await policyRows('pg-account-boundary')).find((row) => row.scope === 'account')).toMatchObject({
      failureCount: 0, windowStartedAt: at(15, 59), cooldownUntil: null,
    })
  })

  it('preserves existing cooldowns through their original expiry, then resets old V2 counts', async () => {
    const comboAccount = accountRef('pg-existing-combo-lock')
    await prisma.loginPolicyState.create({
      data: {
        scope: 'combo', identifier: comboAccount, sourceRef: sourceRef('old-source'),
        windowStartedAt: at(), failureCount: 5, cooldownUntil: at(1), expiresAt: at(15), updatedAt: at(),
      },
    })
    expect(await policy.check('pg-existing-combo-lock', 'old-source', at(0, 30))).toMatchObject({
      kind: 'BLOCKED', scope: 'combo', retryAfterSeconds: 30,
    })
    expect(await policyRows('pg-existing-combo-lock')).toEqual(expect.arrayContaining([
      expect.objectContaining({ scope: 'combo', failureCount: 5, cooldownUntil: at(1) }),
    ]))
    expect(await policy.check('pg-existing-combo-lock', 'old-source', at(1))).toEqual({ kind: 'ALLOW' })
    expect(await policyRows('pg-existing-combo-lock')).toEqual(expect.arrayContaining([
      expect.objectContaining({ scope: 'combo', failureCount: 0, cooldownUntil: null, windowStartedAt: at(1) }),
    ]))

    const account = accountRef('pg-existing-account-lock')
    await prisma.loginPolicyState.create({
      data: {
        scope: 'account', identifier: account, sourceRef: '',
        windowStartedAt: at(), failureCount: 20, cooldownUntil: at(5), expiresAt: at(15), updatedAt: at(),
      },
    })
    expect(await policy.check('pg-existing-account-lock', 'new-source', at(1))).toMatchObject({
      kind: 'BLOCKED', scope: 'account', retryAfterSeconds: 240,
    })
    expect((await policyRows('pg-existing-account-lock')).find((row) => row.scope === 'account')).toMatchObject({
      failureCount: 20, cooldownUntil: at(5),
    })
    expect(await policy.check('pg-existing-account-lock', 'new-source', at(5))).toEqual({ kind: 'ALLOW' })
    expect((await policyRows('pg-existing-account-lock')).find((row) => row.scope === 'account')).toMatchObject({
      failureCount: 0, cooldownUntil: null, windowStartedAt: at(5),
    })
  })

  it('preserves an existing account lockedUntil and does not apply the old V2 account threshold', async () => {
    const legacyAccount = await createLoginAccount(prisma, 'pg-legacy-account-lock')
    const legacyLockedUntil = at(5)
    await prisma.account.update({
      where: { id: legacyAccount.id },
      data: { failedLoginCount: 20, lockedUntil: legacyLockedUntil },
    })

    expect(await policy.check(legacyAccount.username, 'legacy-source', at(1), legacyLockedUntil)).toEqual({
      kind: 'BLOCKED', scope: 'legacy', retryAfterSeconds: 240,
    })
    expect((await policyRows(legacyAccount.username)).find((row) => row.scope === 'account')).toMatchObject({
      failureCount: 0, cooldownUntil: null,
    })
    expect(await policy.check(legacyAccount.username, 'legacy-source', at(5), legacyLockedUntil)).toEqual({ kind: 'ALLOW' })
    expect((await prisma.account.findUniqueOrThrow({ where: { id: legacyAccount.id } })).lockedUntil).toEqual(legacyLockedUntil)

    const oldCountIdentifier = accountRef('pg-old-uncooled-count')
    await prisma.loginPolicyState.create({
      data: {
        scope: 'account', identifier: oldCountIdentifier, sourceRef: '',
        windowStartedAt: at(), failureCount: 20, cooldownUntil: null, expiresAt: at(15), updatedAt: at(),
      },
    })
    expect(await policy.recordFailure('pg-old-uncooled-count', 'new-source', at())).toEqual({ kind: 'ALLOW' })
    expect((await policyRows('pg-old-uncooled-count')).find((row) => row.scope === 'account')).toMatchObject({
      failureCount: 21, cooldownUntil: null,
    })
  })

  it('keeps business failure counters isolated for accounts sharing the same source', async () => {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await policy.recordFailure('pg-shared-ip-one', 'shared-source', at())
    }

    expect(await policy.check('pg-shared-ip-two', 'shared-source', at())).toEqual({ kind: 'ALLOW' })
    const firstRows = await policyRows('pg-shared-ip-one')
    const secondRows = await policyRows('pg-shared-ip-two')
    expect(firstRows.find((row) => row.scope === 'combo')?.failureCount).toBe(10)
    expect(secondRows.find((row) => row.scope === 'combo')?.failureCount).toBe(0)
  })

  it('deletes expired V2 states without deleting legacy IP limit rows', async () => {
    await policy.recordFailure('pg-expired-state', 'expired-source', at())
    await prisma.loginRateLimit.create({
      data: { ipHash: 'e'.repeat(64), windowStartedAt: at(), failedLoginCount: 3, updatedAt: at() },
    })

    expect(await policy.cleanupExpired(at(16))).toBe(2)
    expect(await prisma.loginPolicyState.count()).toBe(0)
    expect(await prisma.loginRateLimit.count()).toBe(1)
  })

  it('serializes expiry cleanup and a new failure at the same window boundary', async () => {
    await policy.recordFailure('pg-cleanup-race', 'shared-source', at())
    const identifier = accountRef('pg-cleanup-race')
    const blockerReady = deferred()
    const releaseBlocker = deferred()
    const blockerResult = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${identifier}, 0)) IS NULL AS locked`
      blockerReady.resolve()
      await releaseBlocker.promise
    }).then(() => ({ ok: true as const }), (error) => ({ ok: false as const, error }))
    await blockerReady.promise

    let cleanupResult: Promise<{ value: number } | { error: unknown }> | undefined
    let failureResult: Promise<{ value: Awaited<ReturnType<typeof policy.recordFailure>> } | { error: unknown }> | undefined
    let waitBarrierPassed = false
    try {
      cleanupResult = policy.cleanupExpired(at(15)).then((value) => ({ value }), (error) => ({ error }))
      await waitForAdvisoryWaiters(1)
      failureResult = policy.recordFailure('pg-cleanup-race', 'shared-source', at(15))
        .then((value) => ({ value }), (error) => ({ error }))
      await waitForAdvisoryWaiters(2)
      waitBarrierPassed = true
    } finally {
      releaseBlocker.resolve()
    }

    const [blocker, cleanup, failure] = await Promise.all([
      blockerResult,
      cleanupResult ?? Promise.resolve({ error: new Error('cleanup did not start') }),
      failureResult ?? Promise.resolve({ error: new Error('failure did not start') }),
    ])
    expect(waitBarrierPassed).toBe(true)
    expect(blocker.ok).toBe(true)
    expect('error' in cleanup).toBe(false)
    expect('error' in failure).toBe(false)
    if ('error' in cleanup || 'error' in failure) throw new Error('cleanup/failure raced with an error')
    expect([0, 2]).toContain(cleanup.value)
    expect(failure.value).toEqual({ kind: 'ALLOW' })
    expect(await policyRows('pg-cleanup-race')).toEqual(expect.arrayContaining([
      expect.objectContaining({ scope: 'account', failureCount: 1, windowStartedAt: at(15) }),
      expect.objectContaining({ scope: 'combo', failureCount: 1, windowStartedAt: at(15) }),
    ]))
  }, 30_000)

  it('A1: accepts a verified password after an unrelated account version increment', async () => {
    const account = await createLoginAccount(prisma, 'pg-version-race')
    const controlled = controlledPasswords([1])
    const auth = createIsolatedAuth(controlled.service)
    const login = auth.login(account.username, 'safe-password', { now: at(), ipAddress: '203.0.113.81', requestId: 'req-version-race' })
    await controlled.waitFor(1)
    await prisma.account.update({ where: { id: account.id }, data: { version: { increment: 1 } } })
    controlled.release(1)

    await expect(login).resolves.toMatchObject({ sessionToken: expect.any(String) })
    expect(controlled.verificationCount()).toBe(1)
    expect(await prisma.account.findUniqueOrThrow({ where: { id: account.id } })).toMatchObject({ version: 2 })
  })

  it('A2: does not issue a session from an old-password login racing password reset', async () => {
    const account = await createLoginAccount(prisma, 'pg-password-race', { password: 'old-password' })
    const controlled = controlledPasswords([1])
    const auth = createIsolatedAuth(controlled.service)
    const login = auth.login(account.username, 'old-password', { now: at(), ipAddress: '203.0.113.82', requestId: 'req-password-race' })
    await controlled.waitFor(1)
    const resetSession = await auth.changePassword(account.id, 'new-password-long-enough', {
      now: at(), ipAddress: '203.0.113.82', requestId: 'req-password-reset',
    })
    controlled.release(1)

    await expect(login).rejects.toMatchObject({ code: 'AUTH_STATE_CHANGED', status: 409 })
    expect(controlled.verificationCount()).toBe(1)
    expect(await prisma.session.count({ where: { accountId: account.id, revokedAt: null } })).toBe(1)
    expect(await prisma.session.findUniqueOrThrow({ where: { id: resetSession.sessionId } })).toMatchObject({ revokedAt: null })
  })

  it('A3: caps repeated login state changes at two verifications and records no credential failure', async () => {
    const account = await createLoginAccount(prisma, 'pg-repeated-state-race')
    const controlled = controlledPasswords([1, 2])
    const auth = createIsolatedAuth(controlled.service)
    const login = auth.login(account.username, 'safe-password', { now: at(), ipAddress: '203.0.113.83', requestId: 'req-state-race' })
    await controlled.waitFor(1)
    await prisma.account.update({ where: { id: account.id }, data: { lockedUntil: new Date(at().getTime() - 60_000) } })
    controlled.release(1)
    await controlled.waitFor(2)
    await prisma.account.update({ where: { id: account.id }, data: { lockedUntil: new Date(at().getTime() - 120_000) } })
    controlled.release(2)

    await expect(login).rejects.toMatchObject({ code: 'AUTHENTICATION_FAILED', status: 500 })
    expect(controlled.verificationCount()).toBe(2)
    expect(await prisma.session.count({ where: { accountId: account.id } })).toBe(0)
    expect((await prisma.account.findUniqueOrThrow({ where: { id: account.id } })).failedLoginCount).toBe(0)
    expect((await policyRows(account.username)).find((row) => row.scope === 'account')?.failureCount).toBe(0)
  }, 30_000)

  it('does not persist per-name login policy rows for a high-cardinality unknown-account spray', async () => {
    let verifications = 0
    const passwords = {
      verify: async () => { verifications += 1; return false },
      hash: async () => 'unused-hash',
    } as unknown as PasswordService
    const auth = createIsolatedAuth(passwords)
    const attempts = await Promise.allSettled(Array.from({ length: 40 }, (_, index) =>
      auth.login(`unknown-spray-${index}`, 'wrong-password', {
        now: at(), ipAddress: '203.0.113.90', requestId: `req-unknown-spray-${index}`,
      })))

    expect(attempts.filter((result) => result.status === 'rejected' && result.reason instanceof DomainError
      && result.reason.status === 401)).not.toHaveLength(0)
    expect(attempts.every((result) => result.status === 'rejected' && result.reason instanceof DomainError
      && [401, 503].includes(result.reason.status))).toBe(true)
    expect(verifications).toBeGreaterThan(0)
    expect(await prisma.loginPolicyState.count()).toBe(0)
  }, 30_000)

  it('keeps unknown-account dummy verification from consuming known-account login capacity', async () => {
    const account = await createLoginAccount(prisma, 'pg-capacity-isolation')
    const dummyEntered = deferred()
    const releaseDummy = deferred()
    let verificationCount = 0
    let knownEnteredResolve!: () => void
    const knownEntered = new Promise<void>((resolve) => { knownEnteredResolve = resolve })
    const passwords = {
      hash: async () => 'unused-hash',
      verify: async () => {
        verificationCount += 1
        if (verificationCount === 1) {
          dummyEntered.resolve()
          await releaseDummy.promise
          return false
        }
        knownEnteredResolve()
        return true
      },
    } as unknown as PasswordService
    const auth = createIsolatedAuth(passwords, new LoginCapacityService({ maxConcurrent: 1, maxWaiters: 1, maxWaitMs: 2_000 }))
    const unknown = auth.login('pg-capacity-missing-account', 'wrong-password', {
      now: at(), ipAddress: '203.0.113.94', requestId: 'req-capacity-unknown',
    })
    await dummyEntered.promise
    const known = auth.login(account.username, 'safe-password', {
      now: at(), ipAddress: '203.0.113.95', requestId: 'req-capacity-known',
    })
    const knownStartedBeforeDummyReleased = await Promise.race([
      knownEntered.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1_000)),
    ])
    releaseDummy.resolve()

    await expect(unknown).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS', status: 401 })
    await expect(known).resolves.toMatchObject({ sessionToken: expect.any(String) })
    expect(knownStartedBeforeDummyReleased).toBe(true)
    expect(await prisma.loginPolicyState.count({ where: { identifier: accountRef('pg-capacity-missing-account') } })).toBe(0)
  }, 30_000)

  it('keeps PostgreSQL login failure accounting correct when capacity is saturated', async () => {
    const wrongAccount = await createLoginAccount(prisma, 'pg-capacity-wrong')
    const queuedAccount = await createLoginAccount(prisma, 'pg-capacity-queued')
    const rejectedAccount = await createLoginAccount(prisma, 'pg-capacity-rejected')
    const controlled = controlledPasswords([1])
    const realCapacity = new LoginCapacityService({ maxConcurrent: 1, maxWaiters: 1, maxWaitMs: 2_000 })
    let capacityCalls = 0
    const waitForCall = new Map<number, ReturnType<typeof deferred>>()
    const capacity = {
      run: <T>(work: () => Promise<T>, signal?: AbortSignal) => {
        capacityCalls += 1
        waitForCall.get(capacityCalls)?.resolve()
        return realCapacity.run(work, signal)
      },
    } as LoginCapacityService
    waitForCall.set(2, deferred())
    waitForCall.set(3, deferred())
    const auth = createIsolatedAuth(controlled.service, capacity)
    const wrong = auth.login(wrongAccount.username, 'incorrect-password', {
      now: at(), ipAddress: '203.0.113.91', requestId: 'req-capacity-wrong',
    })
    await controlled.waitFor(1)
    const queued = auth.login(queuedAccount.username, 'safe-password', {
      now: at(), ipAddress: '203.0.113.92', requestId: 'req-capacity-queued',
    })
    await waitForCall.get(2)!.promise
    const rejected = auth.login(rejectedAccount.username, 'safe-password', {
      now: at(), ipAddress: '203.0.113.93', requestId: 'req-capacity-rejected',
    })
    await waitForCall.get(3)!.promise
    await expect(rejected).rejects.toMatchObject({ code: 'AUTHENTICATION_BUSY', status: 503 })
    controlled.release(1)

    await expect(wrong).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS', status: 401 })
    await expect(queued).resolves.toMatchObject({ sessionToken: expect.any(String) })
    await expect(auth.login(rejectedAccount.username, 'safe-password', {
      now: at(), ipAddress: '203.0.113.93', requestId: 'req-capacity-retry',
    })).resolves.toMatchObject({ sessionToken: expect.any(String) })

    expect((await policyRows(wrongAccount.username)).find((row) => row.scope === 'account')?.failureCount).toBe(1)
    expect(await prisma.loginPolicyState.count({ where: { identifier: accountRef(queuedAccount.username) } })).toBe(0)
    expect(await prisma.loginPolicyState.count({ where: { identifier: accountRef(rejectedAccount.username) } })).toBe(0)
    expect(await prisma.session.count({ where: { accountId: queuedAccount.id, revokedAt: null } })).toBe(1)
    expect(await prisma.session.count({ where: { accountId: rejectedAccount.id, revokedAt: null } })).toBe(1)
  }, 30_000)

  function createIsolatedAuth(passwords: PasswordService, capacity?: LoginCapacityService): AuthService {
    const sessions = new SessionService(prisma as unknown as PrismaService)
    const diagnostics = appHolder.app!.get(LoginDiagnosticsService)
    return new AuthService(
      prisma as unknown as PrismaService,
      passwords,
      sessions,
      new AuditService(),
      diagnostics,
      policy,
      capacity ?? new LoginCapacityService({ maxConcurrent: 2, maxWaiters: 8, maxWaitMs: 2_000 }),
    )
  }
})

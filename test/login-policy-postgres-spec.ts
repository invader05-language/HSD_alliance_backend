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

  it('persists the fifth wrong login and returns 429 with Retry-After over HTTP', async () => {
    const account = await createLoginAccount(prisma, 'pg-policy-http')
    const responses = []

    for (let attempt = 0; attempt < 5; attempt += 1) {
      responses.push(await appHolder.app!.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { 'x-forwarded-for': '203.0.113.41' },
        payload: { account: account.username, password: 'wrong-password' },
      }))
    }

    expect(responses.slice(0, 4).map((response) => response.statusCode)).toEqual([401, 401, 401, 401])
    const fifth = responses[4]
    expect(fifth.statusCode).toBe(429)
    expect(fifth.headers['retry-after']).toBe('60')
    expect(fifth.json()).toMatchObject({ code: 'LOGIN_RATE_LIMITED', retryAfterSeconds: 60 })
    const rows = await policyRows(account.username)
    expect(rows).toHaveLength(2)
    expect(rows.find((row) => row.scope === 'account')).toMatchObject({ failureCount: 5, cooldownUntil: null })
    expect(rows.find((row) => row.scope === 'combo')).toMatchObject({ failureCount: 5 })
    expect(rows.find((row) => row.scope === 'combo')!.cooldownUntil!.getTime()).toBeGreaterThan(Date.now())
    expect(await prisma.loginRateLimit.count()).toBe(0)
    expect((await prisma.account.findUniqueOrThrow({ where: { id: account.id } })).failedLoginCount).toBe(0)
  }, 30_000)

  it('serializes concurrent failures in PostgreSQL and keeps account totals across sources', async () => {
    const outcomes = await Promise.all(Array.from({ length: 20 }, (_, index) =>
      policy.recordFailure('pg-concurrent-account', `source-${index}`, at())))

    expect(outcomes.filter((result) => result.kind === 'ALLOW')).toHaveLength(19)
    expect(outcomes.filter((result) => result.kind === 'BLOCKED' && result.scope === 'account')).toHaveLength(1)
    const rows = await policyRows('pg-concurrent-account')
    const accountState = rows.find((row) => row.scope === 'account')!
    expect(accountState).toMatchObject({ failureCount: 20, cooldownUntil: at(5) })
    expect(rows.filter((row) => row.scope === 'combo')).toHaveLength(20)
    expect(rows.filter((row) => row.scope === 'combo').every((row) => row.failureCount === 1)).toBe(true)
    expect(await policy.check('pg-concurrent-account', 'new-source', at(1))).toMatchObject({
      kind: 'BLOCKED', scope: 'account', retryAfterSeconds: 240,
    })
  })

  it('expires a combo cooldown after 60 seconds and re-cools after another bad attempt in the same window', async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await policy.recordFailure('pg-combo-window', 'shared-source', at())
    }

    expect(await policy.check('pg-combo-window', 'shared-source', at(1))).toEqual({ kind: 'ALLOW' })
    expect(await policy.recordFailure('pg-combo-window', 'shared-source', at(1))).toMatchObject({
      kind: 'BLOCKED', scope: 'combo', retryAfterSeconds: 60,
    })
    expect(await policyRows('pg-combo-window')).toEqual(expect.arrayContaining([
      expect.objectContaining({ scope: 'combo', failureCount: 6, cooldownUntil: at(2) }),
    ]))
  })

  it('starts a new account observation window after the five-minute cooldown expires', async () => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await policy.recordFailure('pg-account-window', `source-${attempt}`, at())
    }

    expect(await policy.check('pg-account-window', 'new-source', at(5))).toEqual({ kind: 'ALLOW' })
    const refreshed = (await policyRows('pg-account-window')).find((row) => row.scope === 'account')!
    expect(refreshed).toMatchObject({ failureCount: 0, windowStartedAt: at(5), cooldownUntil: null })
    expect(await policy.recordFailure('pg-account-window', 'new-source', at(5))).toEqual({ kind: 'ALLOW' })
    expect((await policyRows('pg-account-window')).find((row) => row.scope === 'account')).toMatchObject({ failureCount: 1 })
  })

  it('keeps business failure counters isolated for accounts sharing the same source', async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await policy.recordFailure('pg-shared-ip-one', 'shared-source', at())
    }

    expect(await policy.check('pg-shared-ip-two', 'shared-source', at())).toEqual({ kind: 'ALLOW' })
    const firstRows = await policyRows('pg-shared-ip-one')
    const secondRows = await policyRows('pg-shared-ip-two')
    expect(firstRows.find((row) => row.scope === 'combo')?.failureCount).toBe(5)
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

  function createIsolatedAuth(passwords: PasswordService): AuthService {
    const sessions = new SessionService(prisma as unknown as PrismaService)
    const diagnostics = appHolder.app!.get(LoginDiagnosticsService)
    return new AuthService(
      prisma as unknown as PrismaService,
      passwords,
      sessions,
      new AuditService(),
      diagnostics,
      policy,
      new LoginCapacityService({ maxConcurrent: 2, maxWaiters: 8, maxWaitMs: 2_000 }),
    )
  }
})

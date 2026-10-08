import { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { AuditService } from '../src/audit/audit.service'
import { AuthService } from '../src/auth/auth.service'
import { PasswordService } from '../src/auth/password.service'
import { SessionService } from '../src/auth/session.service'
import { DomainError } from '../src/common/errors/domain-error'
import { PrismaService } from '../src/prisma/prisma.service'
import { personFixture, resetDatabase } from './helpers/database'

const testDatabaseUrl = process.env.TEST_DATABASE_URL

if (!testDatabaseUrl) {
  throw new Error('TEST_DATABASE_URL is required for authentication integration tests')
}

if (new URL(testDatabaseUrl).pathname !== '/hsd_test') {
  throw new Error('TEST_DATABASE_URL must target the hsd_test database')
}

process.env.DATABASE_URL = testDatabaseUrl

const contextAt = (now: Date, ipAddress = '127.0.0.1') => ({
  now,
  ipAddress,
  userAgent: 'Vitest',
  requestId: 'req-auth',
})

class PausingPasswordService extends PasswordService {
  private pauseVerification = false
  private verificationReached!: () => void
  private releaseVerification!: () => void
  private readonly verificationStarted = new Promise<void>((resolve) => { this.verificationReached = resolve })
  private readonly verificationReleased = new Promise<void>((resolve) => { this.releaseVerification = resolve })

  pauseNextVerification(): void {
    this.pauseVerification = true
  }

  waitForVerification(): Promise<void> {
    return this.verificationStarted
  }

  release(): void {
    this.releaseVerification()
  }

  override async verify(hash: string, password: string): Promise<boolean> {
    const verified = await super.verify(hash, password)
    if (this.pauseVerification) {
      this.pauseVerification = false
      this.verificationReached()
      await this.verificationReleased
    }
    return verified
  }
}

class VerificationBarrierPasswordService extends PasswordService {
  private reached = 0
  private allReached!: () => void
  private releaseAll!: () => void
  private readonly allVerificationsReached = new Promise<void>((resolve) => { this.allReached = resolve })
  private readonly verificationsReleased = new Promise<void>((resolve) => { this.releaseAll = resolve })

  constructor(private readonly expectedVerifications: number) {
    super()
  }

  waitUntilAllVerificationsStart(): Promise<void> {
    return this.allVerificationsReached
  }

  release(): void {
    this.releaseAll()
  }

  override async verify(hash: string, password: string): Promise<boolean> {
    this.reached += 1
    if (this.reached === this.expectedVerifications) this.allReached()
    await this.verificationsReleased
    return super.verify(hash, password)
  }
}

describe('authentication domain', () => {
  const prisma = new PrismaClient()
  const passwords = new PasswordService()
  const sessions = new SessionService(prisma as PrismaService)
  const auth = new AuthService(prisma as PrismaService, passwords, sessions, new AuditService())
  const now = new Date('2026-08-05T08:00:00.000Z')

  const createAccount = async (username: string, password = 'safe-password', options?: {
    status?: 'ENABLED' | 'DISABLED'
    mustChangePassword?: boolean
  }) => {
    const person = await prisma.person.create({ data: personFixture(`student-${username}`) })
    return prisma.account.create({
      data: {
        personId: person.id,
        username,
        passwordHash: await passwords.hash(password),
        status: options?.status ?? 'ENABLED',
        mustChangePassword: options?.mustChangePassword ?? false,
      },
    })
  }

  beforeAll(async () => prisma.$connect())
  beforeEach(async () => resetDatabase(prisma))
  afterAll(async () => prisma.$disconnect())

  it('creates a login session that persists only hashes of 32-byte raw credentials', async () => {
    await createAccount('member-1')

    const result = await auth.login('member-1', 'safe-password', contextAt(now))
    const stored = await prisma.session.findUniqueOrThrow({ where: { id: result.sessionId } })

    expect(Buffer.from(result.sessionToken, 'base64url')).toHaveLength(32)
    expect(Buffer.from(result.csrfToken, 'base64url')).toHaveLength(32)
    expect(stored.tokenHash).not.toBe(result.sessionToken)
    expect(stored.csrfTokenHash).not.toBe(result.csrfToken)
    expect(stored.ipHash).not.toBe('127.0.0.1')
    expect(result.expiresAt).toEqual(new Date('2026-08-06T08:00:00.000Z'))
  })

  it('uses a thirty-day session lifetime only when remember me is requested', async () => {
    await createAccount('member-remember')

    await expect(auth.login('member-remember', 'safe-password', contextAt(now), true)).resolves
      .toMatchObject({ expiresAt: new Date('2026-09-04T08:00:00.000Z') })
  })

  it('returns the same public credential failure for an unknown username and a wrong password', async () => {
    await createAccount('member-2')

    const [unknown, wrongPassword] = await Promise.allSettled([
      auth.login('unknown-member', 'safe-password', contextAt(now)),
      auth.login('member-2', 'wrong-password', contextAt(now)),
    ])

    expect(unknown).toMatchObject({ status: 'rejected', reason: { code: 'INVALID_CREDENTIALS', status: 401 } })
    expect(wrongPassword).toMatchObject({ status: 'rejected', reason: { code: 'INVALID_CREDENTIALS', status: 401 } })
  })

  it('does not create a post-change session from a password verified before the password changed', async () => {
    const account = await createAccount('member-password-race', 'old-password')
    const delayedPasswords = new PausingPasswordService()
    const delayedAuth = new AuthService(prisma as PrismaService, delayedPasswords, sessions, new AuditService())
    delayedPasswords.pauseNextVerification()

    const staleLogin = delayedAuth.login('member-password-race', 'old-password', contextAt(now))
    await delayedPasswords.waitForVerification()
    await delayedAuth.changePassword(account.id, 'new-password-long-enough', contextAt(now))
    delayedPasswords.release()

    await expect(staleLogin).rejects.toMatchObject({ code: 'AUTH_STATE_CHANGED', status: 409 })
    expect(await prisma.session.count({ where: { accountId: account.id, revokedAt: null } })).toBe(1)
  })

  it('accepts a verified password when an unrelated account version changes during verification', async () => {
    const account = await createAccount('member-version-race', 'safe-password')
    const delayedPasswords = new PausingPasswordService()
    const delayedAuth = new AuthService(prisma as PrismaService, delayedPasswords, sessions, new AuditService())
    delayedPasswords.pauseNextVerification()

    const login = delayedAuth.login('member-version-race', 'safe-password', contextAt(now))
    await delayedPasswords.waitForVerification()
    await prisma.account.update({ where: { id: account.id }, data: { version: { increment: 1 } } })
    delayedPasswords.release()

    await expect(login).resolves.toMatchObject({ sessionToken: expect.any(String) })
    expect(await prisma.account.findUniqueOrThrow({ where: { id: account.id } })).toMatchObject({ version: 2 })
  })

  it('does not clear a fifth-failure lock that is established before a verified login commits', async () => {
    const account = await createAccount('member-lock-race', 'safe-password')
    await prisma.account.update({ where: { id: account.id }, data: { failedLoginCount: 4 } })
    const delayedPasswords = new PausingPasswordService()
    const delayedAuth = new AuthService(prisma as PrismaService, delayedPasswords, sessions, new AuditService())
    delayedPasswords.pauseNextVerification()

    const staleSuccess = delayedAuth.login('member-lock-race', 'safe-password', contextAt(now))
    await delayedPasswords.waitForVerification()
    await expect(auth.login('member-lock-race', 'wrong-password', contextAt(now))).rejects
      .toMatchObject({ code: 'INVALID_CREDENTIALS' })
    delayedPasswords.release()

    await expect(staleSuccess).rejects.toMatchObject({ code: 'LOGIN_ACCOUNT_LOCKED' })
    expect(await prisma.account.findUniqueOrThrow({ where: { id: account.id } })).toMatchObject({
      failedLoginCount: 5,
      lockedUntil: new Date('2026-08-05T08:30:00.000Z'),
    })
    expect(await prisma.session.count({ where: { accountId: account.id } })).toBe(0)
  })

  it('does not count an old-password failure after the password is rotated', async () => {
    const account = await createAccount('member-failure-race', 'old-password')
    await prisma.account.update({ where: { id: account.id }, data: { failedLoginCount: 4 } })
    const delayedPasswords = new PausingPasswordService()
    const delayedAuth = new AuthService(prisma as PrismaService, delayedPasswords, sessions, new AuditService())
    delayedPasswords.pauseNextVerification()

    const staleFailure = delayedAuth.login('member-failure-race', 'wrong-password', contextAt(now))
    await delayedPasswords.waitForVerification()
    await delayedAuth.changePassword(account.id, 'new-password-long-enough', contextAt(now))
    delayedPasswords.release()

    await expect(staleFailure).rejects.toMatchObject({ code: 'AUTH_STATE_CHANGED', status: 409 })
    expect(await prisma.account.findUniqueOrThrow({ where: { id: account.id } })).toMatchObject({
      failedLoginCount: 0,
      lockedUntil: null,
    })
  })

  it('locks precisely on the fifth consecutive failed login for thirty minutes', async () => {
    const account = await createAccount('member-3')

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await expect(auth.login('member-3', 'wrong-password', contextAt(now))).rejects
        .toMatchObject({ code: 'INVALID_CREDENTIALS' })
      expect((await prisma.account.findUniqueOrThrow({ where: { id: account.id } })).failedLoginCount).toBe(attempt)
    }
    await expect(auth.login('member-3', 'wrong-password', contextAt(now))).rejects
      .toMatchObject({ code: 'INVALID_CREDENTIALS' })
    const locked = await prisma.account.findUniqueOrThrow({ where: { id: account.id } })
    expect(locked.lockedUntil).toEqual(new Date('2026-08-05T08:30:00.000Z'))
    await expect(auth.login('member-3', 'safe-password', contextAt(new Date('2026-08-05T08:29:59.999Z')))).rejects
      .toMatchObject({ code: 'LOGIN_ACCOUNT_LOCKED' })
  })

  it('does not reveal whether an invalid account exists when account lockout is applied', async () => {
    const account = await createAccount('member-private-lockout')
    let knownFailure: unknown
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await auth.login(account.username, 'wrong-password', contextAt(now))
      } catch (error) {
        knownFailure = error
      }
    }

    const unknownFailure = auth.login('unknown-private-lockout', 'wrong-password', contextAt(now))
    expect(knownFailure).toMatchObject({ code: 'INVALID_CREDENTIALS', status: 401 })
    await expect(unknownFailure).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS', status: 401 })
    expect(await prisma.account.findUniqueOrThrow({ where: { id: account.id } })).toMatchObject({
      failedLoginCount: 5,
      lockedUntil: new Date('2026-08-05T08:30:00.000Z'),
    })
  })

  it('rate limits invalid logins by server-derived IP across different account identifiers', async () => {
    let failure: unknown
    for (let attempt = 0; attempt < 11; attempt += 1) {
      try {
        await auth.login(`unknown-rate-limit-${attempt}`, 'wrong-password', contextAt(now))
      } catch (error) {
        failure = error
      }
    }

    expect(failure).toMatchObject({ code: 'LOGIN_RATE_LIMITED', status: 429 })
  })

  it('atomically reserves no more than ten concurrent failed login attempts for one IP', async () => {
    const barrier = new VerificationBarrierPasswordService(10)
    const concurrentAuth = new AuthService(prisma as PrismaService, barrier, sessions, new AuditService())
    const attempts = Array.from({ length: 20 }, (_, attempt) => concurrentAuth.login(
      `concurrent-rate-limit-${attempt}`,
      'wrong-password',
      contextAt(now),
    ))
    const results = Promise.allSettled(attempts)
    await barrier.waitUntilAllVerificationsStart()
    barrier.release()
    const settled = await results
    const failureCodes = settled.flatMap((result) =>
      result.status === 'rejected' && result.reason instanceof DomainError ? [result.reason.code] : [])

    expect(failureCodes.filter((code) => code === 'INVALID_CREDENTIALS')).toHaveLength(10)
    expect(failureCodes.filter((code) => code === 'LOGIN_RATE_LIMITED')).toHaveLength(10)
    expect(await prisma.loginRateLimit.findMany()).toEqual([
      expect.objectContaining({ failedLoginCount: 10 }),
    ])
  })

  it('isolates IP limits so one public network cannot block another', async () => {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await expect(auth.login(`rate-limit-ip-a-${attempt}`, 'wrong-password', contextAt(now, '198.51.100.10'))).rejects
        .toMatchObject({ code: 'INVALID_CREDENTIALS' })
    }

    await expect(auth.login('rate-limit-ip-a-over-limit', 'wrong-password', contextAt(now, '198.51.100.10'))).rejects
      .toMatchObject({ code: 'LOGIN_RATE_LIMITED' })
    await expect(auth.login('rate-limit-ip-b', 'wrong-password', contextAt(now, '198.51.100.11'))).rejects
      .toMatchObject({ code: 'INVALID_CREDENTIALS' })
  })

  it('releases an IP reservation after a successful password verification', async () => {
    const account = await createAccount('rate-limit-success')
    for (let attempt = 0; attempt < 9; attempt += 1) {
      await expect(auth.login(`rate-limit-failure-${attempt}`, 'wrong-password', contextAt(now))).rejects
        .toMatchObject({ code: 'INVALID_CREDENTIALS' })
    }

    await expect(auth.login(account.username, 'safe-password', contextAt(now))).resolves.toMatchObject({
      sessionToken: expect.any(String),
    })
    await expect(auth.login('rate-limit-last-slot', 'wrong-password', contextAt(now))).rejects
      .toMatchObject({ code: 'INVALID_CREDENTIALS' })
    await expect(auth.login('rate-limit-over-limit', 'wrong-password', contextAt(now))).rejects
      .toMatchObject({ code: 'LOGIN_RATE_LIMITED' })
  })

  it('does not lose failed attempts when five bad logins arrive concurrently', async () => {
    const account = await createAccount('member-3-concurrent')

    const results = await Promise.allSettled(Array.from({ length: 5 }, () => auth.login(
      'member-3-concurrent',
      'wrong-password',
      contextAt(now),
    )))

    expect(results).toEqual(Array.from({ length: 5 }, () => expect.objectContaining({
      status: 'rejected',
      reason: expect.objectContaining({ code: expect.stringMatching(/INVALID_CREDENTIALS|LOGIN_ACCOUNT_LOCKED/) }),
    })))

    expect(await prisma.account.findUniqueOrThrow({ where: { id: account.id } })).toMatchObject({
      failedLoginCount: 5,
      lockedUntil: new Date('2026-08-05T08:30:00.000Z'),
    })
  })

  it('returns a stable temporary-unavailable error when login transaction admission remains saturated', async () => {
    const account = await createAccount('member-transaction-saturated')
    let transactionAttempts = 0
    const saturatedPrisma = {
      loginRateLimit: { updateMany: async () => ({ count: 1 }) },
      account: { findUnique: async () => account },
      $queryRaw: async () => [{ windowStartedAt: now }],
      $transaction: async () => {
        transactionAttempts += 1
        throw { code: 'P2028', meta: { error: 'Unable to start a transaction in the given time.' } }
      },
    }
    const saturatedAuth = new AuthService(
      saturatedPrisma as unknown as PrismaService,
      passwords,
      sessions,
      new AuditService(),
    )

    await expect(saturatedAuth.login('member-transaction-saturated', 'wrong-password', contextAt(now)))
      .rejects.toMatchObject({ code: 'AUTHENTICATION_BUSY', status: 503 })
    expect(transactionAttempts).toBe(3)
  })

  it('never replays a transaction callback that has already started', async () => {
    const account = await createAccount('member-started-transaction')
    let transactionAttempts = 0
    const callbackStartedPrisma = {
      loginRateLimit: { updateMany: async () => ({ count: 1 }) },
      account: { findUnique: async () => account },
      $queryRaw: async () => [{ windowStartedAt: now }],
      $transaction: async (callback: (transaction: unknown) => Promise<unknown>) => {
        transactionAttempts += 1
        await callback({
          $queryRaw: async () => {
            throw { code: 'P2028', meta: { error: 'Unable to start a transaction in the given time.' } }
          },
        })
      },
    }
    const callbackStartedAuth = new AuthService(
      callbackStartedPrisma as unknown as PrismaService,
      passwords,
      sessions,
      new AuditService(),
    )

    await expect(callbackStartedAuth.login('member-started-transaction', 'wrong-password', contextAt(now)))
      .rejects.toMatchObject({ code: 'AUTHENTICATION_FAILED', status: 500 })
    expect(transactionAttempts).toBe(1)
  })

  it('allows a correct password after the lock expires and clears failed state', async () => {
    const account = await createAccount('member-4')
    await prisma.account.update({
      where: { id: account.id },
      data: { failedLoginCount: 5, lockedUntil: new Date('2026-08-05T08:30:00.000Z') },
    })

    const result = await auth.login('member-4', 'safe-password', contextAt(new Date('2026-08-05T08:30:00.000Z')))
    const updated = await prisma.account.findUniqueOrThrow({ where: { id: account.id } })

    expect(result.sessionToken).toEqual(expect.any(String))
    expect(updated).toMatchObject({ failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date('2026-08-05T08:30:00.000Z') })
  })

  it('denies a disabled account without creating a session', async () => {
    await createAccount('member-5', 'safe-password', { status: 'DISABLED' })

    await expect(auth.login('member-5', 'safe-password', contextAt(now))).rejects
      .toMatchObject({ code: 'ACCOUNT_DISABLED' })
    expect(await prisma.session.count()).toBe(0)
  })

  it('marks a session from an initial-password login as restricted', async () => {
    await createAccount('member-6', 'hsd1314', { mustChangePassword: true })

    await expect(auth.login('member-6', 'hsd1314', contextAt(now))).resolves
      .toMatchObject({ mustChangePassword: true })
  })

  it('revokes prior sessions before creating a successful replacement session', async () => {
    const account = await createAccount('member-7')
    const previous = await sessions.create(account, contextAt(new Date('2026-08-05T07:00:00.000Z')))

    const replacement = await auth.login('member-7', 'safe-password', contextAt(now))

    expect(await sessions.resolve(previous.sessionToken, now)).toBeNull()
    expect(await sessions.resolve(replacement.sessionToken, now)).toMatchObject({ account: { id: account.id } })
  })

  it('rejects revoked, expired, and disabled-account sessions during resolution', async () => {
    const account = await createAccount('member-8')
    const revoked = await sessions.create(account, contextAt(now))
    await sessions.revoke(revoked.sessionToken, now)
    expect(await sessions.resolve(revoked.sessionToken, now)).toBeNull()

    const expired = await sessions.create(account, contextAt(now))
    await prisma.session.update({ where: { id: expired.sessionId }, data: { expiresAt: new Date('2026-08-05T07:59:59.999Z') } })
    expect(await sessions.resolve(expired.sessionToken, now)).toBeNull()

    const disabled = await sessions.create(account, contextAt(now))
    await prisma.account.update({ where: { id: account.id }, data: { status: 'DISABLED' } })
    expect(await sessions.resolve(disabled.sessionToken, now)).toBeNull()
  })

  it('resolves only authoritative identity fields and never credentials or stored hashes', async () => {
    const account = await createAccount('member-resolve')
    const created = await sessions.create(account, contextAt(now))

    const resolved = await sessions.resolve(created.sessionToken, now)

    expect(resolved).toMatchObject({ account: { id: account.id, username: 'member-resolve', person: { id: account.personId } } })
    expect(JSON.stringify(resolved)).not.toContain(created.sessionToken)
    expect(JSON.stringify(resolved)).not.toContain(created.csrfToken)
    expect(JSON.stringify(resolved)).not.toContain('passwordHash')
  })

  it('validates only the correct CSRF token for an active session', async () => {
    const account = await createAccount('member-9')
    const activeNow = new Date()
    const created = await sessions.create(account, contextAt(activeNow))

    await expect(sessions.validateCsrfToken(created.sessionToken, created.csrfToken)).resolves.toBe(true)
    await expect(sessions.validateCsrfToken(created.sessionToken, 'incorrect')).resolves.toBe(false)
    await sessions.revoke(created.sessionToken, activeNow)
    await expect(sessions.validateCsrfToken(created.sessionToken, created.csrfToken)).resolves.toBe(false)

    const expired = await sessions.create(account, contextAt(now))
    await prisma.session.update({ where: { id: expired.sessionId }, data: { expiresAt: new Date(Date.now() - 1_000) } })
    await expect(sessions.validateCsrfToken(expired.sessionToken, expired.csrfToken)).resolves.toBe(false)
  })

  it('coalesces durable session activity writes within the activity interval', async () => {
    const account = await createAccount('member-session-activity')
    const created = await sessions.create(account, contextAt(now))
    const shortlyAfter = new Date(now.getTime() + 60_000)
    const afterInterval = new Date(now.getTime() + 6 * 60_000)

    await sessions.resolve(created.sessionToken, shortlyAfter)
    expect((await prisma.session.findUniqueOrThrow({ where: { id: created.sessionId } })).lastSeenAt).toEqual(now)
    await sessions.resolve(created.sessionToken, afterInterval)
    expect((await prisma.session.findUniqueOrThrow({ where: { id: created.sessionId } })).lastSeenAt).toEqual(afterInterval)
  })

  it('changes password by revoking every old session and auditing without credential material', async () => {
    const account = await createAccount('member-10', 'hsd1314', { mustChangePassword: true })
    const previous = await sessions.create(account, contextAt(new Date('2026-08-05T07:00:00.000Z')))
    const anotherPrevious = await sessions.create(account, contextAt(new Date('2026-08-05T07:30:00.000Z')))

    await expect(auth.changePassword(account.id, 'hsd1314', contextAt(now))).rejects
      .toMatchObject({ code: 'INITIAL_PASSWORD_NOT_ALLOWED' })
    const replacement = await auth.changePassword(account.id, 'new-safe-password', contextAt(now))
    const updated = await prisma.account.findUniqueOrThrow({ where: { id: account.id } })
    const auditEvent = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'password.changed' } })

    expect(updated).toMatchObject({ mustChangePassword: false, version: 2 })
    await expect(passwords.verify(updated.passwordHash, 'new-safe-password')).resolves.toBe(true)
    expect(await sessions.resolve(previous.sessionToken, now)).toBeNull()
    expect(await sessions.resolve(anotherPrevious.sessionToken, now)).toBeNull()
    expect(await sessions.resolve(replacement.sessionToken, now)).toMatchObject({ account: { mustChangePassword: false } })
    expect(JSON.stringify(auditEvent)).not.toContain('new-safe-password')
    expect(JSON.stringify(auditEvent)).not.toContain('$argon2')
  })

  it('revokes a single session through logout and every account session through logout all', async () => {
    const account = await createAccount('member-11')
    const first = await sessions.create(account, contextAt(now))
    const second = await sessions.create(account, contextAt(now))

    await auth.logout(first.sessionToken, contextAt(now))
    expect(await sessions.resolve(first.sessionToken, now)).toBeNull()
    expect(await sessions.resolve(second.sessionToken, now)).not.toBeNull()
    await auth.logoutAll(account.id, contextAt(now))
    expect(await sessions.resolve(second.sessionToken, now)).toBeNull()
  })
})

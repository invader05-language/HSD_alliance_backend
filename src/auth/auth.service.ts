import { createHash } from 'node:crypto'
import { Injectable, Optional } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import { AuditService } from '../audit/audit.service'
import { DomainError } from '../common/errors/domain-error'
import { PrismaService } from '../prisma/prisma.service'
import { PasswordService } from './password.service'
import { assertPasswordPolicy } from './password-policy'
import { AuthRequestContext, CreatedSession, SessionService } from './session.service'
import { LoginDiagnosticsService, type LoginDiagnosticOutcome } from './login-diagnostics.service'
import { LoginPolicyService, type LoginPolicyDecision } from './login-policy.service'
import { LoginCapacityService } from './login-capacity.service'

const LOGIN_LOCK_DURATION_MS = 30 * 60 * 1000
const LOGIN_IP_FAILURE_LIMIT = 10
const LOGIN_IP_WINDOW_MS = 15 * 60 * 1000
const DUMMY_PASSWORD_HASH = '$argon2id$v=19$m=65536,t=3,p=4$k9dOt7b9s6J0yDh2DSVQ1w$0VIq3p7Td3RkDyqXM8LwcqEhJoSWMoP0tExaBqit2tg'
const LOGIN_TRANSACTION_MAX_ATTEMPTS = 3
const LOGIN_VERIFICATION_MAX_ATTEMPTS = 2
const LOGIN_TRANSACTION_MAX_WAIT_MS = 10_000
const LOGIN_TRANSACTION_TIMEOUT_MS = 15_000

interface LoginSnapshot {
  id: string
  username: string
  passwordHash: string
  status: string
  mustChangePassword: boolean
  failedLoginCount: number
  lockedUntil: Date | null
  version: number
}

interface IpLoginReservation {
  ipHash: string
  windowStartedAt: Date
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly diagnostics: LoginDiagnosticsService = new LoginDiagnosticsService(),
    @Optional() private readonly policy?: LoginPolicyService,
    @Optional() private readonly capacity?: LoginCapacityService,
  ) {}

  async login(username: string, password: string, context: AuthRequestContext, rememberMe = false): Promise<CreatedSession> {
    let v2Enabled = false
    try {
      v2Enabled = this.useV2()
    } catch (error) {
      try {
        await this.diagnostics.record({
          startedAt: Date.now(), requestId: context.requestId, username, source: context.ipAddress,
          outcome: 'DATABASE_ERROR', reason: 'login_policy_configuration',
          httpStatus: error instanceof DomainError ? error.status : 503, verificationAttemptCount: 0,
        })
      } catch { /* diagnostics must not replace configuration failure */ }
      throw error
    }
    if (v2Enabled) return this.loginV2(username, password, context, rememberMe)
    const startedAt = Date.now()
    let reservation: IpLoginReservation | undefined
    let releaseReservationOnError = true
    let verificationAttemptCount = 0
    let diagnosticOutcome: LoginDiagnosticOutcome = 'INTERNAL_ERROR'
    let diagnosticReason = 'unhandled_error'
    let diagnosticStatus = 500
    let diagnosticLimitScope: string | undefined
    let diagnosticRetryAfter: number | undefined
    let failureOrigin: 'database' | 'verification' = 'database'
    try {
      reservation = await this.reserveIpLoginAttempt(context)
      for (let round = 1; round <= LOGIN_VERIFICATION_MAX_ATTEMPTS; round += 1) {
        const account = await this.prisma.account.findUnique({ where: { username } })
        if (!account) {
          verificationAttemptCount += 1
          failureOrigin = 'verification'
          await this.passwords.verify(DUMMY_PASSWORD_HASH, password)
          failureOrigin = 'database'
          releaseReservationOnError = false
          diagnosticOutcome = 'INVALID_CREDENTIALS'
          diagnosticReason = 'unknown_account'
          diagnosticStatus = 401
          return this.rejectInvalidLogin()
        }
        const snapshot: LoginSnapshot = account
        verificationAttemptCount += 1
        failureOrigin = 'verification'
        const verified = await this.passwords.verify(snapshot.passwordHash, password)
        failureOrigin = 'database'
        releaseReservationOnError = verified
        if (snapshot.status === 'DISABLED') {
          if (!verified) {
            diagnosticOutcome = 'INVALID_CREDENTIALS'
            diagnosticReason = 'invalid_password'
            diagnosticStatus = 401
            return this.rejectInvalidLogin()
          }
          diagnosticOutcome = 'ACCOUNT_DISABLED'
          diagnosticReason = 'account_disabled'
          diagnosticStatus = 403
          throw new DomainError('ACCOUNT_DISABLED', 'This account is disabled', 403)
        }
        if (snapshot.lockedUntil && snapshot.lockedUntil > context.now) {
          if (!verified) {
            diagnosticOutcome = 'INVALID_CREDENTIALS'
            diagnosticReason = 'invalid_password'
            diagnosticStatus = 401
            return this.rejectInvalidLogin()
          }
          diagnosticOutcome = 'ACCOUNT_LOCKED'
          diagnosticReason = 'account_locked'
          diagnosticStatus = 423
          throw new DomainError('LOGIN_ACCOUNT_LOCKED', 'This account is temporarily locked', 423)
        }
        const outcome = await this.completeLoginDecision(snapshot, verified, context, rememberMe)

        if (outcome.kind === 'RETRY') {
          if (round === LOGIN_VERIFICATION_MAX_ATTEMPTS) {
            diagnosticOutcome = 'DATABASE_ERROR'
            diagnosticReason = 'login_state_changed_repeatedly'
            diagnosticStatus = 500
            throw new DomainError('AUTHENTICATION_FAILED', 'Authentication could not be completed', 500)
          }
          continue
        }
        if (outcome.kind === 'CREDENTIAL_REPLACED') {
          diagnosticOutcome = 'AUTH_STATE_CHANGED'
          diagnosticReason = 'password_hash_changed'
          diagnosticStatus = 409
          throw new DomainError('AUTH_STATE_CHANGED', 'Authentication state changed; please try again', 409)
        }
        if (outcome.kind === 'INVALID') {
          diagnosticOutcome = 'INVALID_CREDENTIALS'
          diagnosticReason = verified ? 'invalid_login_state' : 'invalid_password'
          diagnosticStatus = 401
          return this.rejectInvalidLogin()
        }
        if (outcome.kind === 'DISABLED') {
          if (!verified) {
            diagnosticOutcome = 'INVALID_CREDENTIALS'
            diagnosticReason = 'invalid_password'
            diagnosticStatus = 401
            return this.rejectInvalidLogin()
          }
          diagnosticOutcome = 'ACCOUNT_DISABLED'
          diagnosticReason = 'account_disabled'
          diagnosticStatus = 403
          throw new DomainError('ACCOUNT_DISABLED', 'This account is disabled', 403)
        }
        if (outcome.kind === 'LOCKED') {
          if (!verified) {
            diagnosticOutcome = 'INVALID_CREDENTIALS'
            diagnosticReason = 'invalid_password'
            diagnosticStatus = 401
            return this.rejectInvalidLogin()
          }
          diagnosticOutcome = 'ACCOUNT_LOCKED'
          diagnosticReason = 'account_locked'
          diagnosticStatus = 423
          throw new DomainError('LOGIN_ACCOUNT_LOCKED', 'This account is temporarily locked', 423)
        }
        if (outcome.kind === 'SESSION') {
          try {
            await this.releaseIpLoginReservation(reservation, context.now)
          } catch {
            this.reportIpReservationCleanupFailure()
          }
          reservation = undefined
          diagnosticOutcome = 'SUCCESS'
          diagnosticReason = 'authenticated'
          diagnosticStatus = 201
          return outcome.session
        }
      }
      throw new DomainError('AUTHENTICATION_FAILED', 'Authentication could not be completed', 500)
    } catch (error) {
      if (reservation && releaseReservationOnError) {
        try {
          await this.releaseIpLoginReservation(reservation, context.now)
        } catch {
          this.reportIpReservationCleanupFailure()
        }
      }
      if (error instanceof DomainError) {
        diagnosticStatus = error.status
        if (error.code === 'LOGIN_RATE_LIMITED') {
          diagnosticOutcome = 'RATE_LIMITED'
          diagnosticReason = 'ip_rate_limit'
          diagnosticLimitScope = 'ip'
          diagnosticRetryAfter = (error as DomainError & { retryAfterSeconds?: number }).retryAfterSeconds
        } else if (error.code === 'AUTHENTICATION_BUSY') {
          diagnosticOutcome = 'CAPACITY_ERROR'
          diagnosticReason = 'transaction_capacity'
          diagnosticRetryAfter = 1
        } else if (error.code === 'AUTH_STATE_CHANGED') {
          diagnosticOutcome = 'AUTH_STATE_CHANGED'
          diagnosticReason = 'password_hash_changed'
        } else if (error.code === 'ACCOUNT_DISABLED') {
          diagnosticOutcome = 'ACCOUNT_DISABLED'
          diagnosticReason = 'account_disabled'
        } else if (error.code === 'LOGIN_ACCOUNT_LOCKED') {
          diagnosticOutcome = 'ACCOUNT_LOCKED'
          diagnosticReason = 'account_locked'
        } else if (error.status >= 500) {
          diagnosticOutcome = error.status === 503 ? 'CAPACITY_ERROR' : 'DATABASE_ERROR'
          diagnosticReason = error.status === 503 ? 'capacity_error' : 'database_error'
        }
      } else {
        diagnosticOutcome = failureOrigin === 'database' ? 'DATABASE_ERROR' : 'INTERNAL_ERROR'
        diagnosticReason = failureOrigin === 'database' ? 'database_error' : 'unexpected_error'
        diagnosticStatus = 500
        error = new DomainError('AUTHENTICATION_FAILED', 'Authentication could not be completed', 500, undefined, error)
      }
      throw error
    } finally {
      try {
        await this.diagnostics.record({
          startedAt,
          requestId: context.requestId,
          username,
          source: context.ipAddress,
          outcome: diagnosticOutcome,
          reason: diagnosticReason,
          httpStatus: diagnosticStatus,
          limitScope: diagnosticLimitScope,
          retryAfterSeconds: diagnosticRetryAfter,
          verificationAttemptCount,
        })
      } catch {
        // Diagnostics are best effort and must never change the authentication result.
      }
    }
  }

  private useV2(): boolean {
    if (this.policy) return this.policy.isV2Enabled()
    if (process.env.AUTH_LOGIN_POLICY === 'v2') {
      throw new DomainError('AUTH_LOGIN_POLICY_UNAVAILABLE', 'Login is temporarily unavailable. Please try again.', 503)
    }
    return false
  }

  private async loginV2(usernameInput: string, password: string, context: AuthRequestContext, rememberMe: boolean): Promise<CreatedSession> {
    const policy = this.policy!
    const username = usernameInput.trim()
    const source = context.ipAddress?.trim() || undefined
    const startedAt = Date.now()
    let verificationAttemptCount = 0
    let diagnosticOutcome: LoginDiagnosticOutcome = 'INTERNAL_ERROR'
    let diagnosticReason = 'unhandled_error'
    let diagnosticStatus = 500
    let diagnosticLimitScope: string | undefined
    let diagnosticRetryAfter: number | undefined
    let failureOrigin: 'database' | 'verification' = 'database'
    try {
      if (!this.capacity) throw new DomainError('AUTHENTICATION_BUSY', 'Authentication is temporarily busy. Please try again.', 503)
      for (let round = 1; round <= LOGIN_VERIFICATION_MAX_ATTEMPTS; round += 1) {
        const account = await this.prisma.account.findUnique({ where: { username } })
        if (account) {
          const preflight = await policy.check(username, source, context.now, account.lockedUntil)
          if (preflight.kind === 'BLOCKED') throw policyBlock(preflight)
        }
        failureOrigin = 'verification'
        const verifyInCapacity = account
          ? this.capacity.run.bind(this.capacity)
          : this.capacity.runUnknown.bind(this.capacity)
        const verified = await verifyInCapacity(async () => {
          verificationAttemptCount += 1
          return this.passwords.verify(account?.passwordHash ?? DUMMY_PASSWORD_HASH, password)
        })
        failureOrigin = 'database'
        if (!account) {
          diagnosticOutcome = 'INVALID_CREDENTIALS'
          diagnosticReason = 'unknown_account'
          diagnosticStatus = 401
          return this.rejectInvalidLogin()
        }
        if (!verified) {
          const failure = await policy.recordFailure(username, source, context.now, account.lockedUntil)
          if (failure.kind === 'BLOCKED') throw policyBlock(failure)
          diagnosticOutcome = 'INVALID_CREDENTIALS'
          diagnosticReason = 'invalid_password'
          diagnosticStatus = 401
          return this.rejectInvalidLogin()
        }
        if (account.status === 'DISABLED') throw new DomainError('ACCOUNT_DISABLED', 'This account is disabled', 403)
        const outcome = await this.completeLoginDecision(account, true, context, rememberMe, true)
        if (outcome.kind === 'RETRY') {
          if (round === LOGIN_VERIFICATION_MAX_ATTEMPTS) {
            throw new DomainError('AUTHENTICATION_FAILED', 'Authentication could not be completed', 500)
          }
          continue
        }
        if (outcome.kind === 'CREDENTIAL_REPLACED') throw new DomainError('AUTH_STATE_CHANGED', 'Authentication state changed; please try again', 409)
        if (outcome.kind === 'DISABLED') throw new DomainError('ACCOUNT_DISABLED', 'This account is disabled', 403)
        if (outcome.kind === 'LOCKED') throw policyBlock({
          kind: 'BLOCKED', scope: 'legacy',
          retryAfterSeconds: Math.max(0, Math.ceil(((account.lockedUntil?.getTime() ?? context.now.getTime()) - context.now.getTime()) / 1000)),
        })
        if (outcome.kind === 'SESSION') {
          diagnosticOutcome = 'SUCCESS'
          diagnosticReason = 'authenticated'
          diagnosticStatus = 201
          return outcome.session
        }
      }
      throw new DomainError('AUTHENTICATION_FAILED', 'Authentication could not be completed', 500)
    } catch (cause) {
      let error = cause
      if (error instanceof DomainError) {
        diagnosticStatus = error.status
        diagnosticRetryAfter = error.retryAfterSeconds
        if (error.code === 'LOGIN_RATE_LIMITED' || error.code === 'LOGIN_ACCOUNT_LOCKED') {
          diagnosticOutcome = 'RATE_LIMITED'
          diagnosticReason = 'login_policy_limit'
          diagnosticLimitScope = (error as DomainError & { limitScope?: string }).limitScope
        } else if (error.code === 'AUTHENTICATION_BUSY') {
          diagnosticOutcome = 'CAPACITY_ERROR'
          diagnosticReason = 'verification_capacity'
        } else if (error.code === 'AUTH_LOGIN_POLICY_UNAVAILABLE') {
          diagnosticOutcome = 'DATABASE_ERROR'
          diagnosticReason = 'login_policy_unavailable'
        } else if (error.code === 'INVALID_CREDENTIALS') {
          diagnosticOutcome = 'INVALID_CREDENTIALS'
          if (diagnosticReason !== 'unknown_account') diagnosticReason = 'invalid_password'
        } else if (error.code === 'ACCOUNT_DISABLED') {
          diagnosticOutcome = 'ACCOUNT_DISABLED'
          diagnosticReason = 'account_disabled'
        } else if (error.code === 'AUTH_STATE_CHANGED') {
          diagnosticOutcome = 'AUTH_STATE_CHANGED'
          diagnosticReason = 'password_hash_changed'
        } else if (error.status >= 500) {
          diagnosticOutcome = 'DATABASE_ERROR'
          diagnosticReason = 'database_error'
        }
      } else {
        diagnosticOutcome = failureOrigin === 'database' ? 'DATABASE_ERROR' : 'INTERNAL_ERROR'
        diagnosticReason = failureOrigin === 'database' ? 'database_error' : 'unexpected_error'
        error = new DomainError('AUTHENTICATION_FAILED', 'Authentication could not be completed', 500, undefined, error)
      }
      throw error
    } finally {
      try {
        await this.diagnostics.record({
          startedAt, requestId: context.requestId, username, source,
          outcome: diagnosticOutcome, reason: diagnosticReason, httpStatus: diagnosticStatus,
          limitScope: diagnosticLimitScope, retryAfterSeconds: diagnosticRetryAfter,
          verificationAttemptCount,
        })
      } catch { /* Diagnostics cannot alter the login result. */ }
    }
  }

  async changePassword(accountId: string, newPassword: string, context: AuthRequestContext, rememberMe = false): Promise<CreatedSession> {
    if (!context.requestId.trim()) {
      throw new DomainError('REQUEST_ID_REQUIRED', 'A password change requires a request ID', 400)
    }
    assertPasswordPolicy(newPassword)
    const passwordHash = await this.passwords.hash(newPassword)

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.account.findUnique({ where: { id: accountId } })
      if (!existing) throw new DomainError('ACCOUNT_NOT_FOUND', 'Account does not exist', 404)
      if (existing.status === 'DISABLED') throw new DomainError('ACCOUNT_DISABLED', 'This account is disabled', 403)
      const updated = await tx.account.update({
        where: { id: accountId },
        data: { passwordHash, mustChangePassword: false, failedLoginCount: 0, lockedUntil: null, version: { increment: 1 } },
      })
      if (this.useV2()) await this.policy!.clearAccount(existing.username, tx)
      await this.sessions.revokeAll(updated.id, context.now, tx)
      await this.audit.record(tx, {
        actorAccountId: updated.id,
        actorType: 'ACCOUNT',
        action: 'password.changed',
        targetType: 'account',
        targetId: updated.id,
        after: { accountId: updated.id, version: updated.version, mustChangePassword: false },
        requestId: context.requestId,
      })
      return this.sessions.create(updated, context, { rememberMe, transaction: tx })
    })
  }

  async logout(rawToken: string, context: AuthRequestContext): Promise<void> {
    await this.sessions.revoke(rawToken, context.now, context.sessionScope)
  }

  async logoutAll(accountId: string, context: AuthRequestContext): Promise<void> {
    await this.sessions.revokeAll(accountId, context.now)
  }

  private async reserveIpLoginAttempt(context: AuthRequestContext): Promise<IpLoginReservation | undefined> {
    if (!context.ipAddress) return undefined
    const ipHash = hashIpAddress(context.ipAddress)
    const windowCutoff = new Date(context.now.getTime() - LOGIN_IP_WINDOW_MS)
    const reservations = await this.prisma.$queryRaw<Array<{ windowStartedAt: Date }>>`
        INSERT INTO login_rate_limits (ip_hash, window_started_at, failed_login_count, updated_at)
        VALUES (${ipHash}, ${context.now}, 1, ${context.now})
        ON CONFLICT (ip_hash) DO UPDATE SET
          window_started_at = CASE
            WHEN login_rate_limits.window_started_at <= ${windowCutoff} THEN ${context.now}
            ELSE login_rate_limits.window_started_at
          END,
          failed_login_count = CASE
          WHEN login_rate_limits.window_started_at <= ${windowCutoff} THEN 1
          ELSE login_rate_limits.failed_login_count + 1
          END,
          updated_at = ${context.now}
        WHERE login_rate_limits.window_started_at <= ${windowCutoff}
          OR login_rate_limits.failed_login_count < ${LOGIN_IP_FAILURE_LIMIT}
        RETURNING window_started_at AS "windowStartedAt"
      `
    const reservation = reservations[0]
    if (!reservation) {
      let retryAfterSeconds: number | undefined
      try {
        const limited = await this.prisma.loginRateLimit.findUnique({
          where: { ipHash },
          select: { windowStartedAt: true },
        })
        if (limited) retryAfterSeconds = Math.max(0, Math.ceil((limited.windowStartedAt.getTime() + LOGIN_IP_WINDOW_MS - context.now.getTime()) / 1000))
      } catch {
        // The limit decision is already known; retry metadata is optional.
      }
      throw Object.assign(
        new DomainError('LOGIN_RATE_LIMITED', 'Too many login attempts. Please try again later.', 429),
        { retryAfterSeconds },
      )
    }
    return { ipHash, windowStartedAt: reservation.windowStartedAt }
  }

  private async releaseIpLoginReservation(reservation: IpLoginReservation | undefined, now: Date): Promise<void> {
    if (!reservation) return
    await this.prisma.loginRateLimit.updateMany({
      where: {
        ipHash: reservation.ipHash,
        windowStartedAt: reservation.windowStartedAt,
        failedLoginCount: { gt: 0 },
      },
      data: { failedLoginCount: { decrement: 1 }, updatedAt: now },
    })
  }

  private reportIpReservationCleanupFailure(): void {
    try {
      this.diagnostics.reportIpReservationCleanupFailure()
    } catch {
      // Monitoring must not change the authentication result.
    }
  }

  private rejectInvalidLogin(): never {
    throw new DomainError('INVALID_CREDENTIALS', 'Invalid username or password', 401)
  }

  private async completeKnownLogin(
    tx: Prisma.TransactionClient,
    snapshot: LoginSnapshot,
    verified: boolean,
    context: AuthRequestContext,
    rememberMe: boolean,
    v2 = false,
  ) {
    const accounts = await tx.$queryRaw<Array<LoginSnapshot>>`
        SELECT failed_login_count AS "failedLoginCount", locked_until AS "lockedUntil"
             , id, password_hash AS "passwordHash", status::text AS status
             , must_change_password AS "mustChangePassword", version
        FROM accounts
        WHERE id = ${snapshot.id}::uuid
        FOR UPDATE
      `
    const current = accounts[0]
    if (!current) return { kind: 'CREDENTIAL_REPLACED' as const }
    if (current.passwordHash !== snapshot.passwordHash) {
      return { kind: 'CREDENTIAL_REPLACED' as const }
    }
    if (current.status === 'DISABLED') return { kind: 'DISABLED' as const }
    if (!sameTime(current.lockedUntil, snapshot.lockedUntil)) return { kind: 'RETRY' as const }
    if (current.lockedUntil && current.lockedUntil > context.now) return { kind: 'LOCKED' as const }

    if (!verified && !v2) {
      const count = current.lockedUntil && current.lockedUntil <= context.now ? 1 : current.failedLoginCount + 1
      const locked = count >= 5
      await tx.account.update({
        where: { id: current.id },
        data: {
          failedLoginCount: count,
          lockedUntil: locked ? new Date(context.now.getTime() + LOGIN_LOCK_DURATION_MS) : null,
        },
      })
      return { kind: locked ? 'LOCKED' as const : 'INVALID' as const }
    }

    if (!verified) return { kind: 'INVALID' as const }
    const updated = await tx.account.update({
      where: { id: current.id },
      data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: context.now },
    })
    if (v2) await this.policy!.clearAccount(snapshot.username, tx)
    await this.sessions.revokeAll(updated.id, context.now, tx)
    return { kind: 'SESSION' as const, session: await this.sessions.create(updated, context, { rememberMe, transaction: tx }) }
  }

  private async completeLoginDecision(
    snapshot: LoginSnapshot,
    verified: boolean,
    context: AuthRequestContext,
    rememberMe: boolean,
    v2 = false,
  ) {
    for (let attempt = 1; attempt <= LOGIN_TRANSACTION_MAX_ATTEMPTS; attempt += 1) {
      let transactionStarted = false
      try {
        return await this.prisma.$transaction(
          (transaction) => {
            transactionStarted = true
            return this.completeKnownLogin(transaction, snapshot, verified, context, rememberMe, v2)
          },
          { maxWait: LOGIN_TRANSACTION_MAX_WAIT_MS, timeout: LOGIN_TRANSACTION_TIMEOUT_MS },
        )
      } catch (error) {
        if (transactionStarted || !isTransactionAdmissionTimeout(error)) throw error
        if (attempt === LOGIN_TRANSACTION_MAX_ATTEMPTS) {
          throw new DomainError(
            'AUTHENTICATION_BUSY',
            'Authentication is temporarily busy. Please try again.',
            503,
          )
        }
        await delay(attempt * 50)
      }
    }
    throw new DomainError('AUTHENTICATION_BUSY', 'Authentication is temporarily busy. Please try again.', 503)
  }
}

const policyBlock = (decision: Extract<LoginPolicyDecision, { kind: 'BLOCKED' }>): DomainError => {
  const combo = decision.scope === 'combo'
  const error = new DomainError(
    combo ? 'LOGIN_RATE_LIMITED' : 'LOGIN_ACCOUNT_LOCKED',
    combo ? 'Too many login attempts. Please try again later.' : 'This account is temporarily locked',
    combo ? 429 : 423,
  ) as DomainError & { limitScope?: string }
  error.retryAfterSeconds = decision.retryAfterSeconds
  error.limitScope = decision.scope
  return error
}

const sameTime = (left: Date | null, right: Date | null): boolean =>
  left === null ? right === null : right !== null && left.getTime() === right.getTime()

const isTransactionAdmissionTimeout = (error: unknown): boolean => {
  if (typeof error !== 'object' || error === null) return false
  const candidate = error as { code?: unknown; meta?: { error?: unknown } }
  return candidate.code === 'P2028'
    && candidate.meta?.error === 'Unable to start a transaction in the given time.'
}

const delay = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds))

const hashIpAddress = (ipAddress: string): string => createHash('sha256').update(ipAddress).digest('hex')

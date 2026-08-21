import { createHash } from 'node:crypto'
import { Injectable } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import { AuditService } from '../audit/audit.service'
import { DomainError } from '../common/errors/domain-error'
import { PrismaService } from '../prisma/prisma.service'
import { PasswordService } from './password.service'
import { AuthRequestContext, CreatedSession, SessionService } from './session.service'

const INITIAL_PASSWORD = 'hsd1314'
const LOGIN_LOCK_DURATION_MS = 30 * 60 * 1000
const LOGIN_IP_FAILURE_LIMIT = 10
const LOGIN_IP_WINDOW_MS = 15 * 60 * 1000
const DUMMY_PASSWORD_HASH = '$argon2id$v=19$m=65536,t=3,p=4$k9dOt7b9s6J0yDh2DSVQ1w$0VIq3p7Td3RkDyqXM8LwcqEhJoSWMoP0tExaBqit2tg'
const LOGIN_TRANSACTION_MAX_ATTEMPTS = 3
const LOGIN_TRANSACTION_MAX_WAIT_MS = 10_000
const LOGIN_TRANSACTION_TIMEOUT_MS = 15_000

interface LoginSnapshot {
  id: string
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
  ) {}

  async login(username: string, password: string, context: AuthRequestContext, rememberMe = false): Promise<CreatedSession> {
    let reservation = await this.reserveIpLoginAttempt(context)
    let releaseReservationOnError = true
    try {
      for (;;) {
        const account = await this.prisma.account.findUnique({ where: { username } })
        if (!account) {
          await this.passwords.verify(DUMMY_PASSWORD_HASH, password)
          releaseReservationOnError = false
          return this.rejectInvalidLogin()
        }
        const snapshot: LoginSnapshot = account
        const verified = await this.passwords.verify(snapshot.passwordHash, password)
        releaseReservationOnError = verified
        if (snapshot.status === 'DISABLED') {
          if (!verified) return this.rejectInvalidLogin()
          throw new DomainError('ACCOUNT_DISABLED', 'This account is disabled', 403)
        }
        if (snapshot.lockedUntil && snapshot.lockedUntil > context.now) {
          if (!verified) return this.rejectInvalidLogin()
          throw new DomainError('LOGIN_ACCOUNT_LOCKED', 'This account is temporarily locked', 423)
        }
        const outcome = await this.completeLoginDecision(snapshot, verified, context, rememberMe)

        if (outcome.kind === 'RETRY') continue
        if (outcome.kind === 'CREDENTIAL_REPLACED' || outcome.kind === 'INVALID') {
          return this.rejectInvalidLogin()
        }
        if (outcome.kind === 'DISABLED') {
          if (!verified) return this.rejectInvalidLogin()
          throw new DomainError('ACCOUNT_DISABLED', 'This account is disabled', 403)
        }
        if (outcome.kind === 'LOCKED') {
          if (!verified) return this.rejectInvalidLogin()
          throw new DomainError('LOGIN_ACCOUNT_LOCKED', 'This account is temporarily locked', 423)
        }
        if (outcome.kind === 'SESSION') {
          await this.releaseIpLoginReservation(reservation, context.now)
          reservation = undefined
          return outcome.session
        }
      }
    } catch (error) {
      if (reservation && releaseReservationOnError) {
        await this.releaseIpLoginReservation(reservation, context.now)
      }
      throw error
    }
  }

  async changePassword(accountId: string, newPassword: string, context: AuthRequestContext, rememberMe = false): Promise<CreatedSession> {
    if (!context.requestId.trim()) {
      throw new DomainError('REQUEST_ID_REQUIRED', 'A password change requires a request ID', 400)
    }
    if (!newPassword || newPassword === INITIAL_PASSWORD) {
      throw new DomainError('INITIAL_PASSWORD_NOT_ALLOWED', 'The initial password cannot be used as a new password', 422)
    }
    const passwordHash = await this.passwords.hash(newPassword)

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.account.findUnique({ where: { id: accountId } })
      if (!existing) throw new DomainError('ACCOUNT_NOT_FOUND', 'Account does not exist', 404)
      if (existing.status === 'DISABLED') throw new DomainError('ACCOUNT_DISABLED', 'This account is disabled', 403)
      const updated = await tx.account.update({
        where: { id: accountId },
        data: { passwordHash, mustChangePassword: false, failedLoginCount: 0, lockedUntil: null, version: { increment: 1 } },
      })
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
    await this.sessions.revoke(rawToken, context.now)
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
    if (!reservation) throw new DomainError('LOGIN_RATE_LIMITED', 'Too many login attempts. Please try again later.', 429)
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

  private rejectInvalidLogin(): never {
    throw new DomainError('INVALID_CREDENTIALS', 'Invalid username or password', 401)
  }

  private async completeKnownLogin(
    tx: Prisma.TransactionClient,
    snapshot: LoginSnapshot,
    verified: boolean,
    context: AuthRequestContext,
    rememberMe: boolean,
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
    if (!current) return { kind: 'INVALID' as const }
    if (current.passwordHash !== snapshot.passwordHash || current.version !== snapshot.version) {
      return { kind: 'CREDENTIAL_REPLACED' as const }
    }
    if (current.status === 'DISABLED') return { kind: 'DISABLED' as const }
    if (!sameTime(current.lockedUntil, snapshot.lockedUntil)) return { kind: 'RETRY' as const }
    if (current.lockedUntil && current.lockedUntil > context.now) return { kind: 'LOCKED' as const }

    if (!verified) {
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

    const updated = await tx.account.update({
      where: { id: current.id },
      data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: context.now },
    })
    await this.sessions.revokeAll(updated.id, context.now, tx)
    return { kind: 'SESSION' as const, session: await this.sessions.create(updated, context, { rememberMe, transaction: tx }) }
  }

  private async completeLoginDecision(
    snapshot: LoginSnapshot,
    verified: boolean,
    context: AuthRequestContext,
    rememberMe: boolean,
  ) {
    for (let attempt = 1; attempt <= LOGIN_TRANSACTION_MAX_ATTEMPTS; attempt += 1) {
      let transactionStarted = false
      try {
        return await this.prisma.$transaction(
          (transaction) => {
            transactionStarted = true
            return this.completeKnownLogin(transaction, snapshot, verified, context, rememberMe)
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

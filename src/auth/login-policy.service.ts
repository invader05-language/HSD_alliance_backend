import { createHmac } from 'node:crypto'
import { Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { Prisma } from '@prisma/client'
import { DomainError } from '../common/errors/domain-error'
import { PrismaService } from '../prisma/prisma.service'

type Scope = 'account' | 'combo'
export type LoginPolicyDecision = { kind: 'ALLOW' } | {
  kind: 'BLOCKED'
  scope: Scope | 'legacy'
  retryAfterSeconds: number
}

export interface LoginPolicyRow {
  windowStartedAt: Date
  failureCount: number
  cooldownUntil: Date | null
  sourceRef: string
}

interface LockedRows { account: LoginPolicyRow; combo: LoginPolicyRow }
type SaveRow = (scope: Scope, row: LoginPolicyRow) => Promise<void>

export interface LoginPolicyStateStore {
  withLockedStates<T>(accountRef: string, sourceRef: string, now: Date, action: (rows: LockedRows, save: SaveRow) => Promise<T>): Promise<T>
  clearAccount(accountRef: string, transaction?: Prisma.TransactionClient): Promise<void>
  cleanupExpired(now: Date): Promise<number>
}

const WINDOW_MS = 15 * 60 * 1000
const COMBO_FAILURE_LIMIT = 10
const ACCOUNT_FAILURE_LIMIT = 30
const COMBO_COOLDOWN_MS = 30 * 1000
const ACCOUNT_COOLDOWN_MS = 60 * 1000
const unavailable = () => Object.assign(
  new DomainError('AUTH_LOGIN_POLICY_UNAVAILABLE', 'Login is temporarily unavailable. Please try again.', 503),
  { retryAfterSeconds: 1 },
)

@Injectable()
export class LoginPolicyService {
  constructor(private readonly store: LoginPolicyStateStore, private readonly config: ConfigService) {}

  isV2Enabled(): boolean {
    const mode = this.config.get<string>('AUTH_LOGIN_POLICY') ?? 'v1'
    if (mode !== 'v1' && mode !== 'v2') throw unavailable()
    if (mode === 'v2' && (this.config.get<string>('LOGIN_POLICY_ACCOUNT_HMAC_KEY_PREVIOUS') || this.config.get<string>('LOGIN_POLICY_SOURCE_HMAC_KEY_PREVIOUS'))) {
      throw unavailable()
    }
    return mode === 'v2'
  }

  async check(account: string, source: string | undefined, now: Date, legacyLockedUntil?: Date | null): Promise<LoginPolicyDecision> {
    if (!this.isV2Enabled()) return { kind: 'ALLOW' }
    const refs = this.references(account, source)
    try {
      return await this.store.withLockedStates(refs.accountRef, refs.sourceRef, now, async (rows, save) => {
        for (const scope of ['account', 'combo'] as const) {
          const normalized = resetExpiredState(rows[scope], now)
          if (normalized !== rows[scope]) {
            rows[scope] = normalized
            await save(scope, normalized)
          }
        }
        return this.currentBlock(rows, now, legacyLockedUntil) ?? { kind: 'ALLOW' }
      })
    } catch { throw unavailable() }
  }

  async recordFailure(account: string, source: string | undefined, now: Date, legacyLockedUntil?: Date | null): Promise<LoginPolicyDecision> {
    if (!this.isV2Enabled()) return { kind: 'ALLOW' }
    const refs = this.references(account, source)
    try {
      return await this.store.withLockedStates(refs.accountRef, refs.sourceRef, now, async (rows, save) => {
        const priorBlock = this.currentBlock(rows, now, legacyLockedUntil)
        if (priorBlock) return priorBlock
        const accountRow = nextFailure(rows.account, now, ACCOUNT_FAILURE_LIMIT, ACCOUNT_COOLDOWN_MS)
        const comboRow = nextFailure(rows.combo, now, COMBO_FAILURE_LIMIT, COMBO_COOLDOWN_MS)
        await save('account', accountRow)
        await save('combo', comboRow)
        return this.currentBlock({ account: accountRow, combo: comboRow }, now) ?? { kind: 'ALLOW' }
      })
    } catch { throw unavailable() }
  }

  async clearAccount(account: string, transaction?: Prisma.TransactionClient): Promise<void> {
    if (!this.isV2Enabled()) return
    const { accountRef } = this.references(account, undefined)
    try { await this.store.clearAccount(accountRef, transaction) } catch { throw unavailable() }
  }

  async cleanupExpired(now: Date): Promise<number> {
    if (!this.isV2Enabled()) return 0
    try { return await this.store.cleanupExpired(now) } catch { throw unavailable() }
  }

  private references(account: string, source: string | undefined): { accountRef: string; sourceRef: string } {
    const accountKey = this.config.get<string>('LOGIN_POLICY_ACCOUNT_HMAC_KEY')
    const sourceKey = this.config.get<string>('LOGIN_POLICY_SOURCE_HMAC_KEY')
    if (!accountKey || !sourceKey || Buffer.byteLength(accountKey) < 32 || Buffer.byteLength(sourceKey) < 32) throw unavailable()
    return {
      accountRef: createHmac('sha256', accountKey).update('login-policy-account-v2\0').update(account.trim()).digest('hex'),
      sourceRef: createHmac('sha256', sourceKey).update('login-policy-source-v2\0').update(source?.trim() || 'unknown').digest('hex'),
    }
  }

  private currentBlock(rows: LockedRows, now: Date, legacyLockedUntil?: Date | null): LoginPolicyDecision | null {
    const active = (scope: Scope): LoginPolicyDecision | null => {
      const until = rows[scope].cooldownUntil
      return until && until > now ? blocked(scope, until, now) : null
    }
    return active('account') ?? active('combo') ??
      (legacyLockedUntil && legacyLockedUntil > now ? blocked('legacy', legacyLockedUntil, now) : null)
  }
}

const blocked = (scope: Scope | 'legacy', until: Date, now: Date): LoginPolicyDecision => ({
  kind: 'BLOCKED', scope, retryAfterSeconds: Math.ceil((until.getTime() - now.getTime()) / 1000),
})

const resetExpiredState = (row: LoginPolicyRow, now: Date): LoginPolicyRow => {
  const activeCooldown = row.cooldownUntil !== null && row.cooldownUntil > now
  const expiredCooldown = row.cooldownUntil !== null && row.cooldownUntil <= now
  const expiredWindow = row.windowStartedAt.getTime() + WINDOW_MS <= now.getTime()
  if (expiredCooldown || (expiredWindow && !activeCooldown)) {
    return { ...row, windowStartedAt: now, failureCount: 0, cooldownUntil: null }
  }
  return row
}

const nextFailure = (row: LoginPolicyRow, now: Date, limit: number, cooldownMs: number): LoginPolicyRow => {
  const current = resetExpiredState(row, now)
  const failureCount = current.failureCount + 1
  return {
    ...current,
    windowStartedAt: current.failureCount === 0 ? now : current.windowStartedAt,
    failureCount,
    cooldownUntil: failureCount >= limit ? new Date(now.getTime() + cooldownMs) : null,
  }
}

// Every source for an account takes the same advisory lock. Rows are then locked
// in account -> combo order; clearAccount takes the advisory lock too.
@Injectable()
export class PrismaLoginPolicyStateStore implements LoginPolicyStateStore {
  constructor(private readonly prisma: PrismaService) {}

  async withLockedStates<T>(accountRef: string, sourceRef: string, now: Date, action: (rows: LockedRows, save: SaveRow) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${accountRef}, 0)) IS NULL AS locked`
      await tx.$executeRaw`
        INSERT INTO login_policy_states (scope, identifier, source_ref, window_started_at, failure_count, expires_at, updated_at)
        VALUES ('account', ${accountRef}, '', ${now}, 0, ${new Date(now.getTime() + WINDOW_MS)}, ${now})
        ON CONFLICT (scope, identifier, source_ref) DO NOTHING`
      await tx.$executeRaw`
        INSERT INTO login_policy_states (scope, identifier, source_ref, window_started_at, failure_count, expires_at, updated_at)
        VALUES ('combo', ${accountRef}, ${sourceRef}, ${now}, 0, ${new Date(now.getTime() + WINDOW_MS)}, ${now})
        ON CONFLICT (scope, identifier, source_ref) DO NOTHING`
      const accountRows = await tx.$queryRaw<LoginPolicyRow[]>`
        SELECT window_started_at AS "windowStartedAt", failure_count AS "failureCount",
          cooldown_until AS "cooldownUntil", source_ref AS "sourceRef"
        FROM login_policy_states WHERE scope = 'account' AND identifier = ${accountRef} AND source_ref = '' FOR UPDATE`
      const comboRows = await tx.$queryRaw<LoginPolicyRow[]>`
        SELECT window_started_at AS "windowStartedAt", failure_count AS "failureCount",
          cooldown_until AS "cooldownUntil", source_ref AS "sourceRef"
        FROM login_policy_states WHERE scope = 'combo' AND identifier = ${accountRef} AND source_ref = ${sourceRef} FOR UPDATE`
      if (!accountRows[0] || !comboRows[0]) throw unavailable()
      const save: SaveRow = async (scope, row) => {
        const expiry = new Date(Math.max(row.windowStartedAt.getTime() + WINDOW_MS, row.cooldownUntil?.getTime() ?? 0))
        await tx.$executeRaw`
          UPDATE login_policy_states SET window_started_at = ${row.windowStartedAt}, failure_count = ${row.failureCount},
            cooldown_until = ${row.cooldownUntil}, expires_at = ${expiry}, updated_at = ${now}
          WHERE scope = ${scope} AND identifier = ${accountRef} AND source_ref = ${scope === 'account' ? '' : sourceRef}`
      }
      return action({ account: accountRows[0], combo: comboRows[0] }, save)
    }, { maxWait: 2_000, timeout: 10_000 })
  }

  async clearAccount(accountRef: string, transaction?: Prisma.TransactionClient): Promise<void> {
    const clear = async (tx: Prisma.TransactionClient) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${accountRef}, 0)) IS NULL AS locked`
      await tx.$executeRaw`DELETE FROM login_policy_states WHERE identifier = ${accountRef}`
    }
    if (transaction) await clear(transaction)
    else await this.prisma.$transaction(clear, { maxWait: 2_000, timeout: 10_000 })
  }

  async cleanupExpired(now: Date): Promise<number> {
    const candidates = await this.prisma.$queryRaw<Array<{ identifier: string }>>`
      SELECT DISTINCT identifier FROM login_policy_states
      WHERE expires_at <= ${now} ORDER BY identifier LIMIT 100`
    if (candidates.length === 0) return 0
    const identifiers = candidates.map((row) => row.identifier)
    return this.prisma.$transaction(async (tx) => {
      // Match login/reset lock ordering so cleanup cannot remove a row in use.
      for (const identifier of identifiers) {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${identifier}, 0)) IS NULL AS locked`
      }
      return tx.$executeRaw`
        DELETE FROM login_policy_states
        WHERE expires_at <= ${now} AND identifier IN (${Prisma.join(identifiers)})`
    }, { maxWait: 2_000, timeout: 10_000 })
  }
}

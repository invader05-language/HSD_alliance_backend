import { describe, expect, it } from 'vitest'
import { ConfigService } from '@nestjs/config'
import { LoginPolicyService, type LoginPolicyRow, type LoginPolicyStateStore } from '../src/auth/login-policy.service'

const key = '0123456789abcdef0123456789abcdef'
const at = (minute: number, seconds = 0) => new Date(Date.UTC(2026, 9, 7, 0, minute, seconds))

class MemoryStore implements LoginPolicyStateStore {
  readonly states = new Map<string, LoginPolicyRow>()
  private tail = Promise.resolve()
  fail = false

  async withLockedStates<T>(accountRef: string, sourceRef: string, now: Date, action: (rows: { account: LoginPolicyRow; combo: LoginPolicyRow }, save: (scope: 'account' | 'combo', row: LoginPolicyRow) => Promise<void>) => Promise<T>): Promise<T> {
    const previous = this.tail
    let release!: () => void
    this.tail = new Promise<void>((resolve) => { release = resolve })
    await previous
    try {
      if (this.fail) throw new Error('db unavailable')
      const accountKey = `account:${accountRef}:`
      const comboKey = `combo:${accountRef}:${sourceRef}`
      const blank = (source: string): LoginPolicyRow => ({ windowStartedAt: now, failureCount: 0, cooldownUntil: null, sourceRef: source })
      const account = { ...(this.states.get(accountKey) ?? blank('')) }
      const combo = { ...(this.states.get(comboKey) ?? blank(sourceRef)) }
      const result = await action({ account, combo }, async (scope, row) => {
        this.states.set(scope === 'account' ? accountKey : comboKey, { ...row })
      })
      return result
    } finally { release() }
  }

  async clearAccount(accountRef: string): Promise<void> {
    if (this.fail) throw new Error('db unavailable')
    for (const key of this.states.keys()) if (key.includes(`:${accountRef}:`)) this.states.delete(key)
  }

  async cleanupExpired(now: Date): Promise<number> {
    let removed = 0
    for (const [key, row] of this.states) {
      const expiry = Math.max(row.windowStartedAt.getTime() + 15 * 60 * 1000, row.cooldownUntil?.getTime() ?? 0)
      if (expiry <= now.getTime()) { this.states.delete(key); removed += 1 }
    }
    return removed
  }
}

const policy = (store = new MemoryStore(), mode = 'v2') => ({
  store,
  service: new LoginPolicyService(store, new ConfigService({
    AUTH_LOGIN_POLICY: mode,
    LOGIN_POLICY_ACCOUNT_HMAC_KEY: key,
    LOGIN_POLICY_SOURCE_HMAC_KEY: `${key}-source`,
  })),
})

describe('login policy v2', () => {
  it('L1: trims only account identifiers and preserves case and leading zeros', async () => {
    const { service, store } = policy()
    await service.recordFailure('  001AbC  ', '203.0.113.1', at(0))
    await service.recordFailure('001AbC', '203.0.113.1', at(0))
    await service.recordFailure('001abc', '203.0.113.1', at(0))
    expect([...store.states.values()].filter((row) => row.sourceRef === '').map((row) => row.failureCount).sort()).toEqual([1, 2])
    expect(JSON.stringify([...store.states])).not.toContain('001AbC')
    expect(JSON.stringify([...store.states])).not.toContain('203.0.113.1')
  })

  it('normalizes blank and missing sources to the same HMAC reference', async () => {
    const { service, store } = policy()
    await service.recordFailure('one', undefined, at(0))
    await service.recordFailure('one', '   ', at(0))
    expect([...store.states.values()].filter((row) => row.sourceRef !== '')).toHaveLength(1)
    expect([...store.states.values()].find((row) => row.sourceRef !== '')?.failureCount).toBe(2)
  })

  it('fails closed when unsupported key rotation is configured instead of allowing a bypass', async () => {
    const rotating = new LoginPolicyService(new MemoryStore(), new ConfigService({
      AUTH_LOGIN_POLICY: 'v2',
      LOGIN_POLICY_ACCOUNT_HMAC_KEY: key,
      LOGIN_POLICY_SOURCE_HMAC_KEY: `${key}-source`,
      LOGIN_POLICY_ACCOUNT_HMAC_KEY_PREVIOUS: `${key}-previous`,
    }))
    await expect(rotating.check('one', 'ip', at(0))).rejects.toMatchObject({ code: 'AUTH_LOGIN_POLICY_UNAVAILABLE', status: 503 })
  })

  it('L2: a combo cooldown isolates only that account and source', async () => {
    const { service } = policy()
    for (let i = 0; i < 9; i++) expect(await service.recordFailure('one', 'ip-a', at(0))).toEqual({ kind: 'ALLOW' })
    expect(await service.recordFailure('one', 'ip-a', at(0))).toMatchObject({ kind: 'BLOCKED', scope: 'combo', retryAfterSeconds: 30 })
    expect(await service.check('one', 'ip-a', at(0, 1))).toMatchObject({ kind: 'BLOCKED', scope: 'combo' })
    expect(await service.check('one', 'ip-b', at(0, 1))).toEqual({ kind: 'ALLOW' })
    expect(await service.check('two', 'ip-a', at(0, 1))).toEqual({ kind: 'ALLOW' })
    expect(await service.check('one', 'ip-a', at(1))).toEqual({ kind: 'ALLOW' })
  })

  it('allows nine failures for one combo and cools the tenth for thirty seconds', async () => {
    const { service } = policy()
    for (let i = 0; i < 9; i++) {
      expect(await service.recordFailure('one', 'ip-a', at(0))).toEqual({ kind: 'ALLOW' })
    }
    expect(await service.recordFailure('one', 'ip-a', at(0))).toEqual({
      kind: 'BLOCKED', scope: 'combo', retryAfterSeconds: 30,
    })
    expect(await service.check('two', 'ip-a', at(0, 1))).toEqual({ kind: 'ALLOW' })
  })

  it('resets an expired combo on recordFailure without clearing the account total', async () => {
    const { service, store } = policy()
    for (let i = 0; i < 10; i++) await service.recordFailure('one', 'ip-a', at(0))

    // Do not call check first: an in-flight verification can record directly.
    expect(await service.recordFailure('one', 'ip-a', at(0, 30))).toEqual({ kind: 'ALLOW' })
    const rows = [...store.states.values()]
    expect(rows.find((row) => row.sourceRef !== '')?.failureCount).toBe(1)
    expect(rows.find((row) => row.sourceRef === '')?.failureCount).toBe(11)
  })

  it('blocks the thirtieth failure across sources for sixty seconds', async () => {
    const { service } = policy()
    for (let i = 0; i < 29; i++) {
      expect(await service.recordFailure('one', `ip-${i}`, at(0))).toEqual({ kind: 'ALLOW' })
    }
    expect(await service.recordFailure('one', 'ip-29', at(0))).toEqual({
      kind: 'BLOCKED', scope: 'account', retryAfterSeconds: 60,
    })
    expect(await service.check('one', 'another-ip', at(0, 59))).toMatchObject({
      kind: 'BLOCKED', scope: 'account', retryAfterSeconds: 1,
    })
    expect(await service.check('one', 'another-ip', at(1))).toEqual({ kind: 'ALLOW' })
  })

  it('uses account cooldown when one combo reaches its third round of ten failures', async () => {
    const { service, store } = policy()
    let last: Awaited<ReturnType<typeof service.recordFailure>> | undefined
    for (let round = 0; round < 3; round += 1) {
      const now = at(0, round * 30)
      for (let attempt = 0; attempt < 10; attempt += 1) {
        last = await service.recordFailure('one', 'same-source', now)
      }
      if (round < 2) expect(last).toMatchObject({ kind: 'BLOCKED', scope: 'combo', retryAfterSeconds: 30 })
    }

    expect(last).toEqual({ kind: 'BLOCKED', scope: 'account', retryAfterSeconds: 60 })
    expect([...store.states.values()].find((row) => row.sourceRef === '')).toMatchObject({
      failureCount: 30, cooldownUntil: at(2),
    })
  })

  it('keeps an active combo cooldown at the fifteen-minute window boundary', async () => {
    const { service } = policy()
    for (let i = 0; i < 9; i++) {
      expect(await service.recordFailure('one', 'ip-a', at(0))).toEqual({ kind: 'ALLOW' })
    }
    await service.recordFailure('one', 'ip-a', at(14, 59))
    expect(await service.check('one', 'ip-a', at(15))).toEqual({
      kind: 'BLOCKED', scope: 'combo', retryAfterSeconds: 29,
    })
    expect(await service.recordFailure('one', 'ip-a', at(15, 29))).toEqual({ kind: 'ALLOW' })
  })

  it('L3: thirty failures across sources cause a sixty second account cooldown', async () => {
    const { service } = policy()
    for (let i = 0; i < 29; i++) await service.recordFailure('one', `ip-${i}`, at(0))
    expect(await service.recordFailure('one', 'ip-29', at(0))).toMatchObject({ kind: 'BLOCKED', scope: 'account', retryAfterSeconds: 60 })
    expect(await service.check('one', 'new-ip', at(0, 59))).toMatchObject({ kind: 'BLOCKED', scope: 'account' })
    expect(await service.check('two', 'ip-29', at(0, 59))).toEqual({ kind: 'ALLOW' })
    expect(await service.check('one', 'new-ip', at(1))).toEqual({ kind: 'ALLOW' })
  })

  it('starts a fresh account observation window when account cooldown expires', async () => {
    const { service, store } = policy()
    for (let i = 0; i < 30; i++) await service.recordFailure('one', `ip-${i}`, at(0))
    expect(await service.check('one', 'new-ip', at(1))).toEqual({ kind: 'ALLOW' })
    const accountAfterExpiry = [...store.states.values()].find((row) => row.sourceRef === '')!
    expect(accountAfterExpiry.failureCount).toBe(0)
    expect(accountAfterExpiry.windowStartedAt).toEqual(at(1))
    expect(await service.recordFailure('one', 'new-ip', at(1))).toEqual({ kind: 'ALLOW' })
  })

  it('L4: blocked attempts do not increase counts or extend cooldowns', async () => {
    const { service, store } = policy()
    for (let i = 0; i < 10; i++) await service.recordFailure('one', 'ip', at(0))
    const before = JSON.stringify([...store.states])
    expect(await service.recordFailure('one', 'ip', at(0, 29))).toMatchObject({ kind: 'BLOCKED', retryAfterSeconds: 1 })
    expect(JSON.stringify([...store.states])).toBe(before)
  })

  it('clears combo failures when cooldown expires but retains the account total', async () => {
    const { service, store } = policy()
    for (let i = 0; i < 10; i++) await service.recordFailure('one', 'ip', at(0))
    expect(await service.check('one', 'ip', at(0, 30))).toEqual({ kind: 'ALLOW' })
    const comboAfterExpiry = [...store.states.values()].find((row) => row.sourceRef !== '')!
    expect(comboAfterExpiry.failureCount).toBe(0)
    expect(comboAfterExpiry.cooldownUntil).toBeNull()
    expect(await service.recordFailure('one', 'ip', at(0, 30))).toEqual({ kind: 'ALLOW' })
    expect([...store.states.values()].find((row) => row.sourceRef !== '')?.failureCount).toBe(1)
    expect([...store.states.values()].find((row) => row.sourceRef === '')?.failureCount).toBe(11)
    expect(await service.recordFailure('one', 'ip', at(15))).toEqual({ kind: 'ALLOW' })
  })

  it('W1: windows expire and old counts are not carried into new windows', async () => {
    const { service } = policy()
    for (let i = 0; i < 4; i++) await service.recordFailure('one', 'ip', at(0))
    expect(await service.recordFailure('one', 'ip', at(15))).toEqual({ kind: 'ALLOW' })
  })

  it('W2: an old unexpired lock retains its original cutoff without importing old counts', async () => {
    const { service } = policy()
    expect(await service.check('one', 'ip', at(0), at(2))).toMatchObject({ kind: 'BLOCKED', scope: 'legacy', retryAfterSeconds: 120 })
    expect(await service.recordFailure('one', 'ip', at(0), at(2))).toMatchObject({ kind: 'BLOCKED', scope: 'legacy' })
    expect(await service.recordFailure('one', 'ip', at(2), at(2))).toEqual({ kind: 'ALLOW' })
  })

  it('W3: success or password reset clears only the target account states', async () => {
    const { service } = policy()
    for (let i = 0; i < 10; i++) { await service.recordFailure('one', 'same-ip', at(0)); await service.recordFailure('two', 'same-ip', at(0)) }
    await service.clearAccount('one')
    expect(await service.check('one', 'same-ip', at(0))).toEqual({ kind: 'ALLOW' })
    expect(await service.check('two', 'same-ip', at(0))).toMatchObject({ kind: 'BLOCKED' })
  })

  it('serializes concurrent failures so attempts after the tenth cannot bypass a cooldown', async () => {
    const { service, store } = policy()
    const outcomes = await Promise.all(Array.from({ length: 20 }, () => service.recordFailure('one', 'ip', at(0))))
    expect(outcomes.filter((outcome) => outcome.kind === 'ALLOW')).toHaveLength(9)
    expect(outcomes.filter((outcome) => outcome.kind === 'BLOCKED')).toHaveLength(11)
    expect([...store.states.values()].find((row) => row.sourceRef === '')?.failureCount).toBe(10)
  })

  it('defaults to v1 and fails closed with 503 if v2 keys or state storage are unavailable', async () => {
    const v1 = policy(new MemoryStore(), 'v1')
    expect(v1.service.isV2Enabled()).toBe(false)
    expect(await v1.service.check('one', 'ip', at(0))).toEqual({ kind: 'ALLOW' })
    const v2 = policy()
    v2.store.fail = true
    await expect(v2.service.check('one', 'ip', at(0))).rejects.toMatchObject({ code: 'AUTH_LOGIN_POLICY_UNAVAILABLE', status: 503, retryAfterSeconds: 1 })
    const missingKeys = new LoginPolicyService(new MemoryStore(), new ConfigService({ AUTH_LOGIN_POLICY: 'v2' }))
    await expect(missingKeys.check('one', 'ip', at(0))).rejects.toMatchObject({ code: 'AUTH_LOGIN_POLICY_UNAVAILABLE', status: 503 })
    const invalidSwitch = policy(new MemoryStore(), 'unexpected')
    await expect(invalidSwitch.service.check('one', 'ip', at(0))).rejects.toMatchObject({ code: 'AUTH_LOGIN_POLICY_UNAVAILABLE', status: 503 })
  })

  it('cleans expired V2 rows through a separate maintenance path', async () => {
    const { service, store } = policy()
    await service.recordFailure('one', 'ip', at(0))
    expect(await service.cleanupExpired(at(16))).toBe(2)
    expect(store.states.size).toBe(0)
    expect(await policy(new MemoryStore(), 'v1').service.cleanupExpired(at(16))).toBe(0)
  })
})

import { describe, expect, it } from 'vitest'
import { LoginCapacityService } from '../src/auth/login-capacity.service'

const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

describe('login verification capacity', () => {
  it('C1: admits two verifications, bounds waiters, returns 503 when busy, and releases on rejection', async () => {
    const capacity = new LoginCapacityService({ maxConcurrent: 2, maxWaiters: 1, maxWaitMs: 20 })
    const first = deferred(); const second = deferred()
    const activeOne = capacity.run(() => first.promise)
    const activeTwo = capacity.run(() => second.promise.then(() => { throw new Error('verify failed') }))
    const waiting = capacity.run(async () => 'third')
    await expect(capacity.run(async () => 'fourth')).rejects.toMatchObject({ code: 'AUTHENTICATION_BUSY', status: 503, retryAfterSeconds: 1 })
    first.resolve()
    await expect(activeOne).resolves.toBeUndefined()
    await expect(waiting).resolves.toBe('third')
    second.resolve()
    await expect(activeTwo).rejects.toThrow('verify failed')
    await expect(capacity.run(async () => 'available')).resolves.toBe('available')
  })

  it('times out a queued request and removes it from the queue', async () => {
    const capacity = new LoginCapacityService({ maxConcurrent: 1, maxWaiters: 1, maxWaitMs: 10 })
    const hold = deferred()
    const active = capacity.run(() => hold.promise)
    await expect(capacity.run(async () => 'late')).rejects.toMatchObject({ code: 'AUTHENTICATION_BUSY', status: 503 })
    hold.resolve(); await active
    await expect(capacity.run(async () => 'next')).resolves.toBe('next')
  })

  it('removes an aborted waiter without releasing an active slot', async () => {
    const capacity = new LoginCapacityService({ maxConcurrent: 1, maxWaiters: 1, maxWaitMs: 100 })
    const hold = deferred()
    const active = capacity.run(() => hold.promise)
    const controller = new AbortController()
    const aborted = capacity.run(async () => 'aborted', controller.signal)
    controller.abort()
    await expect(aborted).rejects.toMatchObject({ code: 'AUTHENTICATION_BUSY', status: 503 })
    const next = capacity.run(async () => 'next')
    hold.resolve(); await active
    await expect(next).resolves.toBe('next')
  })
})

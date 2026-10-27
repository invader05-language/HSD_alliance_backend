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

  it('uses the same saturation threshold for known and unknown usernames', async () => {
    const capacity = new LoginCapacityService({ maxConcurrent: 1, maxWaiters: 1, maxWaitMs: 100 })
    const known = deferred()
    const unknown = deferred()
    const knownActive = capacity.run(() => known.promise)
    const unknownActive = capacity.runUnknown(() => unknown.promise)
    const knownQueued = capacity.run(async () => undefined)
    const unknownQueued = capacity.runUnknown(async () => undefined)

    const knownExtra = capacity.run(async () => undefined).then(() => 'ran', (error) => error)
    const unknownExtra = capacity.runUnknown(async () => undefined).then(() => 'ran', (error) => error)

    known.resolve()
    unknown.resolve()
    await Promise.all([knownActive, unknownActive, knownQueued, unknownQueued])
    await expect(knownExtra).resolves.toMatchObject({ code: 'AUTHENTICATION_BUSY', status: 503 })
    await expect(unknownExtra).resolves.toMatchObject({ code: 'AUTHENTICATION_BUSY', status: 503 })
  })

  it('keeps mixed known and unknown work within the configured real-account plus dummy budget', async () => {
    const capacity = new LoginCapacityService({ maxConcurrent: 2, maxWaiters: 2, maxWaitMs: 100 })
    const firstGate = deferred(); const secondGate = deferred(); const thirdGate = deferred(); const unknownGate = deferred(); const extraUnknownGate = deferred()
    const firstStarted = deferred(); const secondStarted = deferred(); const thirdStarted = deferred(); const unknownStarted = deferred(); const extraUnknownStarted = deferred()
    let active = 0
    let peak = 0
    let extraUnknownDidStart = false
    const work = (gate: ReturnType<typeof deferred>, started: ReturnType<typeof deferred>) => async () => {
      active += 1
      peak = Math.max(peak, active)
      started.resolve()
      try { await gate.promise } finally { active -= 1 }
    }
    const first = capacity.run(work(firstGate, firstStarted))
    const second = capacity.run(work(secondGate, secondStarted))
    const unknown = capacity.runUnknown(work(unknownGate, unknownStarted))
    const thirdKnown = capacity.run(work(thirdGate, thirdStarted))
    const secondUnknown = capacity.runUnknown(async () => {
      extraUnknownDidStart = true
      return work(extraUnknownGate, extraUnknownStarted)()
    })

    try {
      await Promise.all([firstStarted.promise, secondStarted.promise])
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(peak).toBe(3)
      firstGate.resolve()
      await first
      await thirdStarted.promise
      expect(extraUnknownDidStart).toBe(false)
      expect(peak).toBe(3)
      unknownGate.resolve()
      await unknown
      await extraUnknownStarted.promise
      extraUnknownGate.resolve()
      await secondUnknown
      expect(peak).toBe(3)
    } finally {
      firstGate.resolve(); secondGate.resolve(); thirdGate.resolve(); unknownGate.resolve(); extraUnknownGate.resolve()
      await Promise.allSettled([first, second, thirdKnown, unknown, secondUnknown])
    }
  })
})

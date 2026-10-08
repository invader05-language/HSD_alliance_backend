import { Injectable } from '@nestjs/common'
import { DomainError } from '../common/errors/domain-error'

export interface LoginCapacityOptions {
  maxConcurrent?: number
  maxWaiters?: number
  maxWaitMs?: number
}

interface Waiter {
  resolve: () => void
  reject: (reason: unknown) => void
  timer: ReturnType<typeof setTimeout>
  signal?: AbortSignal
  abort?: () => void
}

const busy = () => Object.assign(
  new DomainError('AUTHENTICATION_BUSY', 'Authentication is temporarily busy. Please try again.', 503),
  { retryAfterSeconds: 1 },
)
const positive = (value: number | undefined, fallback: number) => Number.isSafeInteger(value) && value! > 0 ? value! : fallback

class LoginCapacityPool {
  private readonly maxConcurrent: number
  private readonly maxWaiters: number
  private readonly maxWaitMs: number
  private active = 0
  private readonly waiters: Waiter[] = []

  constructor(options: LoginCapacityOptions = {}) {
    this.maxConcurrent = positive(options.maxConcurrent, 2)
    this.maxWaiters = positive(options.maxWaiters, 8)
    this.maxWaitMs = positive(options.maxWaitMs, 2_000)
  }

  async run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    await this.acquire(signal)
    try { return await work() } finally { this.release() }
  }

  private acquire(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(busy())
    if (this.active < this.maxConcurrent) { this.active += 1; return Promise.resolve() }
    if (this.waiters.length >= this.maxWaiters) return Promise.reject(busy())
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = { resolve, reject, timer: undefined as unknown as ReturnType<typeof setTimeout>, signal }
      const remove = () => {
        const index = this.waiters.indexOf(waiter)
        if (index !== -1) this.waiters.splice(index, 1)
        clearTimeout(waiter.timer)
        if (signal && waiter.abort) signal.removeEventListener('abort', waiter.abort)
      }
      waiter.abort = () => { remove(); reject(busy()) }
      waiter.timer = setTimeout(waiter.abort, this.maxWaitMs)
      if (signal) signal.addEventListener('abort', waiter.abort, { once: true })
      this.waiters.push(waiter)
    })
  }

  private release(): void {
    const waiter = this.waiters.shift()
    if (!waiter) { this.active -= 1; return }
    clearTimeout(waiter.timer)
    if (waiter.signal && waiter.abort) waiter.signal.removeEventListener('abort', waiter.abort)
    waiter.resolve()
  }
}

@Injectable()
export class LoginCapacityService {
  private readonly knownAccountPool: LoginCapacityPool
  private readonly unknownAccountPool: LoginCapacityPool

  constructor(options: LoginCapacityOptions = {}) {
    this.knownAccountPool = new LoginCapacityPool(options)
    // Unknown usernames still pay the dummy-hash cost, but cannot occupy the
    // slots reserved for real accounts during a high-cardinality spray.
    this.unknownAccountPool = new LoginCapacityPool({ maxConcurrent: 1, maxWaiters: 2, maxWaitMs: 2_000 })
  }

  run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return this.knownAccountPool.run(work, signal)
  }

  runUnknown<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return this.unknownAccountPool.run(work, signal)
  }
}

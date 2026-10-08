import { Injectable } from '@nestjs/common'
import { DomainError } from '../common/errors/domain-error'

export interface LoginCapacityOptions {
  maxConcurrent?: number
  maxWaiters?: number
  maxWaitMs?: number
}

type VerificationKind = 'known' | 'unknown'

interface Waiter {
  kind: VerificationKind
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

@Injectable()
export class LoginCapacityService {
  private readonly maxConcurrent: number
  private readonly maxTotalConcurrent: number
  private readonly maxOutstandingPerKind: number
  private readonly maxWaitMs: number
  private readonly maxUnknownConcurrent: number
  private activeTotal = 0
  private activeKnown = 0
  private activeUnknown = 0
  private readonly knownWaiters: Waiter[] = []
  private readonly unknownWaiters: Waiter[] = []

  constructor(options: LoginCapacityOptions = {}) {
    this.maxConcurrent = positive(options.maxConcurrent, 2)
    const maxWaiters = positive(options.maxWaiters, 8)
    this.maxOutstandingPerKind = this.maxConcurrent + maxWaiters
    this.maxWaitMs = positive(options.maxWaitMs, 2_000)
    // Unknown usernames perform a dummy Argon2 verification, but only one at a
    // time so they can never consume the entire CPU budget reserved for login.
    this.maxUnknownConcurrent = Math.min(1, this.maxConcurrent)
    this.maxTotalConcurrent = this.maxConcurrent + this.maxUnknownConcurrent
  }

  run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return this.execute('known', work, signal)
  }

  runUnknown<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return this.execute('unknown', work, signal)
  }

  private async execute<T>(kind: VerificationKind, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    await this.acquire(kind, signal)
    try { return await work() } finally { this.release(kind) }
  }

  private acquire(kind: VerificationKind, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(busy())
    if (this.canStart(kind)) {
      this.start(kind)
      return Promise.resolve()
    }

    const waiters = this.waitersFor(kind)
    if (this.activeFor(kind) + waiters.length >= this.maxOutstandingPerKind) {
      return Promise.reject(busy())
    }
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = { kind, resolve, reject, timer: undefined as unknown as ReturnType<typeof setTimeout>, signal }
      waiter.abort = () => {
        if (this.removeWaiter(waiter)) reject(busy())
      }
      waiter.timer = setTimeout(waiter.abort, this.maxWaitMs)
      if (signal) signal.addEventListener('abort', waiter.abort, { once: true })
      waiters.push(waiter)
    })
  }

  private canStart(kind: VerificationKind): boolean {
    if (this.activeTotal >= this.maxTotalConcurrent) return false
    if (kind === 'known') return this.activeKnown < this.maxConcurrent
    return this.activeUnknown < this.maxUnknownConcurrent
  }

  private start(kind: VerificationKind): void {
    this.activeTotal += 1
    if (kind === 'known') this.activeKnown += 1
    else this.activeUnknown += 1
  }

  private release(kind: VerificationKind): void {
    this.activeTotal -= 1
    if (kind === 'known') this.activeKnown -= 1
    else this.activeUnknown -= 1
    this.pump()
  }

  private pump(): void {
    while (this.activeTotal < this.maxTotalConcurrent) {
      // Prefer real-account work if both queues are waiting; unknown-account
      // traffic remains isolated and can use spare capacity without starving it.
      const waiter = this.takeNext(this.knownWaiters, 'known')
        ?? this.takeNext(this.unknownWaiters, 'unknown')
      if (!waiter) return
      this.start(waiter.kind)
      waiter.resolve()
    }
  }

  private takeNext(waiters: Waiter[], kind: VerificationKind): Waiter | undefined {
    if (kind === 'known' && this.activeKnown >= this.maxConcurrent) return undefined
    if (kind === 'unknown' && this.activeUnknown >= this.maxUnknownConcurrent) return undefined
    const waiter = waiters.shift()
    if (!waiter) return undefined
    clearTimeout(waiter.timer)
    if (waiter.signal && waiter.abort) waiter.signal.removeEventListener('abort', waiter.abort)
    return waiter
  }

  private removeWaiter(waiter: Waiter): boolean {
    const queue = this.waitersFor(waiter.kind)
    const index = queue.indexOf(waiter)
    if (index === -1) return false
    queue.splice(index, 1)
    clearTimeout(waiter.timer)
    if (waiter.signal && waiter.abort) waiter.signal.removeEventListener('abort', waiter.abort)
    return true
  }

  private activeFor(kind: VerificationKind): number {
    return kind === 'known' ? this.activeKnown : this.activeUnknown
  }

  private waitersFor(kind: VerificationKind): Waiter[] {
    return kind === 'known' ? this.knownWaiters : this.unknownWaiters
  }
}

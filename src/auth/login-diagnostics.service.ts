import { createHmac, randomBytes } from 'node:crypto'
import { Logger, Injectable, Optional } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'

export type LoginDiagnosticOutcome =
  | 'SUCCESS'
  | 'INVALID_CREDENTIALS'
  | 'ACCOUNT_DISABLED'
  | 'ACCOUNT_LOCKED'
  | 'AUTH_STATE_CHANGED'
  | 'RATE_LIMITED'
  | 'CAPACITY_ERROR'
  | 'DATABASE_ERROR'
  | 'INTERNAL_ERROR'

export interface LoginDiagnosticEvent {
  occurredAt: string
  releaseId: string
  strategyVersion: string
  attemptId: string
  requestId: string
  accountRef?: string
  sourceRef?: string
  keyVersion?: string
  outcome: LoginDiagnosticOutcome
  reason: string
  httpStatus: number
  limitScope?: string
  retryAfterSeconds?: number
  durationMs: number
  verificationAttemptCount: number
}

export interface LoginDiagnosticSink {
  write(event: LoginDiagnosticEvent): void | Promise<void>
}

export interface LoginDiagnosticsOptions {
  accountHmacKey?: string
  sourceHmacKey?: string
  keyVersion?: string
  releaseId?: string
  strategyVersion?: string
  maxEvents?: number
  sinkTimeoutMs?: number
  maxConcurrentWrites?: number
  sink?: LoginDiagnosticSink
  logger?: Pick<Logger, 'warn' | 'error'>
}

export function assertLoginDiagnosticsConfiguration(input: Pick<LoginDiagnosticsOptions, 'accountHmacKey' | 'sourceHmacKey'> & { nodeEnv?: string }): void {
  if (input.nodeEnv !== 'production') return
  if (!input.accountHmacKey || !input.sourceHmacKey || Buffer.byteLength(input.accountHmacKey, 'utf8') < 32 || Buffer.byteLength(input.sourceHmacKey, 'utf8') < 32) {
    throw new Error('LOGIN_DIAGNOSTICS_ACCOUNT_HMAC_KEY and LOGIN_DIAGNOSTICS_SOURCE_HMAC_KEY must be configured in production')
  }
}

const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const DEFAULT_MAX_EVENTS = 256
const DEFAULT_SINK_TIMEOUT_MS = 50

@Injectable()
export class LoginDiagnosticsService {
  private readonly accountHmacKey?: Buffer
  private readonly sourceHmacKey?: Buffer
  private readonly keyVersion: string
  private readonly releaseId: string
  private readonly strategyVersion: string
  private readonly maxEvents: number
  private readonly sinkTimeoutMs: number
  private readonly maxConcurrentWrites: number
  private readonly sink?: LoginDiagnosticSink
  private readonly logger: Pick<Logger, 'warn' | 'error'>
  private readonly events: LoginDiagnosticEvent[] = []
  private droppedCount = 0
  private evictionCount = 0
  private ipReservationCleanupFailureCount = 0
  private pendingWrites = 0

  constructor(@Optional() config?: ConfigService, overrides?: LoginDiagnosticsOptions) {
    const options = { ...(config ? fromConfig(config) : fromEnvironment()), ...(overrides ?? {}) }
    this.accountHmacKey = keyBuffer(options.accountHmacKey)
    this.sourceHmacKey = keyBuffer(options.sourceHmacKey)
    this.keyVersion = options.keyVersion ?? 'missing'
    this.releaseId = options.releaseId ?? 'unknown'
    this.strategyVersion = options.strategyVersion ?? 'login-v1'
    this.maxEvents = Math.max(1, Math.floor(options.maxEvents ?? DEFAULT_MAX_EVENTS))
    this.sinkTimeoutMs = Math.min(250, Math.max(1, Math.floor(options.sinkTimeoutMs ?? DEFAULT_SINK_TIMEOUT_MS)))
    this.maxConcurrentWrites = Math.min(64, Math.max(1, Math.floor(options.maxConcurrentWrites ?? 16)))
    this.sink = options.sink
    this.logger = options.logger ?? new Logger(LoginDiagnosticsService.name)
  }

  static forTesting(options: LoginDiagnosticsOptions): LoginDiagnosticsService {
    return new LoginDiagnosticsService(undefined, options)
  }

  async record(input: {
    startedAt: number
    requestId: string
    username?: string
    source?: string
    outcome: LoginDiagnosticOutcome
    reason: string
    httpStatus: number
    limitScope?: string
    retryAfterSeconds?: number
    verificationAttemptCount: number
  }): Promise<void> {
    if (!REQUEST_ID_PATTERN.test(input.requestId)) {
      this.drop('invalid_request_id')
      return
    }
    if (!this.accountHmacKey || !this.sourceHmacKey) {
      this.drop('missing_hmac_key')
      return
    }

    const event: LoginDiagnosticEvent = {
      occurredAt: new Date().toISOString(),
      releaseId: this.releaseId,
      strategyVersion: this.strategyVersion,
      attemptId: randomBytes(12).toString('base64url'),
      // requestId is generated at the HTTP boundary and is retained verbatim so
      // operators can correlate diagnostics with the response and access logs.
      requestId: input.requestId,
      accountRef: this.reference(this.accountHmacKey, input.username ?? 'unknown'),
      sourceRef: this.reference(this.sourceHmacKey, input.source ?? 'unknown'),
      keyVersion: this.keyVersion,
      outcome: input.outcome,
      reason: input.reason,
      httpStatus: input.httpStatus,
      ...(input.limitScope ? { limitScope: input.limitScope } : {}),
      ...(input.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: input.retryAfterSeconds }),
      durationMs: Math.max(0, Date.now() - input.startedAt),
      verificationAttemptCount: input.verificationAttemptCount,
    }

    this.events.push(event)
    if (this.events.length > this.maxEvents) {
      this.events.shift()
      this.evictionCount += 1
    }
    try {
      if (!this.sink) {
        this.logger.warn(JSON.stringify(event))
        return
      }
      if (this.pendingWrites >= this.maxConcurrentWrites) {
        this.drop('sink_capacity')
        return
      }
      this.pendingWrites += 1
      let timer: ReturnType<typeof setTimeout> | undefined
      const settled = Promise.resolve().then(() => this.sink!.write(event)).then(
        () => { this.pendingWrites -= 1; return true },
        () => { this.pendingWrites -= 1; return false },
      )
      const completed = await Promise.race([
        settled,
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), this.sinkTimeoutMs)
        }),
      ])
      if (timer) clearTimeout(timer)
      if (!completed) throw new Error('diagnostic sink did not complete')
    } catch {
      this.drop('sink_failure')
      try { this.logger.error('Login diagnostic sink failure') } catch { /* logging is best effort */ }
    }
  }

  snapshot(): LoginDiagnosticEvent[] {
    return this.events.slice()
  }

  getDropCount(): number {
    return this.droppedCount
  }

  getEvictionCount(): number {
    return this.evictionCount
  }

  reportIpReservationCleanupFailure(): void {
    this.ipReservationCleanupFailureCount += 1
    if (this.ipReservationCleanupFailureCount <= 3 || this.ipReservationCleanupFailureCount % 100 === 0) {
      try {
        this.logger.warn(`Login IP reservation cleanup failed; count=${this.ipReservationCleanupFailureCount}`)
      } catch { /* logging is best effort */ }
    }
  }

  private reference(key: Buffer, value: string): string {
    return createHmac('sha256', key).update(value).digest('hex')
  }

  private drop(reason: string): void {
    this.droppedCount += 1
    if (this.droppedCount <= 3 || this.droppedCount % 100 === 0) {
      try { this.logger.warn(`Login diagnostic dropped: ${reason}; dropCount=${this.droppedCount}`) } catch { /* logging is best effort */ }
    }
  }
}

const keyBuffer = (key: string | undefined): Buffer | undefined => {
  if (!key || Buffer.byteLength(key, 'utf8') < 32) return undefined
  return Buffer.from(key, 'utf8')
}

const fromEnvironment = (): LoginDiagnosticsOptions => ({
  accountHmacKey: process.env.LOGIN_DIAGNOSTICS_ACCOUNT_HMAC_KEY,
  sourceHmacKey: process.env.LOGIN_DIAGNOSTICS_SOURCE_HMAC_KEY,
  keyVersion: process.env.LOGIN_DIAGNOSTICS_KEY_VERSION,
  releaseId: process.env.RELEASE_ID,
  strategyVersion: process.env.LOGIN_STRATEGY_VERSION,
})

const fromConfig = (config: ConfigService): LoginDiagnosticsOptions => ({
  accountHmacKey: config.get<string>('LOGIN_DIAGNOSTICS_ACCOUNT_HMAC_KEY'),
  sourceHmacKey: config.get<string>('LOGIN_DIAGNOSTICS_SOURCE_HMAC_KEY'),
  keyVersion: config.get<string>('LOGIN_DIAGNOSTICS_KEY_VERSION'),
  releaseId: config.get<string>('RELEASE_ID'),
  strategyVersion: config.get<string>('LOGIN_STRATEGY_VERSION'),
})

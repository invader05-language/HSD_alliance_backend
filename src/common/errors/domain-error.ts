export class DomainError extends Error {
  retryAfterSeconds?: number
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    readonly fieldErrors?: Record<string, string>,
    readonly cause?: unknown,
  ) {
    super(message)
    this.name = 'DomainError'
  }
}

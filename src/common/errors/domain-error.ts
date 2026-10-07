export class DomainError extends Error {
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

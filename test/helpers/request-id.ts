import { expect } from 'vitest'

export function assertOpaqueRequestId(response: unknown): string {
  const headers = (response as { headers?: Record<string, unknown> } | null)?.headers
  const requestId = headers?.['x-request-id']
  expect(requestId).toEqual(expect.stringMatching(/^req_[A-Za-z0-9_-]{20,}$/))
  return requestId as string
}

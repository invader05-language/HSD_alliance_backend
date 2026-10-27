import { describe, expect, it } from 'vitest'
import { configureRequestContext } from '../src/common/http/request-context'

describe('request context', () => {
  it('always replaces a client supplied request ID with a fresh opaque server ID', async () => {
    const request = { headers: { 'x-request-id': 'student-2026' } } as never
    const headers: Record<string, string> = {}
    const reply = { header: (name: string, value: string) => { headers[name] = value; return reply } } as never
    await configureRequestContext(request, reply)
    expect(request.requestId).toMatch(/^req_[A-Za-z0-9_-]{20,}$/)
    expect(request.requestId).not.toBe('student-2026')
    expect(headers['X-Request-ID']).toBe(request.requestId)
  })
})

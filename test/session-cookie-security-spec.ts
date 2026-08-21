import { describe, expect, it } from 'vitest'
import { resolveSessionCookieSecure } from '../src/auth/session-cookie-security'

describe('session cookie security configuration', () => {
  it('defaults to secure cookies in production', () => {
    expect(resolveSessionCookieSecure({ NODE_ENV: 'production' })).toBe(true)
  })

  it('defaults to non-secure cookies outside production', () => {
    expect(resolveSessionCookieSecure({ NODE_ENV: 'test' })).toBe(false)
  })

  it('accepts an explicit true value in every environment', () => {
    expect(resolveSessionCookieSecure({ NODE_ENV: 'test', SESSION_COOKIE_SECURE: ' true ' })).toBe(true)
  })

  it('accepts an explicit false value for the reviewed HTTP trial', () => {
    expect(resolveSessionCookieSecure({ NODE_ENV: 'production', SESSION_COOKIE_SECURE: 'FALSE' })).toBe(false)
  })

  it('rejects an invalid value instead of guessing a security policy', () => {
    expect(() => resolveSessionCookieSecure({ NODE_ENV: 'production', SESSION_COOKIE_SECURE: 'flase' })).toThrow(
      'SESSION_COOKIE_SECURE must be true or false',
    )
  })
})

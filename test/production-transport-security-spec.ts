import { describe, expect, it } from 'vitest'
import { assertProductionTransportSecurity } from '../src/common/security/production-transport-security'

describe('production transport security', () => {
  it('accepts local and test environments without production TLS requirements', () => {
    expect(() => assertProductionTransportSecurity({
      NODE_ENV: 'test',
      CORS_ORIGIN: 'http://localhost:3000',
      SESSION_COOKIE_SECURE: 'false',
    })).not.toThrow()
  })

  it('rejects a production HTTP browser origin', () => {
    expect(() => assertProductionTransportSecurity({
      NODE_ENV: 'production',
      CORS_ORIGIN: 'http://hsd.example.test',
      SESSION_COOKIE_SECURE: 'true',
    })).toThrow('CORS_ORIGIN must use HTTPS in production')
  })

  it('rejects production cookies that are explicitly not secure', () => {
    expect(() => assertProductionTransportSecurity({
      NODE_ENV: 'production',
      CORS_ORIGIN: 'https://hsd.example.test',
      SESSION_COOKIE_SECURE: 'false',
    })).toThrow('SESSION_COOKIE_SECURE must be true in production')
  })

  it('rejects a missing production browser origin', () => {
    expect(() => assertProductionTransportSecurity({
      NODE_ENV: 'production',
      SESSION_COOKIE_SECURE: 'true',
    })).toThrow('CORS_ORIGIN must use HTTPS in production')
  })

  it('allows the fixed production IP only with an explicit unexpired transition', () => {
    expect(assertProductionTransportSecurity({
      NODE_ENV: 'production',
      CORS_ORIGIN: 'http://114.132.236.244',
      SESSION_COOKIE_SECURE: 'false',
      ALLOW_INSECURE_HTTP_PRODUCTION: 'true',
      INSECURE_HTTP_PRODUCTION_EXPIRES_AT: '2026-10-31T15:59:59.000Z',
    }, new Date('2026-09-16T00:00:00.000Z'))).toBe('temporary-http')
  })

  it.each([
    ['disabled', 'false', '2026-10-31T15:59:59.000Z'],
    ['missing expiry', 'true', undefined],
    ['invalid expiry', 'true', 'not-a-date'],
    ['expired', 'true', '2026-09-15T23:59:59.000Z'],
  ])('rejects temporary production HTTP when %s', (_label, enabled, expiresAt) => {
    expect(() => assertProductionTransportSecurity({
      NODE_ENV: 'production',
      CORS_ORIGIN: 'http://114.132.236.244',
      SESSION_COOKIE_SECURE: 'false',
      ALLOW_INSECURE_HTTP_PRODUCTION: enabled,
      INSECURE_HTTP_PRODUCTION_EXPIRES_AT: expiresAt,
    }, new Date('2026-09-16T00:00:00.000Z'))).toThrow()
  })

  it('rejects the transition for any other HTTP origin', () => {
    expect(() => assertProductionTransportSecurity({
      NODE_ENV: 'production',
      CORS_ORIGIN: 'http://example.test',
      SESSION_COOKIE_SECURE: 'false',
      ALLOW_INSECURE_HTTP_PRODUCTION: 'true',
      INSECURE_HTTP_PRODUCTION_EXPIRES_AT: '2026-10-31T15:59:59.000Z',
    }, new Date('2026-09-16T00:00:00.000Z'))).toThrow('Temporary production HTTP is restricted to http://114.132.236.244')
  })
})

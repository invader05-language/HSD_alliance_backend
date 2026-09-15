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
})

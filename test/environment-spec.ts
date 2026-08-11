import { describe, expect, it } from 'vitest'
import { validateEnvironment } from '../src/config/environment'

describe('validateEnvironment', () => {
  it('normalizes local defaults and numeric values', () => {
    expect(
      validateEnvironment({
        DATABASE_URL: 'postgresql://hsd:password@localhost:5433/hsd',
        API_PORT: '3001',
      }),
    ).toMatchObject({
      NODE_ENV: 'development',
      API_HOST: '127.0.0.1',
      API_PORT: 3001,
      CORS_ORIGIN: 'http://localhost:3000',
    })
  })

  it('rejects a missing database URL', () => {
    expect(() => validateEnvironment({})).toThrow('DATABASE_URL is required')
  })

  it('rejects ports outside the TCP range', () => {
    expect(() =>
      validateEnvironment({
        DATABASE_URL: 'postgresql://hsd:password@localhost:5433/hsd',
        API_PORT: '70000',
      }),
    ).toThrow('API_PORT must be an integer between 1 and 65535')
  })
})

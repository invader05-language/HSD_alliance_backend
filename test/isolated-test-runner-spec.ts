import { describe, expect, it } from 'vitest'
import {
  assertOwnedContainerName,
  createDatabaseUrl,
  parseDockerPort,
} from '../scripts/run-isolated-tests.cjs'

describe('isolated test database runner ownership', () => {
  it('accepts only generated disposable container names for cleanup', () => {
    expect(() => assertOwnedContainerName('hsd-test-0123456789abcdef0123456789abcdef')).not.toThrow()
    expect(() => assertOwnedContainerName('postgres')).toThrow(/owned test container/)
    expect(() => assertOwnedContainerName('hsd-test-not-a-uuid')).toThrow(/owned test container/)
  })

  it('uses only a loopback port for the disposable hsd_test database', () => {
    expect(createDatabaseUrl(54321)).toBe('postgresql://hsd:hsd_local_password@127.0.0.1:54321/hsd_test?schema=public')
    expect(() => createDatabaseUrl(0)).toThrow(/port/)
    expect(() => createDatabaseUrl(65_536)).toThrow(/port/)
  })

  it('rejects Docker port output that is not a loopback binding', () => {
    expect(parseDockerPort('127.0.0.1:54321\n')).toBe(54321)
    expect(() => parseDockerPort('0.0.0.0:54321\n')).toThrow(/loopback/)
  })
})

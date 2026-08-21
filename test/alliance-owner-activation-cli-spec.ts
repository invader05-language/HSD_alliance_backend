import { describe, expect, it } from 'vitest'
import { parseCliArgs, renderHelp } from '../scripts/alliance-owner-activation'

describe('alliance owner activation CLI', () => {
  it('documents every command and the write safety gates without connecting to a database', () => {
    const help = renderHelp()
    for (const command of ['plan', 'dry-run', 'apply', 'verify', 'rollback', 'retire-test-owner']) {
      expect(help).toContain(command)
    }
    expect(help).toContain('HSD_OWNER_ACTIVATION_CONFIRM')
    expect(help).toContain('--expected-database')
    expect(help).toContain('--snapshot-sha256')
    expect(help).toContain('production-backups')
  })

  it('parses values without accepting a password or secret argument', () => {
    const args = parseCliArgs(['apply', '--expected-database', 'hsd_test', '--snapshot-sha256', 'abc', '--output', 'report.json'])
    expect(args).toMatchObject({ command: 'apply', expectedDatabase: 'hsd_test', snapshotSha256: 'abc', output: 'report.json' })
    expect(Object.keys(args).some((key) => key.toLowerCase().includes('password'))).toBe(false)
  })
})

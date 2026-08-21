import { describe, expect, it } from 'vitest'
import { parseCliArgs, renderHelp } from '../scripts/core-member-roster-sync'

describe('core member roster sync CLI', () => {
  it('documents the read, write, verification, and rollback commands', () => {
    const help = renderHelp()
    for (const command of ['plan', 'dry-run', 'apply', 'verify', 'rollback']) expect(help).toContain(command)
    expect(help).toContain('--expected-database')
    expect(help).toContain('--snapshot-sha256')
    expect(help).toContain('production-backups')
  })

  it('parses only the governed flags and does not accept password or token arguments', () => {
    const args = parseCliArgs(['apply', '--expected-database', 'hsd_test', '--snapshot-sha256', 'a'.repeat(64), '--output', 'report.json'])
    expect(args).toMatchObject({ command: 'apply', expectedDatabase: 'hsd_test', snapshotSha256: 'a'.repeat(64), output: 'report.json' })
    expect(Object.keys(args).some((key) => /password|token|secret/i.test(key))).toBe(false)
  })
})

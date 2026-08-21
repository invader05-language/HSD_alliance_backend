import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const migration = readFileSync(resolve(import.meta.dirname, '../prisma/migrations/20260815000100_baize_project_contract/migration.sql'), 'utf8')

describe('Baize project category migration', () => {
  it('fails closed on unknown legacy category values before enum conversion', () => {
    expect(migration).toContain('Project category migration requires manual classification for unknown legacy values')
    expect(migration).toMatch(/category[^\n]*NOT IN/i)
  })

  it('maps known legacy categories to canonical values', () => {
    expect(migration).toContain("'AI', 'Technology'")
    expect(migration).toContain("'SMART_HARDWARE'::\"ProjectCategory\"")
    expect(migration).toContain("'CAMPUS_SERVICE'::\"ProjectCategory\"")
    expect(migration).toContain("'INDUSTRY_DIGITALIZATION'::\"ProjectCategory\"")
  })
})

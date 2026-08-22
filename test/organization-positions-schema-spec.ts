import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

describe('project-scoped organization position schema', () => {
  it('declares project scope and the database invariants', async () => {
    const schema = await readFile('prisma/schema.prisma', 'utf8')
    const honorMigration = await readFile('prisma/migrations/20260822000100_honor_date_precision/migration.sql', 'utf8')
    const migration = await readFile('prisma/migrations/20260822000200_project_scoped_leadership/migration.sql', 'utf8')

    expect(schema).toContain('projectId')
    expect(schema).toContain('project              Project?')
    expect(schema).toContain('awardedDatePrecision')
    expect(honorMigration).toContain('awarded_date_precision')
    expect(migration).toContain('organization_positions_project_id_fkey')
    expect(migration).toContain('organization_positions_type_scope_check')
    expect(migration).toContain('organization_positions_active_project_key')
    expect(migration).toContain('organization_positions_active_person_project_key')
    expect(migration).toContain('"revoked_at" IS NULL')
  })
})

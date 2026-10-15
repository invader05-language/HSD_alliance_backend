import { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const testDatabaseUrl = process.env.TEST_DATABASE_URL

if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for assessment schema tests')

const testDatabaseTarget = new URL(testDatabaseUrl)
const isTestDatabase = testDatabaseTarget.pathname === '/hsd_test'
  || testDatabaseTarget.searchParams.get('schema') === 'hsd_test'

if (!isTestDatabase) throw new Error('TEST_DATABASE_URL must target the hsd_test database or schema')

process.env.DATABASE_URL = testDatabaseUrl

describe('assessment persistence schema', () => {
  const prisma = new PrismaClient()

  beforeAll(async () => prisma.$connect())
  afterAll(async () => prisma.$disconnect())

  it('persists batch phase, immutable round results, adjustment decisions and published final results', async () => {
    const rows = await prisma.$queryRaw<Array<{ table_name: string }>>`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = current_schema()
        AND table_name IN (
          'recruitment_assessment_batches',
          'recruitment_round_results',
          'recruitment_adjustment_proposals',
          'recruitment_adjustment_decisions',
          'recruitment_final_results'
        )
      ORDER BY table_name
    `

    expect(rows.map(({ table_name }) => table_name)).toEqual([
      'recruitment_adjustment_decisions',
      'recruitment_adjustment_proposals',
      'recruitment_assessment_batches',
      'recruitment_final_results',
      'recruitment_round_results',
    ])
  })

  it('adds transfer and publication qualification tables without rewriting existing assessment tables', async () => {
    const rows = await prisma.$queryRaw<Array<{ table_name: string }>>`
      SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema()
      AND table_name IN ('recruitment_assessment_transfers', 'recruitment_assessment_transfer_publication_items') ORDER BY table_name
    `
    expect(rows.map(r => r.table_name)).toEqual(['recruitment_assessment_transfer_publication_items', 'recruitment_assessment_transfers'])
    const constraints = await prisma.$queryRaw<Array<{ table_name: string; constraint_type: string }>>`
      SELECT table_name, constraint_type FROM information_schema.table_constraints WHERE table_schema = current_schema()
      AND table_name IN ('recruitment_assessment_transfers', 'recruitment_assessment_transfer_publication_items')
    `
    expect(constraints.filter(c => c.constraint_type === 'FOREIGN KEY')).toHaveLength(12)
    const uniqueIndexes = await prisma.$queryRaw<Array<{ indexname: string }>>`
      SELECT indexname FROM pg_indexes WHERE schemaname = current_schema()
      AND tablename IN ('recruitment_assessment_transfers', 'recruitment_assessment_transfer_publication_items')
      AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND indexname NOT LIKE '%pkey'
    `
    expect(uniqueIndexes).toHaveLength(3)
  })
})

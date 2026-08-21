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
})

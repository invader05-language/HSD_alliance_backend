import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { applyLegacyCenterSlugMigration } from './helpers/legacy-center-slug-migration-fixture'
import { createHsdTestPrismaClient } from './helpers/test-database-client'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for legacy center slug migration tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') {
  throw new Error('TEST_DATABASE_URL must target the hsd_test database')
}

describe('legacy Baize center slug migration', () => {
  const prisma = createHsdTestPrismaClient(testDatabaseUrl)

  beforeAll(async () => prisma.$connect())
  afterAll(async () => prisma.$disconnect())

  it('renames a legacy center without changing the related membership center ID', async () => {
    const result = await applyLegacyCenterSlugMigration(prisma)

    expect(result.center).toEqual({ id: result.legacyCenterId, slug: 'baize-development' })
    expect(result.membershipCenterId).toBe(result.legacyCenterId)
  })

  it('fails safely when the legacy and canonical center slugs coexist', async () => {
    await expect(applyLegacyCenterSlugMigration(prisma, { includeCanonicalCenter: true }))
      .rejects.toThrow('Cannot canonicalize Baize center: both baize and baize-development exist')
  })
})

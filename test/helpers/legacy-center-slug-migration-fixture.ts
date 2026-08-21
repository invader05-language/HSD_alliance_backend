import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { PrismaClient } from '@prisma/client'

interface MigrationFixtureOptions {
  includeCanonicalCenter?: boolean
}

interface MigrationFixtureResult {
  legacyCenterId: string
  center: { id: string; slug: string }
  membershipCenterId: string
}

const quoteIdentifier = (identifier: string) => `"${identifier.replaceAll('"', '""')}"`

export async function applyLegacyCenterSlugMigration(
  prisma: PrismaClient,
  options: MigrationFixtureOptions = {},
): Promise<MigrationFixtureResult> {
  const schemaName = `legacy_slug_${randomUUID().replaceAll('-', '')}`
  const schema = quoteIdentifier(schemaName)
  const migrationSql = await readFile(
    resolve(__dirname, '../../prisma/migrations/20260807000100_canonical_baize_slug/migration.sql'),
    'utf8',
  )

  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`CREATE SCHEMA ${schema}`)
      await tx.$executeRawUnsafe(`SET LOCAL search_path TO ${schema}`)
      await tx.$executeRawUnsafe(`
        CREATE TABLE "centers" (
          "id" TEXT PRIMARY KEY,
          "slug" TEXT NOT NULL UNIQUE
        )
      `)
      await tx.$executeRawUnsafe(`
        CREATE TABLE "center_memberships" (
          "person_id" TEXT PRIMARY KEY,
          "center_id" TEXT NOT NULL REFERENCES "centers"("id")
        )
      `)

      const legacyCenterId = 'legacy-center-id'
      await tx.$executeRawUnsafe(`INSERT INTO "centers" ("id", "slug") VALUES ('${legacyCenterId}', 'baize')`)
      await tx.$executeRawUnsafe(`INSERT INTO "center_memberships" ("person_id", "center_id") VALUES ('member-id', '${legacyCenterId}')`)
      if (options.includeCanonicalCenter) {
        await tx.$executeRawUnsafe(`INSERT INTO "centers" ("id", "slug") VALUES ('canonical-center-id', 'baize-development')`)
      }

      await tx.$executeRawUnsafe(migrationSql)
      const centers = await tx.$queryRawUnsafe<Array<{ id: string; slug: string }>>(
        `SELECT "id", "slug" FROM "centers" WHERE "id" = '${legacyCenterId}'`,
      )
      const memberships = await tx.$queryRawUnsafe<Array<{ center_id: string }>>(
        `SELECT "center_id" FROM "center_memberships" WHERE "person_id" = 'member-id'`,
      )

      return {
        legacyCenterId,
        center: centers[0]!,
        membershipCenterId: memberships[0]!.center_id,
      }
    })
  } finally {
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
  }
}

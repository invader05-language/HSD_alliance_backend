import { it as test } from 'vitest'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { resolve } = require('node:path')

const schema = readFileSync(resolve(__dirname, '../prisma/schema.prisma'), 'utf8')
const migration = readFileSync(
  resolve(
    __dirname,
    '../prisma/migrations/20260814000100_organization_positions/migration.sql',
  ),
  'utf8',
).replace(/\r\n/g, '\n')

test('declares the fixed position enum and auditable Prisma model', () => {
  const enumBody = schema.match(/enum OrganizationPositionType\s*\{([^}]*)\}/)?.[1]
  assert.ok(enumBody, 'OrganizationPositionType enum is missing')
  assert.deepEqual(
    enumBody
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean),
    ['ALLIANCE_OWNER', 'CENTER_MINISTER', 'PROJECT_LEAD'],
  )

  const modelBody = schema.match(/model OrganizationPosition\s*\{([^}]*)\}/)?.[1]
  assert.ok(modelBody, 'OrganizationPosition model is missing')
  for (const contract of [
    /id\s+String\s+@id @default\(uuid\(\)\) @db\.Uuid/,
    /personId\s+String\s+@map\("person_id"\) @db\.Uuid/,
    /type\s+OrganizationPositionType/,
    /centerId\s+String\?\s+@map\("center_id"\) @db\.Uuid/,
    /version\s+Int\s+@default\(1\)/,
    /appointedByAccountId\s+String\s+@map\("appointed_by_account_id"\) @db\.Uuid/,
    /appointedAt\s+DateTime\s+@default\(now\(\)\) @map\("appointed_at"\)/,
    /revokedByAccountId\s+String\?\s+@map\("revoked_by_account_id"\) @db\.Uuid/,
    /revokedAt\s+DateTime\?\s+@map\("revoked_at"\)/,
    /reason\s+String\?/,
    /createdAt\s+DateTime\s+@default\(now\(\)\) @map\("created_at"\)/,
    /updatedAt\s+DateTime\s+@updatedAt @map\("updated_at"\)/,
    /person\s+Person\s+@relation\(fields: \[personId\], references: \[id\], onDelete: Restrict\)/,
    /center\s+Center\?\s+@relation\(fields: \[centerId\], references: \[id\], onDelete: Restrict\)/,
    /appointedBy\s+Account\s+@relation\("OrganizationPositionAppointedBy", fields: \[appointedByAccountId\], references: \[id\], onDelete: Restrict\)/,
    /revokedBy\s+Account\?\s+@relation\("OrganizationPositionRevokedBy", fields: \[revokedByAccountId\], references: \[id\], onDelete: Restrict\)/,
    /@@map\("organization_positions"\)/,
  ]) {
    assert.match(modelBody, contract)
  }
})

test('migration enforces type-center consistency and one active position per person and type', () => {
  assert.match(
    migration,
    /CREATE TYPE "OrganizationPositionType" AS ENUM \('ALLIANCE_OWNER', 'CENTER_MINISTER', 'PROJECT_LEAD'\);/,
  )
  assert.match(
    migration,
    /CONSTRAINT "organization_positions_type_center_check" CHECK \(\s*\("type" = 'CENTER_MINISTER' AND "center_id" IS NOT NULL\)\s*OR \("type" <> 'CENTER_MINISTER' AND "center_id" IS NULL\)\s*\)/,
  )
  assert.match(
    migration,
    /CREATE UNIQUE INDEX "organization_positions_active_person_type_key"\s+ON "organization_positions"\("person_id", "type"\)\s+WHERE "revoked_at" IS NULL;/,
  )
})

test('migration creates lookup, active-status, and audit-history indexes', () => {
  for (const definition of [
    '"organization_positions_person_id_type_idx"\n  ON "organization_positions"("person_id", "type");',
    '"organization_positions_center_id_type_revoked_at_idx"\n  ON "organization_positions"("center_id", "type", "revoked_at");',
    '"organization_positions_revoked_at_idx"\n  ON "organization_positions"("revoked_at");',
    '"organization_positions_person_id_appointed_at_idx"\n  ON "organization_positions"("person_id", "appointed_at");',
    '"organization_positions_appointed_by_account_id_appointed_at_idx"\n  ON "organization_positions"("appointed_by_account_id", "appointed_at");',
    '"organization_positions_revoked_by_account_id_revoked_at_idx"\n  ON "organization_positions"("revoked_by_account_id", "revoked_at");',
  ]) {
    assert.ok(migration.includes(`CREATE INDEX ${definition}`), `missing index: ${definition}`)
  }
})

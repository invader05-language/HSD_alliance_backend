const { spawnSync } = require('node:child_process')
const { readdirSync } = require('node:fs')
const { resolve } = require('node:path')
const { PrismaClient } = require('@prisma/client')

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) {
  throw new Error('TEST_DATABASE_URL is required for the fresh migration regression')
}

const controlUrl = new URL(testDatabaseUrl)
if (controlUrl.pathname !== '/hsd_test') {
  throw new Error('TEST_DATABASE_URL must target the hsd_test database')
}

const disposableDatabaseName = process.env.FRESH_MIGRATION_DATABASE_NAME
  ?? 'hsd_test_migration_regression'
if (!/^hsd_test_[a-z0-9_]+$/.test(disposableDatabaseName)) {
  throw new Error('FRESH_MIGRATION_DATABASE_NAME must use the hsd_test_ prefix')
}

const apiRoot = resolve(__dirname, '..')
const migrationRoot = resolve(apiRoot, 'prisma', 'migrations')
const disposableUrl = new URL(controlUrl)
disposableUrl.pathname = `/${disposableDatabaseName}`

const control = new PrismaClient({
  datasources: { db: { url: controlUrl.toString() } },
})

const quoteIdentifier = (value) => `"${value.replaceAll('"', '""')}"`

function runPnpm(args) {
  const command = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
  const result = spawnSync(command, args, {
    cwd: apiRoot,
    env: { ...process.env, DATABASE_URL: disposableUrl.toString() },
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed with exit code ${result.status}`)
  }
}

async function dropDisposableDatabase() {
  await control.$executeRawUnsafe(
    `DROP DATABASE IF EXISTS ${quoteIdentifier(disposableDatabaseName)} WITH (FORCE)`,
  )
}

async function canonicalCenterSnapshot() {
  const client = new PrismaClient({
    datasources: { db: { url: disposableUrl.toString() } },
  })
  try {
    return await client.center.findMany({
      select: { slug: true, name: true, active: true },
      orderBy: { slug: 'asc' },
    })
  } finally {
    await client.$disconnect()
  }
}

async function main() {
  await control.$connect()
  await dropDisposableDatabase()
  await control.$executeRawUnsafe(
    `CREATE DATABASE ${quoteIdentifier(disposableDatabaseName)}`,
  )

  console.info(`Fresh migration database: ${disposableDatabaseName}`)
  runPnpm(['exec', 'prisma', 'migrate', 'deploy', '--schema', 'prisma/schema.prisma'])
  runPnpm(['exec', 'prisma', 'migrate', 'status', '--schema', 'prisma/schema.prisma'])

  runPnpm(['exec', 'tsx', 'src/prisma/seed.ts'])
  const firstSeed = await canonicalCenterSnapshot()
  runPnpm(['exec', 'tsx', 'src/prisma/seed.ts'])
  const secondSeed = await canonicalCenterSnapshot()
  if (JSON.stringify(firstSeed) !== JSON.stringify(secondSeed)) {
    throw new Error('The second seed changed the canonical center snapshot')
  }

  const expectedMigrations = readdirSync(migrationRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right))
  const client = new PrismaClient({
    datasources: { db: { url: disposableUrl.toString() } },
  })
  try {
    const applied = await client.$queryRawUnsafe(
      'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL',
    )
    const appliedMigrations = applied
      .map(({ migration_name: migrationName }) => migrationName)
      .sort((left, right) => left.localeCompare(right))
    if (JSON.stringify(appliedMigrations) !== JSON.stringify(expectedMigrations)) {
      throw new Error('Fresh database migration history does not match the migration directory')
    }
  } finally {
    await client.$disconnect()
  }

  console.info(`Fresh migration regression passed (${expectedMigrations.length} migrations).`)
  console.info(`Double seed snapshot: ${JSON.stringify(secondSeed)}`)
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
  .finally(async () => {
    try {
      await dropDisposableDatabase()
    } finally {
      await control.$disconnect()
    }
  })

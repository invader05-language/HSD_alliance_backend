import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { PrismaClient } from '@prisma/client'
import {
  QA_BEHAVIOR_BOUNDARIES,
  QA_COVERAGE_MANIFEST,
  assertQaCoverageMatchesAppModule,
} from '../src/prisma/qa-coverage'
import { runQaSeed } from '../src/prisma/qa-seed'

const EXPECTED_APP_MODULES = [
  'PrismaModule',
  'AuthModule',
  'MembersModule',
  'AdminAccessModule',
  'OrganizationPositionModule',
  'HomepageModule',
  'RecruitmentModule',
  'AssessmentsModule',
  'CentersModule',
  'ImportsModule',
  'ContentModule',
  'PortalModule',
  'DashboardModule',
  'OutboxModule',
  'MediaModule',
  'UploadsModule',
  'ProjectsModule',
  'ActivitiesModule',
  'RegistrationsModule',
  'GalleriesModule',
  'ResourcesModule',
  'HonorsModule',
  'GrowthModule',
  'HelpModule',
  'RecycleModule',
  'HealthModule',
] as const

describe('QA coverage manifest', () => {
  it('covers every business and support module imported by AppModule', () => {
    const appModuleSource = readFileSync(resolve(process.cwd(), 'src/app.module.ts'), 'utf8')

    expect(Object.keys(QA_COVERAGE_MANIFEST).sort()).toEqual([...EXPECTED_APP_MODULES].sort())
    expect(QA_COVERAGE_MANIFEST.PrismaModule.mode).toBe('behavior')
    expect(QA_COVERAGE_MANIFEST.HealthModule.mode).toBe('behavior')
    expect(QA_BEHAVIOR_BOUNDARIES.storage.mode).toBe('behavior')
    expect(() => assertQaCoverageMatchesAppModule(appModuleSource)).not.toThrow()
  })

  it('rejects a future AppModule import without a coverage entry', () => {
    const source = `
      import { FutureBusinessModule } from './future-business/future-business.module'
      @Module({ imports: [FutureBusinessModule] })
    `

    expect(() => assertQaCoverageMatchesAppModule(source)).toThrow(/FutureBusinessModule/)
  })
})

describe('QA seed safety guards', () => {
  it('rejects any database other than hsd_test without starting a write transaction', async () => {
    const prisma = guardPrisma('hsd')

    await expect(runQaSeed(prisma.client, { QA_SEED_CONFIRMED: 'true' })).rejects.toThrow(/hsd_test/)
    expect(prisma.transaction).not.toHaveBeenCalled()
  })

  it('rejects missing explicit confirmation without starting a write transaction', async () => {
    const prisma = guardPrisma('hsd_test')

    await expect(runQaSeed(prisma.client, {})).rejects.toThrow(/QA_SEED_CONFIRMED/)
    expect(prisma.queryRaw).not.toHaveBeenCalled()
    expect(prisma.transaction).not.toHaveBeenCalled()
  })
})

const testDatabaseUrl = process.env.TEST_DATABASE_URL

describe.skipIf(!testDatabaseUrl)('QA fixture graph integration', () => {
  it('is idempotent and exposes public and administrative relationship reads', async () => {
    const prisma = new PrismaClient({ datasources: { db: { url: testDatabaseUrl } } })
    try {
      const environment = { QA_SEED_CONFIRMED: 'true' }
      const first = await runQaSeed(prisma, environment)
      const firstIdentitySnapshot = await qaIdentitySnapshot(prisma)
      const second = await runQaSeed(prisma, environment)
      const secondIdentitySnapshot = await qaIdentitySnapshot(prisma)

      expect(second).toEqual(first)
      expect(secondIdentitySnapshot).toEqual(firstIdentitySnapshot)

      const publicProject = await prisma.project.findUnique({
        where: { slug: 'qa-public-project' },
        include: {
          publishedRevision: {
            include: { members: { include: { person: true } }, publishedMediaReferences: true },
          },
        },
      })
      expect(publicProject?.publishedRevision?.members[0]?.person.studentId).toMatch(/^qa-/)
      expect(publicProject?.publishedRevision?.publishedMediaReferences).toHaveLength(1)

      const scopedAdmin = await prisma.account.findUnique({
        where: { username: 'qa-center-admin' },
        include: { adminCenter: true, person: { include: { membership: true } } },
      })
      expect(scopedAdmin?.adminCenter?.slug).toBe('qa-baize-development')
      expect(scopedAdmin?.person.membership?.centerId).toBe(scopedAdmin?.adminCenterId)
    } finally {
      await prisma.$disconnect()
    }
  })
})

function guardPrisma(database: string) {
  const queryRaw = vi.fn().mockResolvedValueOnce([{ database }])
  const transaction = vi.fn()
  return {
    client: { $queryRawUnsafe: queryRaw, $transaction: transaction } as never,
    queryRaw,
    transaction,
  }
}

async function qaIdentitySnapshot(prisma: PrismaClient) {
  const [people, centers, content, uploads, honors] = await Promise.all([
    prisma.person.findMany({ where: { studentId: { startsWith: 'qa-' } }, select: { id: true, studentId: true }, orderBy: { studentId: 'asc' } }),
    prisma.center.findMany({ where: { slug: { startsWith: 'qa-' } }, select: { id: true, slug: true }, orderBy: { slug: 'asc' } }),
    prisma.contentDocument.findMany({ where: { slug: { startsWith: 'qa-' } }, select: { id: true, slug: true }, orderBy: { slug: 'asc' } }),
    prisma.upload.findMany({ where: { objectKey: { startsWith: 'qa-seed/' } }, select: { id: true, objectKey: true }, orderBy: { objectKey: 'asc' } }),
    prisma.honor.findMany({ where: { publicId: { startsWith: 'qa-' } }, select: { id: true, publicId: true }, orderBy: { publicId: 'asc' } }),
  ])
  return { people, centers, content, uploads, honors }
}

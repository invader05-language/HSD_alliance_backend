import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { ActivitiesService } from '../src/activities/activities.service'
import { GalleriesService } from '../src/galleries/galleries.service'
import { MediaService } from '../src/media/media.service'
import { PortalService } from '../src/portal/portal.service'
import { ProjectsService } from '../src/projects/projects.service'
import { ResourcesService } from '../src/resources/resources.service'
import {
  QA_BEHAVIOR_BOUNDARIES,
  QA_COVERAGE_MANIFEST,
  appLocalModuleNames,
  assertQaCoverageMatchesAppModule,
} from '../src/prisma/qa-coverage'
import { runQaSeed } from '../src/prisma/qa-seed'
import * as qaSeedModule from '../src/prisma/qa-seed'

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

  it('assigns every coverage entry a unique stable fixture or behavior probe', () => {
    const entries = [...Object.values(QA_COVERAGE_MANIFEST), ...Object.values(QA_BEHAVIOR_BOUNDARIES)] as Array<{
      mode: string
      probe?: { kind: string; key: string }
    }>
    expect(entries.every((entry) => entry.probe?.kind === entry.mode)).toBe(true)
    expect(entries.every((entry) => /^(fixture|behavior):[a-z0-9-]+$/.test(entry.probe?.key ?? ''))).toBe(true)
    expect(new Set(entries.map((entry) => entry.probe?.key)).size).toBe(entries.length)
  })

  it('rejects a future AppModule import without a coverage entry', () => {
    const source = `
      import { FutureBusinessModule } from './future-business/future-business.module'
      @Module({ imports: [FutureBusinessModule] })
    `

    expect(() => assertQaCoverageMatchesAppModule(source)).toThrow(/FutureBusinessModule/)
  })

  it('resolves only local bindings used by the Module imports array through the TypeScript AST', () => {
    const source = `
      import { AlphaModule, BetaModule as RenamedModule, UnusedModule } from './features'
      import { ConfigModule } from '@nestjs/config'
      @Module({ imports: [AlphaModule, RenamedModule, ConfigModule.forRoot()] })
      export class TestAppModule {}
    `

    expect(appLocalModuleNames(source)).toEqual(['AlphaModule', 'BetaModule'])
  })

  it('recognizes a used local dynamic module and ignores an unused local import', () => {
    const source = `
      import { FeatureModule, UnusedModule } from './feature.module'
      @Module({ imports: [FeatureModule.forRoot()] })
      export class TestAppModule {}
    `

    expect(appLocalModuleNames(source)).toEqual(['FeatureModule'])
  })
})

describe('QA seed safety guards', () => {
  it('rejects any database other than hsd_test without starting a write transaction', async () => {
    const prisma = guardPrisma('hsd')

    await expect(runQaSeed(prisma.client, { ALLOW_TEST_SEED: 'true' })).rejects.toThrow(/hsd_test/)
    expect(prisma.transaction).not.toHaveBeenCalled()
  })

  it('rejects missing explicit confirmation without starting a write transaction', async () => {
    const prisma = guardPrisma('hsd_test')

    await expect(runQaSeed(prisma.client, {})).rejects.toThrow(/ALLOW_TEST_SEED/)
    expect(prisma.queryRaw).not.toHaveBeenCalled()
    expect(prisma.transaction).not.toHaveBeenCalled()
  })

  it('rejects the old confirmation alias without querying or writing', async () => {
    const prisma = guardPrisma('hsd_test')

    await expect(runQaSeed(prisma.client, { QA_SEED_CONFIRMED: 'true' } as never)).rejects.toThrow(/ALLOW_TEST_SEED/)
    expect(prisma.queryRaw).not.toHaveBeenCalled()
    expect(prisma.transaction).not.toHaveBeenCalled()
  })

  it.each([
    ['missing last migration', [migration('001_base'), migration('002_constraint')]],
    ['missing constraint-only migration', [migration('001_base'), migration('003_last')]],
    ['checksum drift', [migration('001_base'), migration('002_constraint', 'wrong'), migration('003_last')]],
  ])('rejects %s before a write transaction begins', async (_label, appliedMigrations) => {
    const expectedMigrations = [migration('001_base'), migration('002_constraint'), migration('003_last')]
    const prisma = guardPrisma('hsd_test', appliedMigrations)

    await expect(runQaSeed(
      prisma.client,
      { ALLOW_TEST_SEED: 'true' } as never,
      { migrations: expectedMigrations } as never,
    )).rejects.toThrow(/migration/i)
    expect(prisma.transaction).not.toHaveBeenCalled()
  })

  it('rejects an unfinished migration even when the successful migration set is complete', async () => {
    const expectedMigrations = [migration('001_base'), migration('002_constraint')]
    const prisma = guardPrisma('hsd_test', expectedMigrations, ['003_in_progress'])

    await expect(runQaSeed(
      prisma.client,
      { ALLOW_TEST_SEED: 'true' },
      { migrations: expectedMigrations },
    )).rejects.toThrow(/unfinished migration/i)
    expect(prisma.transaction).not.toHaveBeenCalled()
  })

  it('loads every local migration with its content checksum', () => {
    const manifest = (qaSeedModule as unknown as {
      localMigrationManifest(): Array<{ name: string; checksum: string }>
    }).localMigrationManifest()

    expect(manifest.length).toBeGreaterThan(40)
    expect(manifest.at(-1)?.name).toBe('20260822000200_project_scoped_leadership')
    expect(manifest.every((entry) => /^[a-f0-9]{64}$/.test(entry.checksum))).toBe(true)
  })
})

const testDatabaseUrl = process.env.TEST_DATABASE_URL

describe.skipIf(!testDatabaseUrl).sequential('QA fixture graph integration', () => {
  it('is idempotent and exposes public and administrative relationship reads', async () => {
    const prisma = new PrismaClient({ datasources: { db: { url: testDatabaseUrl } } })
    try {
      const sentinel = await seedNonQaSentinels(prisma)
      const environment = { ALLOW_TEST_SEED: 'true' }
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

      expect(await nonQaSentinelSnapshot(prisma)).toEqual(sentinel)

      const audit = { record: vi.fn() } as never
      const media = new MediaService(prisma as never, audit)
      const projects = new ProjectsService(prisma as never, audit, media)
      const activities = new ActivitiesService(prisma as never, audit, media, undefined as never)
      const galleries = new GalleriesService(prisma as never, audit, media)
      const resources = new ResourcesService(prisma as never, audit, media)
      const portal = new PortalService(prisma as never, audit, media)

      const project = await projects.publicDetail('qa-public-project') as unknown as PublicFixture
      const activity = await activities.publicDetail('qa-public-activity') as unknown as PublicFixture
      const gallery = await galleries.publicDetail('qa-public-gallery') as unknown as PublicFixture
      const publicResource = await resources.publicDetail('qa-public-resource') as unknown as PublicFixture
      expect((await projects.publicList()).items).toContainEqual(project)
      expect((await activities.publicList()).items).toContainEqual(activity)
      expect((await galleries.publicList()).items).toContainEqual(gallery)
      expect((await resources.publicList()).items).toContainEqual(expect.objectContaining({ slug: 'qa-public-resource', access: 'public' }))
      expect(await resources.publicVersion('qa-public-resource', 'qa-public-v1', false)).toEqual(publicResource)
      expect(activity.registrationOpen).toBe(true)
      expect(activity.registrationEndAt).toBe('2099-12-31T23:59:59.000Z')
      expect(gallery.details).toHaveLength(1)

      const publicFixtures = [project, activity, gallery]
      const mediaUrls = publicFixtures.flatMap((fixture) => [fixture.cover, ...fixture.details])
        .flatMap((attachment) => attachment ? [attachment.url] : [])
      expect(mediaUrls.length).toBeGreaterThanOrEqual(5)
      for (const url of mediaUrls) {
        const token = url.split('/').at(-1)!
        await expect(media.publicVariant(token)).resolves.toEqual(expect.objectContaining({ objectKey: expect.stringMatching(/^qa-seed\/safe\//) }))
      }

      const publishedPortal = await portal.publicPortal(new Date('2026-08-23T00:00:00.000Z'))
      expect(publishedPortal.entries).toHaveLength(6)
      expect(publishedPortal.entries.every((entry) => entry.content !== null)).toBe(true)
      expect(publishedPortal.entries.map((entry) => entry.content && (entry.content as { slug?: string }).slug))
        .toEqual(expect.arrayContaining(['qa-public-project', 'qa-public-activity', 'qa-public-gallery', 'qa-public-resource']))
    } finally {
      await prisma.$disconnect()
    }
  })

  it('rejects immutable account and media conflicts and rolls back earlier QA updates', async () => {
    const prisma = new PrismaClient({ datasources: { db: { url: testDatabaseUrl } } })
    const environment = { ALLOW_TEST_SEED: 'true' }
    try {
      const owner = await prisma.account.findUniqueOrThrow({ where: { username: 'qa-owner' } })
      const center = await prisma.center.findUniqueOrThrow({ where: { slug: 'qa-baize-development' } })
      await prisma.account.update({ where: { id: owner.id }, data: { adminLevel: 'ADMIN' } })
      await prisma.center.update({ where: { id: center.id }, data: { active: false } })

      await expect(runQaSeed(prisma, environment)).rejects.toThrow(/relationship conflict/i)
      expect((await prisma.account.findUniqueOrThrow({ where: { id: owner.id } })).adminLevel).toBe('ADMIN')
      expect((await prisma.center.findUniqueOrThrow({ where: { id: center.id } })).active).toBe(false)

      await prisma.account.update({ where: { id: owner.id }, data: { adminLevel: 'OWNER' } })
      await prisma.center.update({ where: { id: center.id }, data: { active: true } })

      const attachment = await prisma.mediaAttachment.findFirstOrThrow({
        where: { upload: { objectKey: 'qa-seed/project-image.bin' } },
      })
      await prisma.mediaAttachment.update({ where: { id: attachment.id }, data: { role: 'DETAIL' } })
      await prisma.center.update({ where: { id: center.id }, data: { active: false } })

      await expect(runQaSeed(prisma, environment)).rejects.toThrow(/relationship conflict/i)
      expect((await prisma.mediaAttachment.findUniqueOrThrow({ where: { id: attachment.id } })).role).toBe('DETAIL')
      expect((await prisma.center.findUniqueOrThrow({ where: { id: center.id } })).active).toBe(false)

      await prisma.mediaAttachment.update({ where: { id: attachment.id }, data: { role: 'COVER' } })
      await prisma.center.update({ where: { id: center.id }, data: { active: true } })
    } finally {
      await prisma.$disconnect()
    }
  })

  it('rejects a non-QA portal singleton and rolls back the whole seed transaction', async () => {
    const prisma = new PrismaClient({ datasources: { db: { url: testDatabaseUrl } } })
    const environment = { ALLOW_TEST_SEED: 'true' }
    try {
      const publication = await prisma.portalPublication.findUniqueOrThrow({ where: { key: 'global' } })
      const nonQaPublisher = await prisma.account.findUniqueOrThrow({ where: { username: 'qa-admin' } })
      const center = await prisma.center.findUniqueOrThrow({ where: { slug: 'qa-baize-development' } })
      await prisma.portalPublication.update({ where: { key: 'global' }, data: { publishedByAccountId: nonQaPublisher.id } })
      await prisma.center.update({ where: { id: center.id }, data: { active: false } })

      await expect(runQaSeed(prisma, environment)).rejects.toThrow(/portal.*ownership|relationship conflict/i)
      expect((await prisma.portalPublication.findUniqueOrThrow({ where: { key: 'global' } })).publishedByAccountId)
        .toBe(nonQaPublisher.id)
      expect((await prisma.center.findUniqueOrThrow({ where: { id: center.id } })).active).toBe(false)

      await prisma.portalPublication.update({ where: { key: 'global' }, data: { publishedByAccountId: publication.publishedByAccountId } })
      await prisma.center.update({ where: { id: center.id }, data: { active: true } })
    } finally {
      await prisma.$disconnect()
    }
  })

  it('updates a proven QA-owned portal singleton through versioned revision CAS', async () => {
    const prisma = new PrismaClient({ datasources: { db: { url: testDatabaseUrl } } })
    try {
      const before = await portalOwnershipSnapshot(prisma)
      await runQaSeed(prisma, { ALLOW_TEST_SEED: 'true' })
      const after = await portalOwnershipSnapshot(prisma)

      expect(after.documentVersion).toBe(before.documentVersion + 1)
      expect(after.publicationVersion).toBe(before.publicationVersion + 1)
      expect(after.revisionId).not.toBe(before.revisionId)
      expect(after.revisionNumber).toBe(before.revisionNumber + 1)
      expect(after.workingCreatorId).toBe(after.actorId)
      expect(after.publishedCreatorId).toBe(after.actorId)
      expect(after.publisherId).toBe(after.actorId)
      expect(after.sourceIds.every((sourceId) => sourceId.startsWith('qa-') || /^[0-9a-f-]{36}$/.test(sourceId))).toBe(true)
    } finally {
      await prisma.$disconnect()
    }
  })

  it('rolls back a changed portal singleton when the final CAS claim loses', async () => {
    const prisma = new PrismaClient({ datasources: { db: { url: testDatabaseUrl } } })
    try {
      const before = await portalOwnershipSnapshot(prisma)
      await expect(runQaSeed(withPortalCasConflict(prisma), { ALLOW_TEST_SEED: 'true' }))
        .rejects.toThrow(/PORTAL_CONTENT_VERSION_CONFLICT/)
      expect(await portalOwnershipSnapshot(prisma)).toEqual(before)
    } finally {
      await prisma.$disconnect()
    }
  })
})

function guardPrisma(
  database: string,
  appliedMigrations: Array<{ name: string; checksum: string }> = [],
  unfinishedMigrations: string[] = [],
) {
  const queryRaw = vi.fn().mockImplementation((query: string) => {
    if (query.includes('current_database')) return Promise.resolve([{ database }])
    if (query.includes('to_regclass')) return Promise.resolve([{ migrationTable: '_prisma_migrations', requiredTable: 'help_documents' }])
    if (query.includes('finished_at IS NULL')) return Promise.resolve(unfinishedMigrations.map((name) => ({ name })))
    if (query.includes('_prisma_migrations')) return Promise.resolve(appliedMigrations)
    throw new Error(`Unexpected QA guard query: ${query}`)
  })
  const transaction = vi.fn()
  return {
    client: { $queryRawUnsafe: queryRaw, $transaction: transaction } as never,
    queryRaw,
    transaction,
  }
}

function migration(name: string, checksum = `${name}-checksum`) {
  return { name, checksum }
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

interface PublicAttachmentFixture { url: string }
interface PublicFixture {
  slug?: string
  cover?: PublicAttachmentFixture | null
  details: PublicAttachmentFixture[]
  registrationOpen?: boolean
  registrationEndAt?: string
}

async function seedNonQaSentinels(prisma: PrismaClient) {
  const center = await prisma.center.create({ data: { slug: 'sentinel-existing-center', name: 'Existing center', active: false } })
  const person = await prisma.person.create({ data: {
    studentId: 'sentinel-existing-person', name: 'Existing person', grade: '2025', className: 'Existing class',
    contact: 'existing@invalid.example', status: 'NOT_ADMITTED', publicProfileEnabled: false,
  } })
  const batch = await prisma.recruitmentBatch.create({ data: {
    name: 'sentinel-existing-batch', startAt: new Date('2101-01-01T00:00:00.000Z'),
    endAt: new Date('2101-12-31T23:59:59.000Z'), lifecycleStatus: 'DRAFT', manualOverride: 'NONE',
  } })
  return { center: center.id, person: person.id, batch: batch.id }
}

async function nonQaSentinelSnapshot(prisma: PrismaClient) {
  const [center, person, batch] = await Promise.all([
    prisma.center.findUniqueOrThrow({ where: { slug: 'sentinel-existing-center' }, select: { id: true } }),
    prisma.person.findUniqueOrThrow({ where: { studentId: 'sentinel-existing-person' }, select: { id: true } }),
    prisma.recruitmentBatch.findFirstOrThrow({ where: { name: 'sentinel-existing-batch' }, select: { id: true } }),
  ])
  return { center: center.id, person: person.id, batch: batch.id }
}

async function portalOwnershipSnapshot(prisma: PrismaClient) {
  const actor = await prisma.account.findUniqueOrThrow({ where: { username: 'qa-owner' }, select: { id: true } })
  const document = await prisma.portalConfigurationDocument.findUniqueOrThrow({
    where: { key: 'global' },
    include: { workingRevision: { include: { entries: true } } },
  })
  const publication = await prisma.portalPublication.findUniqueOrThrow({
    where: { key: 'global' },
    include: { revision: true },
  })
  return {
    actorId: actor.id,
    documentVersion: document.version,
    publicationVersion: publication.version,
    revisionId: document.workingRevision!.id,
    revisionNumber: document.workingRevision!.revisionNumber,
    workingCreatorId: document.workingRevision!.createdByAccountId,
    publishedCreatorId: publication.revision.createdByAccountId,
    publisherId: publication.publishedByAccountId,
    sourceIds: document.workingRevision!.entries.map((entry) => entry.sourceId),
  }
}

function withPortalCasConflict(prisma: PrismaClient) {
  return {
    $queryRawUnsafe: prisma.$queryRawUnsafe.bind(prisma),
    $transaction: <T>(operation: (transaction: never) => Promise<T>) => prisma.$transaction((transaction) => {
      const documentDelegate = new Proxy(transaction.portalConfigurationDocument, {
        get(target, property, receiver) {
          if (property === 'updateMany') return async () => ({ count: 0 })
          const value = Reflect.get(target, property, receiver)
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
      const transactionProxy = new Proxy(transaction, {
        get(target, property, receiver) {
          if (property === 'portalConfigurationDocument') return documentDelegate
          const value = Reflect.get(target, property, receiver)
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
      return operation(transactionProxy as never)
    }),
  }
}

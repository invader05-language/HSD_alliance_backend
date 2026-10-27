import type { INestApplication } from '@nestjs/common'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.factory'
import { DashboardService } from '../src/dashboard/dashboard.service'
import { PrismaService } from '../src/prisma/prisma.service'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'
import { personFixture, resetDatabase } from './helpers/database'
import { createHsdTestPrismaClient } from './helpers/test-database-client'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for dashboard HTTP tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target the hsd_test database')
process.env.DATABASE_URL = testDatabaseUrl
process.env.NODE_ENV = 'test'
process.env.CORS_ORIGIN = testOrigin

describe('authoritative dashboard HTTP read model', () => {
  let app: NestFastifyApplication
  let prisma: PrismaClient

  beforeAll(async () => {
    prisma = createHsdTestPrismaClient(testDatabaseUrl)
    app = await createApp()
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
  })

  beforeEach(async () => resetDatabase(prisma))

  afterAll(async () => {
    await (app as INestApplication).close()
    await prisma.$disconnect()
  })

  async function login(username: string) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { account: username, password: 'safe-password' },
    })
    expect(response.statusCode).toBe(201)
    return { cookie: authCookies(response.headers['set-cookie']) }
  }

  async function seedScopedDashboardRows() {
    const localCenter = await prisma.center.create({
      data: { slug: 'dashboard-local', name: 'Dashboard Local Center' },
    })
    const foreignCenter = await prisma.center.create({
      data: { slug: 'dashboard-foreign', name: 'Dashboard Foreign Center' },
    })
    const admin = await createLoginAccount(prisma, 'dashboard-center-admin', {
      adminLevel: 'ADMIN', adminCenterId: localCenter.id, studentId: 'dashboard-1001',
    })
    const batch = await prisma.recruitmentBatch.create({
      data: {
        name: 'Dashboard Active Recruitment',
        startAt: new Date('2020-01-01T00:00:00.000Z'),
        endAt: new Date('2040-01-01T00:00:00.000Z'),
        lifecycleStatus: 'PUBLISHED',
        openCenters: {
          create: [{ centerId: localCenter.id }, { centerId: foreignCenter.id }],
        },
      },
    })

    for (const [index, center] of [localCenter, foreignCenter].entries()) {
      const person = await prisma.person.create({
        data: personFixture(`dashboard-candidate-${index + 1}`),
      })
      await prisma.recruitmentApplication.create({
        data: {
          batchId: batch.id,
          personId: person.id,
          contact: `candidate-${index + 1}@example.test`,
          acceptsAdjustment: true,
          batchNameSnapshot: batch.name,
          batchVersionAtSubmission: batch.version,
          applicantProfileSnapshot: { name: person.name, studentId: person.studentId },
          centerConfigurationSnapshot: [{ id: center.id, name: center.name }],
          preferences: {
            create: [{ rank: 'FIRST', centerId: center.id, centerSnapshot: { name: center.name } }],
          },
        },
      })
    }

    const contentCenters = [localCenter, localCenter, localCenter, localCenter, localCenter, foreignCenter]
    for (const [index, center] of contentCenters.entries()) {
      const document = await prisma.contentDocument.create({
        data: {
          centerId: center.id,
          slug: `dashboard-content-${index + 1}`,
          kind: 'ARTICLE',
          status: center.id === foreignCenter.id ? 'REVIEW' : 'DRAFT',
          createdByAccountId: admin.id,
        },
      })
      const revision = await prisma.contentRevision.create({
        data: {
          documentId: document.id,
          revisionNumber: 1,
          title: center.id === localCenter.id
            ? `Local dashboard content ${index + 1}`
            : 'Foreign dashboard content',
          summary: 'Dashboard summary',
          blocks: [{ type: 'paragraph', text: 'Dashboard body' }],
          createdByAccountId: admin.id,
        },
      })
      await prisma.contentDocument.update({
        where: { id: document.id },
        data: { workingRevisionId: revision.id },
      })
    }

    await prisma.portalConfigurationDocument.create({ data: { key: 'global' } })
    const published = await prisma.portalConfigurationRevision.create({
      data: { documentId: 'global', revisionNumber: 1, createdByAccountId: admin.id },
    })
    const draft = await prisma.portalConfigurationRevision.create({
      data: { documentId: 'global', revisionNumber: 2, createdByAccountId: admin.id },
    })
    await prisma.portalConfigurationDocument.update({
      where: { key: 'global' }, data: { version: 2, workingRevisionId: draft.id },
    })
    await prisma.portalPublication.create({
      data: {
        key: 'global', revisionId: published.id, publishedByAccountId: admin.id,
        publishedAt: new Date('2030-01-01T00:00:00.000Z'),
      },
    })

    return { admin, localCenter, foreignCenter }
  }

  it('admits a center administrator without exposing or querying portal configuration', async () => {
    const { admin } = await seedScopedDashboardRows()
    const headers = await login(admin.username)
    const applicationPrisma = app.get(PrismaService)
    const portalSummary = vi.spyOn(app.get(DashboardService), 'portalSummary')
    const draftQuery = vi.spyOn(applicationPrisma.portalConfigurationDocument, 'findUnique')
    const publicationQuery = vi.spyOn(applicationPrisma.portalPublication, 'findUnique')

    try {
      const response = await app.inject({ method: 'GET', url: '/api/v1/admin/dashboard', headers })

      expect(response.statusCode).toBe(200)
      const snapshot = response.json()
      expect(snapshot.operator).toMatchObject({
        id: admin.id,
        level: 'admin',
        capabilities: ['recruitment.assessment.edit', 'content.create', 'content.submit_review'],
      })
      expect(snapshot.operator.capabilities).not.toEqual(expect.arrayContaining([
        'portal.configure', 'portal.publish',
      ]))
      expect(snapshot.portal).toBeNull()
      expect(snapshot.recruitment).toMatchObject({
        selection: 'open', applicationCount: 1, assessment: { total: 1, pending: 1 },
      })
      expect(snapshot.tasks).toEqual([
        expect.objectContaining({
          capability: 'recruitment.assessment.edit',
          target: expect.objectContaining({ module: 'recruitment', action: 'assess' }),
        }),
      ])
      expect(snapshot.metrics.find((metric: { id: string }) => metric.id === 'my-work'))
        .toMatchObject({ value: 1 })
      expect(snapshot.content.recent).toHaveLength(4)
      expect(snapshot.content.recent.map((item: { title: string }) => item.title))
        .not.toContain('Foreign dashboard content')
      expect(snapshot.metrics.find((metric: { id: string }) => metric.id === 'content-review'))
        .toMatchObject({ value: 5 })
      expect(snapshot.media).toEqual({ total: 0, processing: 0, failed: 0, reviewPending: 0 })
      const serialized = JSON.stringify(snapshot)
      expect(serialized).not.toContain('draftRevision')
      expect(serialized).not.toContain('publishedRevision')
      expect(portalSummary).not.toHaveBeenCalled()
      expect(draftQuery).not.toHaveBeenCalled()
      expect(publicationQuery).not.toHaveBeenCalled()
    } finally {
      portalSummary.mockRestore()
      draftQuery.mockRestore()
      publicationQuery.mockRestore()
    }
  })

  it('returns the global dirty portal revision summary to an alliance owner', async () => {
    await seedScopedDashboardRows()
    const owner = await createLoginAccount(prisma, 'dashboard-owner', {
      adminLevel: 'OWNER', studentId: 'dashboard-1002',
    })

    const response = await app.inject({
      method: 'GET', url: '/api/v1/admin/dashboard', headers: await login(owner.username),
    })

    expect(response.statusCode).toBe(200)
    expect(response.json().operator.capabilities).toEqual(expect.arrayContaining([
      'portal.configure', 'portal.publish',
    ]))
    expect(response.json().portal).toEqual({
      draftRevision: 2,
      publishedRevision: 1,
      isDirty: true,
    })
    expect(response.json().recruitment).toMatchObject({ applicationCount: 2, assessment: { total: 2 } })
    expect(response.json().content.inReview).toBe(1)
    expect(response.json().content.recent.map((item: { title: string }) => item.title))
      .toContain('Foreign dashboard content')

    const document = (await app.inject({ method: 'GET', url: '/api/docs-json' })).json()
    expect(document.paths['/api/v1/admin/dashboard'].get.responses['200'].content['application/json'].schema)
      .toEqual({ $ref: '#/components/schemas/DashboardResponseDto' })
  })

  it('derives authoritative center-scoped and owner-wide media health from upload and asset rows', async () => {
    const { admin, localCenter, foreignCenter } = await seedScopedDashboardRows()
    const owner = await createLoginAccount(prisma, 'dashboard-media-owner', { adminLevel: 'OWNER', studentId: 'dashboard-media-1001' })
    const checksum = 'a'.repeat(64)
    const createUpload = async (centerId: string, suffix: string, status: 'READY' | 'PROCESSING' | 'FAILED', assetStatus?: 'READY' | 'REVIEW_PENDING') => {
      const upload = await prisma.upload.create({
        data: {
          centerId, createdByAccountId: centerId === localCenter.id ? admin.id : owner.id,
          fileName: `${suffix}.png`, declaredMimeType: 'image/png', declaredByteSize: 16,
          checksumSha256: checksum, kind: 'IMAGE', status, objectKey: `private/${suffix}`,
          storageUploadId: `storage-${suffix}`, expiresAt: new Date('2040-01-01T00:00:00.000Z'),
          ...(status === 'FAILED' ? { failureCode: 'SCAN_FAILED' } : {}),
        },
      })
      if (assetStatus) await prisma.mediaAsset.create({
        data: {
          uploadId: upload.id, centerId, kind: 'IMAGE', mimeType: 'image/png', byteSize: 16,
          checksumSha256: checksum, objectKey: upload.objectKey, safeObjectKey: `safe/${suffix}`,
          thumbnailObjectKey: `safe/${suffix}.thumbnail`, status: assetStatus,
        },
      })
    }
    await createUpload(localCenter.id, 'local-ready', 'READY', 'READY')
    await createUpload(localCenter.id, 'local-review', 'READY', 'REVIEW_PENDING')
    await createUpload(localCenter.id, 'local-processing', 'PROCESSING')
    await createUpload(localCenter.id, 'local-failed', 'FAILED')
    await createUpload(foreignCenter.id, 'foreign-ready', 'READY', 'READY')

    const adminSnapshot = (await app.inject({ method: 'GET', url: '/api/v1/admin/dashboard', headers: await login(admin.username) })).json()
    expect(adminSnapshot.media).toEqual({ total: 4, processing: 1, failed: 1, reviewPending: 1 })

    const ownerSnapshot = (await app.inject({ method: 'GET', url: '/api/v1/admin/dashboard', headers: await login(owner.username) })).json()
    expect(ownerSnapshot.media).toEqual({ total: 5, processing: 1, failed: 1, reviewPending: 1 })
  })

  it('selects open, paused, newest unfinished closed, nearest upcoming, then no batch in exact order', async () => {
    const owner = await createLoginAccount(prisma, 'dashboard-priority-owner', {
      adminLevel: 'OWNER', studentId: 'dashboard-1003',
    })
    const createBatch = (input: {
      name: string
      startAt: string
      endAt: string
      lifecycleStatus?: 'PUBLISHED' | 'CLOSED'
      manualOverride?: 'NONE' | 'PAUSED'
    }) => prisma.recruitmentBatch.create({
      data: {
        name: input.name,
        startAt: new Date(input.startAt),
        endAt: new Date(input.endAt),
        lifecycleStatus: input.lifecycleStatus ?? 'PUBLISHED',
        manualOverride: input.manualOverride ?? 'NONE',
      },
    })
    const open = await createBatch({
      name: 'Open', startAt: '2020-01-01T00:00:00.000Z', endAt: '2028-01-01T00:00:00.000Z',
    })
    const paused = await createBatch({
      name: 'Paused', startAt: '2040-01-01T00:00:00.000Z', endAt: '2041-01-01T00:00:00.000Z',
      manualOverride: 'PAUSED',
    })
    const newestClosed = await createBatch({
      name: 'Newest unfinished', startAt: '2023-01-01T00:00:00.000Z', endAt: '2025-01-01T00:00:00.000Z',
      lifecycleStatus: 'CLOSED',
    })
    const olderClosed = await createBatch({
      name: 'Older unfinished', startAt: '2022-01-01T00:00:00.000Z', endAt: '2024-01-01T00:00:00.000Z',
      lifecycleStatus: 'CLOSED',
    })
    const nearestUpcoming = await createBatch({
      name: 'Nearest upcoming', startAt: '2030-01-01T00:00:00.000Z', endAt: '2030-02-01T00:00:00.000Z',
    })
    const fartherUpcoming = await createBatch({
      name: 'Farther upcoming', startAt: '2031-01-01T00:00:00.000Z', endAt: '2031-02-01T00:00:00.000Z',
    })
    const pendingApplicationIds: string[] = []
    const center = await prisma.center.create({ data: { slug: 'dashboard-priority', name: 'Dashboard priority' } })
    for (const [index, batch] of [newestClosed, olderClosed].entries()) {
      const person = await prisma.person.create({ data: personFixture(`dashboard-priority-${index}`) })
      const application = await prisma.recruitmentApplication.create({
        data: {
          batchId: batch.id,
          personId: person.id,
          contact: `priority-${index}@example.test`,
          acceptsAdjustment: false,
          batchNameSnapshot: batch.name,
          batchVersionAtSubmission: batch.version,
          applicantProfileSnapshot: { name: person.name, studentId: person.studentId },
          centerConfigurationSnapshot: [],
          preferences: { create: { rank: 'FIRST', centerId: center.id, centerSnapshot: {} } },
        },
      })
      pendingApplicationIds.push(application.id)
    }
    const headers = await login(owner.username)
    const selected = async () => (await app.inject({
      method: 'GET', url: '/api/v1/admin/dashboard', headers,
    })).json().recruitment

    expect(await selected()).toMatchObject({ selection: 'open', batch: { id: open.id } })
    await prisma.recruitmentBatch.update({
      where: { id: open.id }, data: { lifecycleStatus: 'CLOSED', manualOverride: 'FORCE_CLOSED' },
    })
    expect(await selected()).toMatchObject({ selection: 'paused', batch: { id: paused.id } })
    await prisma.recruitmentBatch.update({
      where: { id: paused.id }, data: { lifecycleStatus: 'CLOSED', manualOverride: 'FORCE_CLOSED' },
    })
    expect(await selected()).toMatchObject({
      selection: 'unfinished-work', batch: { id: newestClosed.id },
    })
    await prisma.recruitmentApplication.updateMany({
      where: { id: { in: pendingApplicationIds } }, data: { status: 'WITHDRAWN' },
    })
    expect(await selected()).toMatchObject({
      selection: 'upcoming', batch: { id: nearestUpcoming.id },
    })
    await prisma.recruitmentBatch.updateMany({
      where: { id: { in: [nearestUpcoming.id, fartherUpcoming.id] } }, data: { lifecycleStatus: 'ARCHIVED' },
    })
    expect(await selected()).toBeNull()
  })
})

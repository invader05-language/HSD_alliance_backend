import { type INestApplication } from '@nestjs/common'
import { createHash } from 'node:crypto'
import { ContentKind, ContentStatus, Prisma, PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuditService } from '../src/audit/audit.service'
import { createApp } from '../src/app.factory'
import { PrismaService } from '../src/prisma/prisma.service'
import { PortalService } from '../src/portal/portal.service'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'
import { resetDatabase } from './helpers/database'
import { createHsdTestPrismaClient } from './helpers/test-database-client'
import { assertOpaqueRequestId } from './helpers/request-id'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for portal HTTP tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target the hsd_test database')
process.env.DATABASE_URL = testDatabaseUrl
process.env.NODE_ENV = 'test'
process.env.CORS_ORIGIN = testOrigin
process.env.OBJECT_STORAGE_DRIVER = 'memory'
process.env.MEDIA_SCANNER_DRIVER = 'memory'

interface AuthHeaders { cookie: string; origin: string; 'x-csrf-token': string; 'x-request-id': string }

describe('portal configuration HTTP integration', () => {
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

  async function login(username: string): Promise<AuthHeaders> {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { account: username, password: 'safe-password' },
    })
    expect(response.statusCode).toBe(201)
    return {
      cookie: authCookies(response.headers['set-cookie']),
      origin: testOrigin,
      'x-csrf-token': response.json().csrfToken as string,
      'x-request-id': `portal-${username}`,
    }
  }

  async function publishedContent(input: {
    actorId: string
    centerId: string
    slug: string
    kind: 'FLASH' | 'ARTICLE' | 'NOTICE'
    publishedAt: string
    expiresAt?: string
  }) {
    const document = await prisma.contentDocument.create({
      data: {
        centerId: input.centerId,
        slug: input.slug,
        kind: ContentKind[input.kind],
        createdByAccountId: input.actorId,
      },
    })
    const revision = await prisma.contentRevision.create({
      data: {
        documentId: document.id,
        revisionNumber: 1,
        title: `${input.slug} title`,
        summary: input.kind === 'FLASH' ? null : `${input.slug} summary`,
        tag: input.kind === 'FLASH' ? 'update' : null,
        internalTarget: input.kind === 'FLASH' ? `/internal/${input.slug}` : null,
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
        blocks: input.kind === 'FLASH' ? [] : [{ type: 'paragraph', text: `${input.slug} body` }],
        internalNote: `private ${input.slug}`,
        createdByAccountId: input.actorId,
      },
    })
    return prisma.contentDocument.update({
      where: { id: document.id },
      data: {
        status: ContentStatus.PUBLISHED,
        workingRevisionId: revision.id,
        publishedRevisionId: revision.id,
        publishedAt: new Date(input.publishedAt),
        publishedByAccountId: input.actorId,
      },
    })
  }

  async function publishedCatalogCandidates(input: { actorId: string; centerId: string }) {
    const publishedAt = new Date('2030-01-03T00:00:00.000Z')
    const project = await prisma.project.create({
      data: { centerId: input.centerId, slug: 'typed-project', status: 'PUBLISHED', displayOrder: 1, createdByAccountId: input.actorId, publishedAt },
    })
    const projectMember = await prisma.person.create({ data: { studentId: 'typed-project-member', name: 'Typed project member', grade: '2030', className: 'Software 1', status: 'FORMAL_MEMBER' } })
    await prisma.centerMembership.create({ data: { centerId: input.centerId, personId: projectMember.id, source: 'DIRECT_ENTRY' } })
    const projectRevision = await prisma.projectRevision.create({
      data: {
        projectId: project.id, revisionNumber: 1, title: 'Typed project', category: 'AI_APPLICATION', year: '2030',
        description: 'Published project', achievement: 'Achievement', projectStage: 'Published', challenge: 'Challenge',
        solution: 'Solution', createdByAccountId: input.actorId,
        publicSnapshot: { slug: project.slug, title: 'Typed project', category: 'AI_APPLICATION', description: 'Published project', displayOrder: 1, members: [{ name: 'Typed project member' }], memberCount: 1, cover: { url: '/project-cover' }, details: [] },
      },
    })
    await prisma.projectRevisionMember.create({ data: { revisionId: projectRevision.id, personId: projectMember.id, sortOrder: 0 } })
    await prisma.project.update({ where: { id: project.id }, data: { workingRevisionId: projectRevision.id, publishedRevisionId: projectRevision.id } })

    const activity = await prisma.activity.create({
      data: { centerId: input.centerId, slug: 'typed-activity', status: 'PUBLISHED', createdByAccountId: input.actorId, publishedAt },
    })
    const activityRevision = await prisma.activityRevision.create({
      data: {
        activityId: activity.id, revisionNumber: 1, title: 'Typed activity', type: 'Workshop', date: '2030-01-03',
        time: '09:00', location: 'Campus', summary: 'Published activity', content: 'Activity details', agenda: ['Welcome'],
        registrationEndAt: new Date('2030-02-01T00:00:00.000Z'), createdByAccountId: input.actorId,
        publicSnapshot: { slug: activity.slug, title: 'Typed activity', summary: 'Published activity', cover: { url: '/activity-cover' } },
      },
    })
    await prisma.activity.update({ where: { id: activity.id }, data: { workingRevisionId: activityRevision.id, publishedRevisionId: activityRevision.id } })

    const gallery = await prisma.gallery.create({
      data: { centerId: input.centerId, slug: 'typed-gallery', status: 'PUBLISHED', createdByAccountId: input.actorId, publishedAt },
    })
    const galleryRevision = await prisma.galleryRevision.create({
      data: {
        galleryId: gallery.id, revisionNumber: 1, title: 'Typed gallery', description: 'Published gallery',
        detailAttachmentIds: ['typed-gallery-cover'], createdByAccountId: input.actorId,
        publicSnapshot: { slug: gallery.slug, title: 'Typed gallery', description: 'Published gallery', cover: { url: '/gallery-cover' }, details: [{ url: '/gallery-cover' }] },
      },
    })
    await prisma.gallery.update({ where: { id: gallery.id }, data: { workingRevisionId: galleryRevision.id, publishedRevisionId: galleryRevision.id } })

    const resource = await prisma.resource.create({
      data: { centerId: input.centerId, slug: 'typed-resource', title: 'Typed resource', summary: 'Published resource', kind: 'ARTICLE', format: 'WEB', status: 'PUBLISHED', createdByAccountId: input.actorId, publishedAt },
    })
    const resourceVersion = await prisma.resourceVersion.create({
      data: {
        resourceId: resource.id, revisionNumber: 1, versionLabel: 'v1.0', content: 'Resource details', access: 'PUBLIC',
        availability: 'AVAILABLE', createdByAccountId: input.actorId,
        publicSnapshot: { slug: resource.slug, title: resource.title, summary: resource.summary, content: 'Resource details' },
      },
    })
    await prisma.resource.update({ where: { id: resource.id }, data: { workingVersionId: resourceVersion.id, publishedVersionId: resourceVersion.id } })

    return { project, activity, gallery, resource }
  }

  it('keeps portal capabilities separate from center administrator dashboard access', async () => {
    const center = await prisma.center.create({ data: { slug: 'capability-center', name: 'Capability Center' } })
    const admin = await createLoginAccount(prisma, 'portal-capability-admin', {
      adminLevel: 'ADMIN', adminCenterId: center.id, studentId: 'portal-1000',
    })
    const owner = await createLoginAccount(prisma, 'portal-capability-owner', {
      adminLevel: 'OWNER', studentId: 'portal-1000-owner',
    })
    const adminHeaders = await login(admin.username)
    const ownerHeaders = await login(owner.username)
    const adminSession = await app.inject({ method: 'GET', url: '/api/v1/auth/session', headers: adminHeaders })
    const ownerSession = await app.inject({ method: 'GET', url: '/api/v1/auth/session', headers: ownerHeaders })

    expect(adminSession.statusCode).toBe(200)
    expect(adminSession.json().account.capabilities).not.toContain('portal.configure')
    expect(adminSession.json().account.capabilities).not.toContain('portal.publish')
    expect(ownerSession.json().account.capabilities).toEqual(expect.arrayContaining(['portal.configure', 'portal.publish']))
  })

  it('denies every portal operation before portal data queries and lets an owner publish the global draft', async () => {
    const center = await prisma.center.create({ data: { slug: 'portal-content-center', name: 'Portal Content Center' } })
    const centerAdmin = await createLoginAccount(prisma, 'portal-center-admin', {
      adminLevel: 'ADMIN', adminCenterId: center.id, studentId: 'portal-1001',
    })
    const owner = await createLoginAccount(prisma, 'portal-owner', {
      adminLevel: 'OWNER', studentId: 'portal-1002',
    })
    await publishedContent({ actorId: owner.id, centerId: center.id, slug: 'portal-news', kind: 'ARTICLE', publishedAt: '2030-01-01T00:00:00.000Z' })
    const adminHeaders = await login(centerAdmin.username)
    const ownerHeaders = await login(owner.username)
    const portal = app.get(PortalService)
    const readDraft = vi.spyOn(portal, 'readDraft')
    const saveDraft = vi.spyOn(portal, 'saveDraft')
    const publishDraft = vi.spyOn(portal, 'publishDraft')

    try {
      for (const request of [
        { method: 'GET' as const, url: '/api/v1/admin/portal/configuration/draft' },
        { method: 'GET' as const, url: '/api/v1/admin/portal/configuration/preview' },
        {
          method: 'PUT' as const, url: '/api/v1/admin/portal/configuration/draft',
          payload: { expectedVersion: 0, entries: [] },
        },
        {
          method: 'POST' as const, url: '/api/v1/admin/portal/configuration/publish',
          payload: { expectedVersion: 1, confirmed: true },
        },
      ]) {
        const denied = await app.inject({ ...request, headers: adminHeaders })
        expect(denied.statusCode).toBe(403)
        expect(denied.json().code).toBe('PORTAL_CONTENT_PERMISSION_REQUIRED')
      }
      expect(readDraft).not.toHaveBeenCalled()
      expect(saveDraft).not.toHaveBeenCalled()
      expect(publishDraft).not.toHaveBeenCalled()
    } finally {
      readDraft.mockRestore()
      saveDraft.mockRestore()
      publishDraft.mockRestore()
    }

    const empty = await app.inject({
      method: 'GET', url: '/api/v1/admin/portal/configuration/draft', headers: ownerHeaders,
    })
    expect(empty.statusCode).toBe(200)
    expect(empty.json()).toEqual({ version: 0, entries: [], visuals: {} })
    const saved = await app.inject({
      method: 'PUT', url: '/api/v1/admin/portal/configuration/draft', headers: ownerHeaders,
      payload: { expectedVersion: 0, entries: [{ slot: 'news', position: 1, contentSlug: 'portal-news' }] },
    })
    expect(saved.statusCode).toBe(200)
    expect(saved.json()).toMatchObject({
      version: 1,
      entries: [{
        slot: 'news',
        position: 1,
        reference: { entityType: 'article', sourceId: expect.any(String) },
        content: { slug: 'portal-news', kind: 'article' },
      }],
      visuals: {},
    })
    expect(saved.json()).not.toHaveProperty('centerSlug')
    const preview = await app.inject({
      method: 'GET', url: '/api/v1/admin/portal/configuration/preview', headers: ownerHeaders,
    })
    expect(preview.statusCode).toBe(200)
    expect(preview.json()).toEqual(saved.json())
    const published = await app.inject({
      method: 'POST', url: '/api/v1/admin/portal/configuration/publish', headers: ownerHeaders,
      payload: { expectedVersion: 1, confirmed: true },
    })
    expect(published.statusCode).toBe(201)
    expect(published.json()).toMatchObject({ version: 2, publishedAt: expect.any(String), visuals: {} })
    expect(published.json()).not.toHaveProperty('centerSlug')
    const publicPortal = await app.inject({ method: 'GET', url: '/api/v1/public/portal' })
    expect(publicPortal.statusCode).toBe(200)
    expect(publicPortal.json().entries[0]).toMatchObject({
      slot: 'news', position: 1, content: { slug: 'portal-news' },
    })
  })

  it('rechecks portal capability inside the service before querying the global draft', async () => {
    const center = await prisma.center.create({ data: { slug: 'direct-service-center', name: 'Direct Service Center' } })
    const admin = await createLoginAccount(prisma, 'portal-direct-service-admin', {
      adminLevel: 'ADMIN', adminCenterId: center.id, studentId: 'portal-1003',
    })
    const draftQuery = vi.fn()
    const publicationQuery = vi.fn()
    const tx = {
      account: { findUnique: vi.fn().mockResolvedValue({
        status: 'ENABLED', adminLevel: 'ADMIN', adminCenterId: center.id, mustChangePassword: false,
      }) },
      portalConfigurationDocument: { findUnique: draftQuery },
      portalPublication: { findUnique: publicationQuery },
    }
    const fakePrisma = { $transaction: (operation: (transaction: typeof tx) => unknown) => operation(tx) }
    const portal = new PortalService(fakePrisma as unknown as PrismaService, {} as AuditService)

    await expect(portal.readDraft(admin.id)).rejects.toMatchObject({
      code: 'PORTAL_CONTENT_PERMISSION_REQUIRED', status: 403,
    })
    await expect(portal.publishDraft({ id: admin.id, requestId: 'direct-denied' }, {
      expectedVersion: 1, confirmed: true,
    })).rejects.toMatchObject({ code: 'PORTAL_CONTENT_PERMISSION_REQUIRED', status: 403 })
    expect(draftQuery).not.toHaveBeenCalled()
    expect(publicationQuery).not.toHaveBeenCalled()
  })

  it('prevents non-owner publication and missing stale or unconfirmed versions from changing public state or audit history', async () => {
    const center = await prisma.center.create({ data: { slug: 'version-center', name: 'Version Center' } })
    const admin = await createLoginAccount(prisma, 'portal-version-admin', {
      adminLevel: 'ADMIN', adminCenterId: center.id, studentId: 'portal-1010',
    })
    const owner = await createLoginAccount(prisma, 'portal-version-owner', {
      adminLevel: 'OWNER', studentId: 'portal-1011',
    })
    await publishedContent({ actorId: owner.id, centerId: center.id, slug: 'version-news', kind: 'NOTICE', publishedAt: '2030-01-01T00:00:00.000Z' })
    const adminHeaders = await login(admin.username)
    const ownerHeaders = await login(owner.username)
    const saved = await app.inject({
      method: 'PUT', url: '/api/v1/admin/portal/configuration/draft', headers: ownerHeaders,
      payload: { expectedVersion: 0, entries: [{ slot: 'news', position: 1, contentSlug: 'version-news' }] },
    })
    expect(saved.statusCode).toBe(200)
    const auditsBefore = await prisma.auditEvent.count()

    for (const payload of [
      { entries: [] },
      { expectedVersion: 0, entries: [] },
    ]) {
      const deniedSave = await app.inject({
        method: 'PUT', url: '/api/v1/admin/portal/configuration/draft',
        headers: adminHeaders, payload,
      })
      expect(deniedSave.statusCode).toBe(403)
      expect(deniedSave.json().code).toBe('PORTAL_CONTENT_PERMISSION_REQUIRED')
      expect(await prisma.auditEvent.count()).toBe(auditsBefore)
    }

    const attempts = [
      { headers: adminHeaders, payload: { expectedVersion: 1, confirmed: true }, status: 403, code: 'PORTAL_CONTENT_PERMISSION_REQUIRED' },
      { headers: ownerHeaders, payload: { confirmed: true }, status: 409, code: 'PORTAL_CONTENT_VERSION_CONFLICT' },
      { headers: ownerHeaders, payload: { expectedVersion: 99, confirmed: true }, status: 409, code: 'PORTAL_CONTENT_VERSION_CONFLICT' },
      { headers: ownerHeaders, payload: { expectedVersion: 1, confirmed: false }, status: 422, code: 'PORTAL_CONFIG_PUBLICATION_FAILED' },
      { headers: ownerHeaders, payload: { expectedVersion: 1 }, status: 400, code: 'VALIDATION_FAILED' },
    ]
    for (const attempt of attempts) {
      const response = await app.inject({
        method: 'POST', url: '/api/v1/admin/portal/configuration/publish',
        headers: attempt.headers, payload: attempt.payload,
      })
      expect(response.statusCode).toBe(attempt.status)
      expect(response.json().code).toBe(attempt.code)
      expect(await prisma.auditEvent.count()).toBe(auditsBefore)
      expect((await app.inject({ method: 'GET', url: '/api/v1/public/portal' })).json())
        .toEqual({ publishedAt: null, entries: [] })
    }
  })

  it('prevents invalid slot types duplicate references and capacity overflow from creating a draft or audit event', async () => {
    const center = await prisma.center.create({ data: { slug: 'invalid-center', name: 'Invalid Center' } })
    const owner = await createLoginAccount(prisma, 'portal-invalid-owner', {
      adminLevel: 'OWNER', studentId: 'portal-1020',
    })
    await publishedContent({ actorId: owner.id, centerId: center.id, slug: 'invalid-flash', kind: 'FLASH', publishedAt: '2030-01-01T00:00:00.000Z' })
    await publishedContent({ actorId: owner.id, centerId: center.id, slug: 'invalid-news', kind: 'ARTICLE', publishedAt: '2030-01-02T00:00:00.000Z' })
    const headers = await login(owner.username)
    const auditsBefore = await prisma.auditEvent.count()
    const invalidEntries = [
      [{ slot: 'news', position: 1, contentSlug: 'invalid-flash' }],
      [{ slot: 'flash', position: 1, contentSlug: 'invalid-news' }],
      [
        { slot: 'news', position: 1, contentSlug: 'invalid-news' },
        { slot: 'news', position: 2, contentSlug: 'invalid-news' },
      ],
      [{ slot: 'news', position: 4, contentSlug: 'invalid-news' }],
    ]
    for (const entries of invalidEntries) {
      const response = await app.inject({
        method: 'PUT', url: '/api/v1/admin/portal/configuration/draft', headers,
        payload: { expectedVersion: 0, entries },
      })
      expect(response.statusCode).toBe(422)
      expect(response.json().code).toBe('PORTAL_CONFIG_INVALID_REFERENCE')
      expect(await prisma.auditEvent.count()).toBe(auditsBefore)
    }
    const invalidSlot = await app.inject({
      method: 'PUT', url: '/api/v1/admin/portal/configuration/draft', headers,
      payload: {
        expectedVersion: 0,
        entries: [{ slot: 'projects', position: 1, contentSlug: 'invalid-news' }],
      },
    })
    expect(invalidSlot.statusCode).toBe(422)
    expect(invalidSlot.json().code).toBe('PORTAL_CONFIG_INVALID_REFERENCE')
    expect(await prisma.auditEvent.count()).toBe(auditsBefore)
    expect((await app.inject({
      method: 'GET', url: '/api/v1/admin/portal/configuration/draft', headers,
    })).json()).toEqual({ version: 0, entries: [], visuals: {} })
  })

  it('accepts typed references for every portal catalog slot', async () => {
    const center = await prisma.center.create({ data: { slug: 'typed-slots-center', name: 'Typed slots center' } })
    const owner = await createLoginAccount(prisma, 'portal-typed-slots-owner', {
      adminLevel: 'OWNER', studentId: 'portal-1021',
    })
    const flash = await publishedContent({ actorId: owner.id, centerId: center.id, slug: 'typed-flash', kind: 'FLASH', publishedAt: '2030-01-01T00:00:00.000Z' })
    const news = await publishedContent({ actorId: owner.id, centerId: center.id, slug: 'typed-news', kind: 'ARTICLE', publishedAt: '2030-01-02T00:00:00.000Z' })
    const { project, activity, gallery, resource } = await publishedCatalogCandidates({ actorId: owner.id, centerId: center.id })
    const headers = await login(owner.username)

    const saved = await app.inject({
      method: 'PUT', url: '/api/v1/admin/portal/configuration/draft', headers,
      payload: {
        expectedVersion: 0,
        entries: [
          { slot: 'flash', position: 1, entityType: 'flash', sourceId: flash.id },
          { slot: 'news', position: 1, entityType: 'article', sourceId: news.id },
          { slot: 'projects', position: 1, entityType: 'project', sourceId: project.slug },
          { slot: 'activities', position: 1, entityType: 'activity', sourceId: activity.slug },
          { slot: 'gallery', position: 1, entityType: 'gallery', sourceId: gallery.slug },
          { slot: 'resources', position: 1, entityType: 'resource', sourceId: resource.slug },
        ],
      },
    })

    expect(saved.statusCode, saved.body).toBe(200)
    expect(saved.json().entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ slot: 'news', reference: { entityType: 'article', sourceId: news.id } }),
      expect.objectContaining({ slot: 'flash', reference: { entityType: 'flash', sourceId: flash.id } }),
    ]))
    expect(saved.json().entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ slot: 'activities', content: expect.objectContaining({ publishedAt: activity.publishedAt!.toISOString() }) }),
      expect.objectContaining({ slot: 'gallery', content: expect.objectContaining({ publishedAt: gallery.publishedAt!.toISOString() }) }),
    ]))
  })

  it('rejects typed catalog candidates that are not published and available', async () => {
    const center = await prisma.center.create({ data: { slug: 'unavailable-typed-center', name: 'Unavailable typed center' } })
    const owner = await createLoginAccount(prisma, 'portal-unavailable-typed-owner', {
      adminLevel: 'OWNER', studentId: 'portal-1022',
    })
    const { project, activity, gallery, resource } = await publishedCatalogCandidates({ actorId: owner.id, centerId: center.id })
    await prisma.project.update({ where: { id: project.id }, data: { status: 'OFFLINE' } })
    await prisma.activity.update({ where: { id: activity.id }, data: { status: 'DRAFT' } })
    await prisma.gallery.update({ where: { id: gallery.id }, data: { status: 'OFFLINE' } })
    await prisma.resourceVersion.updateMany({ where: { resourceId: resource.id }, data: { availability: 'UNAVAILABLE' } })
    const headers = await login(owner.username)
    const unavailableEntries = [
      { slot: 'projects', entityType: 'project', sourceId: project.slug },
      { slot: 'activities', entityType: 'activity', sourceId: activity.slug },
      { slot: 'gallery', entityType: 'gallery', sourceId: gallery.slug },
      { slot: 'resources', entityType: 'resource', sourceId: resource.slug },
    ] as const

    for (const entry of unavailableEntries) {
      const rejected = await app.inject({
        method: 'PUT', url: '/api/v1/admin/portal/configuration/draft', headers,
        payload: { expectedVersion: 0, entries: [{ ...entry, position: 1 }] },
      })
      expect(rejected.statusCode, rejected.body).toBe(422)
      expect(rejected.json().code).toBe('PORTAL_CONFIG_INVALID_REFERENCE')
    }
  })

  it('keeps the persisted typed reference and reports why an admin entry is no longer available', async () => {
    const center = await prisma.center.create({ data: { slug: 'invalid-reference-center', name: 'Invalid reference center' } })
    const owner = await createLoginAccount(prisma, 'portal-invalid-reference-owner', {
      adminLevel: 'OWNER', studentId: 'portal-1024',
    })
    const candidate = await publishedContent({
      actorId: owner.id, centerId: center.id, slug: 'invalid-reference-news', kind: 'ARTICLE',
      publishedAt: '2030-01-01T00:00:00.000Z',
    })
    const headers = await login(owner.username)
    const saved = await app.inject({
      method: 'PUT', url: '/api/v1/admin/portal/configuration/draft', headers,
      payload: {
        expectedVersion: 0,
        entries: [{ slot: 'news', position: 1, entityType: 'article', sourceId: candidate.id }],
      },
    })
    expect(saved.statusCode, saved.body).toBe(200)
    expect(saved.json().entries[0].content).toMatchObject({ slug: candidate.slug })

    await prisma.contentDocument.update({ where: { id: candidate.id }, data: { status: ContentStatus.OFFLINE } })
    const draft = await app.inject({ method: 'GET', url: '/api/v1/admin/portal/configuration/draft', headers })
    expect(draft.statusCode, draft.body).toBe(200)
    expect(draft.json().entries).toEqual([{
      slot: 'news', position: 1, content: null,
      reference: { entityType: 'article', sourceId: candidate.id },
      invalidReason: 'SOURCE_UNAVAILABLE',
    }])
  })

  it('allows repairing one slot while preserving another stale reference for later cleanup', async () => {
    const center = await prisma.center.create({ data: { slug: 'repair-reference-center', name: 'Repair Reference Center' } })
    const owner = await createLoginAccount(prisma, 'portal-repair-reference-owner', {
      adminLevel: 'OWNER', studentId: 'portal-1025',
    })
    const first = await publishedContent({ actorId: owner.id, centerId: center.id, slug: 'repair-first', kind: 'ARTICLE', publishedAt: '2030-01-01T00:00:00.000Z' })
    const stale = await publishedContent({ actorId: owner.id, centerId: center.id, slug: 'repair-stale', kind: 'NOTICE', publishedAt: '2030-01-02T00:00:00.000Z' })
    const replacement = await publishedContent({ actorId: owner.id, centerId: center.id, slug: 'repair-replacement', kind: 'ARTICLE', publishedAt: '2030-01-03T00:00:00.000Z' })
    const headers = await login(owner.username)

    const initial = await app.inject({
      method: 'PUT', url: '/api/v1/admin/portal/configuration/draft', headers,
      payload: {
        expectedVersion: 0,
        entries: [
          { slot: 'news', position: 1, entityType: 'article', sourceId: first.id },
          { slot: 'news', position: 2, entityType: 'notice', sourceId: stale.id },
        ],
      },
    })
    expect(initial.statusCode, initial.body).toBe(200)

    await prisma.contentDocument.update({ where: { id: stale.id }, data: { status: ContentStatus.OFFLINE } })
    const repaired = await app.inject({
      method: 'PUT', url: '/api/v1/admin/portal/configuration/draft', headers,
      payload: {
        expectedVersion: initial.json().version,
        entries: [
          { slot: 'news', position: 1, entityType: 'article', sourceId: replacement.id },
          { slot: 'news', position: 2, entityType: 'notice', sourceId: stale.id },
        ],
      },
    })
    expect(repaired.statusCode, repaired.body).toBe(200)
    expect(repaired.json().entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ position: 1, content: expect.objectContaining({ slug: replacement.slug }) }),
      expect.objectContaining({ position: 2, content: null, invalidReason: 'SOURCE_UNAVAILABLE' }),
    ]))
  })

  it('enforces every typed slot capacity and prohibits duplicate references across the catalog', async () => {
    const center = await prisma.center.create({ data: { slug: 'typed-limits-center', name: 'Typed limits center' } })
    const owner = await createLoginAccount(prisma, 'portal-typed-limits-owner', {
      adminLevel: 'OWNER', studentId: 'portal-1023',
    })
    const flash = await publishedContent({ actorId: owner.id, centerId: center.id, slug: 'limits-flash', kind: 'FLASH', publishedAt: '2030-01-01T00:00:00.000Z' })
    const flashTwo = await publishedContent({ actorId: owner.id, centerId: center.id, slug: 'limits-flash-two', kind: 'FLASH', publishedAt: '2030-01-02T00:00:00.000Z' })
    const flashThree = await publishedContent({ actorId: owner.id, centerId: center.id, slug: 'limits-flash-three', kind: 'FLASH', publishedAt: '2030-01-03T00:00:00.000Z' })
    const news = await publishedContent({ actorId: owner.id, centerId: center.id, slug: 'limits-news', kind: 'ARTICLE', publishedAt: '2030-01-02T00:00:00.000Z' })
    const { project, activity, gallery, resource } = await publishedCatalogCandidates({ actorId: owner.id, centerId: center.id })
    const headers = await login(owner.username)
    const overflowEntries = [
      { slot: 'flash', position: 4, entityType: 'flash', sourceId: flash.id },
      { slot: 'news', position: 4, entityType: 'article', sourceId: news.id },
      { slot: 'projects', position: 5, entityType: 'project', sourceId: project.slug },
      { slot: 'activities', position: 4, entityType: 'activity', sourceId: activity.slug },
      { slot: 'gallery', position: 4, entityType: 'gallery', sourceId: gallery.slug },
      { slot: 'resources', position: 4, entityType: 'resource', sourceId: resource.slug },
    ] as const

    for (const entry of overflowEntries) {
      const rejected = await app.inject({
        method: 'PUT', url: '/api/v1/admin/portal/configuration/draft', headers,
        payload: { expectedVersion: 0, entries: [entry] },
      })
      expect(rejected.statusCode, rejected.body).toBe(422)
      expect(rejected.json().code).toBe('PORTAL_CONFIG_INVALID_REFERENCE')
    }

    const withinFlashCapacity = await app.inject({
      method: 'PUT', url: '/api/v1/admin/portal/configuration/draft', headers,
      payload: {
        expectedVersion: 0,
        entries: [
          { slot: 'flash', position: 1, entityType: 'flash', sourceId: flash.id },
          { slot: 'flash', position: 2, entityType: 'flash', sourceId: flashTwo.id },
          { slot: 'flash', position: 3, entityType: 'flash', sourceId: flashThree.id },
        ],
      },
    })
    expect(withinFlashCapacity.statusCode, withinFlashCapacity.body).toBe(200)

    const duplicate = await app.inject({
      method: 'PUT', url: '/api/v1/admin/portal/configuration/draft', headers,
      payload: {
        expectedVersion: 1,
        entries: [
          { slot: 'projects', position: 1, entityType: 'project', sourceId: project.slug },
          { slot: 'projects', position: 2, entityType: 'project', sourceId: project.slug },
        ],
      },
    })
    expect(duplicate.statusCode, duplicate.body).toBe(422)
    expect(duplicate.json().code).toBe('PORTAL_CONFIG_INVALID_REFERENCE')
  })

  it('prevents unavailable offline or expired sources from replacing the last public configuration during publication', async () => {
    const center = await prisma.center.create({ data: { slug: 'atomic-center', name: 'Atomic Center' } })
    const owner = await createLoginAccount(prisma, 'portal-atomic-owner', {
      adminLevel: 'OWNER', studentId: 'portal-1030',
    })
    const stable = await publishedContent({ actorId: owner.id, centerId: center.id, slug: 'stable-news', kind: 'ARTICLE', publishedAt: '2030-01-01T00:00:00.000Z' })
    const candidate = await publishedContent({ actorId: owner.id, centerId: center.id, slug: 'candidate-news', kind: 'NOTICE', publishedAt: '2030-01-02T00:00:00.000Z' })
    const headers = await login(owner.username)
    const firstSave = await app.inject({
      method: 'PUT', url: '/api/v1/admin/portal/configuration/draft', headers,
      payload: { expectedVersion: 0, entries: [{ slot: 'news', position: 1, contentSlug: stable.slug }] },
    })
    expect(firstSave.statusCode).toBe(200)
    expect((await app.inject({
      method: 'POST', url: '/api/v1/admin/portal/configuration/publish', headers,
      payload: { expectedVersion: 1, confirmed: true },
    })).statusCode).toBe(201)
    const secondSave = await app.inject({
      method: 'PUT', url: '/api/v1/admin/portal/configuration/draft', headers,
      payload: { expectedVersion: 2, entries: [{ slot: 'news', position: 1, contentSlug: candidate.slug }] },
    })
    expect(secondSave.statusCode).toBe(200)
    const auditsBefore = await prisma.auditEvent.count()
    const candidateRevisionId = candidate.publishedRevisionId!
    const invalidations = [
      async () => prisma.contentDocument.update({ where: { id: candidate.id }, data: { status: ContentStatus.OFFLINE } }),
      async () => {
        await prisma.contentDocument.update({ where: { id: candidate.id }, data: { status: ContentStatus.PUBLISHED } })
        return prisma.contentRevision.update({ where: { id: candidateRevisionId }, data: { expiresAt: new Date('2000-01-01T00:00:00.000Z') } })
      },
      async () => {
        await prisma.contentRevision.update({ where: { id: candidateRevisionId }, data: { expiresAt: null } })
        return prisma.contentDocument.update({ where: { id: candidate.id }, data: { publishedRevisionId: null } })
      },
    ]
    for (const invalidate of invalidations) {
      await invalidate()
      const failed = await app.inject({
        method: 'POST', url: '/api/v1/admin/portal/configuration/publish', headers,
        payload: { expectedVersion: 3, confirmed: true },
      })
      expect(failed.statusCode).toBe(422)
      expect(failed.json().code).toBe('PORTAL_CONFIG_INVALID_REFERENCE')
      expect(await prisma.auditEvent.count()).toBe(auditsBefore)
      const publicPortal = await app.inject({ method: 'GET', url: '/api/v1/public/portal' })
      expect(publicPortal.statusCode).toBe(200)
      expect(publicPortal.json().entries[0].content.slug).toBe('stable-news')
    }
  })

  it('publishes a selected draft and its request-correlated audit event atomically without exposing internal fields', async () => {
    const center = await prisma.center.create({ data: { slug: 'success-center', name: 'Success Center' } })
    const owner = await createLoginAccount(prisma, 'portal-success-owner', {
      adminLevel: 'OWNER', studentId: 'portal-1040',
    })
    await publishedContent({ actorId: owner.id, centerId: center.id, slug: 'success-flash', kind: 'FLASH', publishedAt: '2030-01-01T00:00:00.000Z', expiresAt: '2040-01-01T00:00:00.000Z' })
    const headers = await login(owner.username)
    expect((await app.inject({
      method: 'PUT', url: '/api/v1/admin/portal/configuration/draft', headers,
      payload: { expectedVersion: 0, entries: [{ slot: 'flash', position: 1, contentSlug: 'success-flash' }] },
    })).statusCode).toBe(200)
    const response = await app.inject({
      method: 'POST', url: '/api/v1/admin/portal/configuration/publish', headers,
      payload: { expectedVersion: 1, confirmed: true },
    })
    expect(response.statusCode).toBe(201)
    const audit = await prisma.auditEvent.findFirstOrThrow({
      where: { action: 'portal.configuration.published' },
      select: { requestId: true, actorAccountId: true },
    })
    expect(audit).toEqual({ requestId: assertOpaqueRequestId(response), actorAccountId: owner.id })
    const publicJson = (await app.inject({ method: 'GET', url: '/api/v1/public/portal' })).json()
    expect(publicJson.entries[0].content).toMatchObject({
      slug: 'success-flash', kind: 'flash', title: 'success-flash title', tag: 'update',
    })
    const serialized = JSON.stringify(publicJson)
    for (const secret of [owner.id, center.id, '/internal/success-flash', 'private success-flash', 'revision', 'audit', 'account']) {
      expect(serialized.toLowerCase()).not.toContain(secret.toLowerCase())
    }
  })

  it('resolves the newest compatible unoccupied fallback and leaves the stored published entries unchanged', async () => {
    const center = await prisma.center.create({ data: { slug: 'fallback-center', name: 'Fallback Center' } })
    const owner = await createLoginAccount(prisma, 'portal-fallback-owner', {
      adminLevel: 'OWNER', studentId: 'portal-1050',
    })
    const unavailable = await publishedContent({ actorId: owner.id, centerId: center.id, slug: 'selected-offline', kind: 'ARTICLE', publishedAt: '2030-01-01T00:00:00.000Z' })
    const unavailableFlash = await publishedContent({ actorId: owner.id, centerId: center.id, slug: 'selected-flash-offline', kind: 'FLASH', publishedAt: '2030-01-02T00:00:00.000Z' })
    await publishedContent({ actorId: owner.id, centerId: center.id, slug: 'selected-live', kind: 'NOTICE', publishedAt: '2030-01-05T00:00:00.000Z' })
    await publishedContent({ actorId: owner.id, centerId: center.id, slug: 'fallback-newest-free', kind: 'ARTICLE', publishedAt: '2030-01-04T00:00:00.000Z' })
    await publishedContent({ actorId: owner.id, centerId: center.id, slug: 'fallback-older', kind: 'NOTICE', publishedAt: '2030-01-03T00:00:00.000Z' })
    const headers = await login(owner.username)
    expect((await app.inject({
      method: 'PUT', url: '/api/v1/admin/portal/configuration/draft', headers,
      payload: {
        expectedVersion: 0,
        entries: [
          { slot: 'flash', position: 1, contentSlug: 'selected-flash-offline' },
          { slot: 'news', position: 1, contentSlug: 'selected-offline' },
          { slot: 'news', position: 2, contentSlug: 'selected-live' },
        ],
      },
    })).statusCode).toBe(200)
    expect((await app.inject({
      method: 'POST', url: '/api/v1/admin/portal/configuration/publish', headers,
      payload: { expectedVersion: 1, confirmed: true },
    })).statusCode).toBe(201)
    const before = await prisma.$queryRaw<Array<{ position: number; entity_type: string; source_id: string }>>(Prisma.sql`
      SELECT e.position, e.entity_type, e.source_id
      FROM portal_configuration_entries e
      JOIN portal_publications p ON p.revision_id = e.revision_id
      ORDER BY e.slot, e.position
    `)
    await prisma.contentDocument.update({ where: { id: unavailable.id }, data: { status: ContentStatus.OFFLINE } })
    await prisma.contentDocument.update({ where: { id: unavailableFlash.id }, data: { status: ContentStatus.OFFLINE } })

    const publicPortal = await app.inject({ method: 'GET', url: '/api/v1/public/portal' })
    expect(publicPortal.statusCode).toBe(200)
    expect(publicPortal.json().entries).toEqual([
      { slot: 'flash', position: 1, content: null },
      expect.objectContaining({ slot: 'news', position: 1, content: expect.objectContaining({ slug: 'fallback-newest-free' }) }),
      expect.objectContaining({ slot: 'news', position: 2, content: expect.objectContaining({ slug: 'selected-live' }) }),
    ])
    const after = await prisma.$queryRaw<Array<{ position: number; entity_type: string; source_id: string }>>(Prisma.sql`
      SELECT e.position, e.entity_type, e.source_id
      FROM portal_configuration_entries e
      JOIN portal_publications p ON p.revision_id = e.revision_id
      ORDER BY e.slot, e.position
    `)
    expect(after).toEqual(before)
  })

  it('prevents publication from committing a stale working revision when a concurrent draft save wins the version race', async () => {
    const center = await prisma.center.create({ data: { slug: 'publish-race-center', name: 'Publish Race Center' } })
    const owner = await createLoginAccount(prisma, 'portal-publish-race-owner', {
      adminLevel: 'OWNER', studentId: 'portal-1055',
    })
    await publishedContent({ actorId: owner.id, centerId: center.id, slug: 'publish-race-old', kind: 'ARTICLE', publishedAt: '2030-01-01T00:00:00.000Z' })
    await publishedContent({ actorId: owner.id, centerId: center.id, slug: 'publish-race-new', kind: 'NOTICE', publishedAt: '2030-01-02T00:00:00.000Z' })
    const headers = await login(owner.username)
    expect((await app.inject({
      method: 'PUT', url: '/api/v1/admin/portal/configuration/draft', headers,
      payload: { expectedVersion: 0, entries: [{ slot: 'news', position: 1, contentSlug: 'publish-race-old' }] },
    })).statusCode).toBe(200)
    const auditsBeforeRace = await prisma.auditEvent.count()
    const gateKey = 550021
    let releaseGate!: () => void
    let markGateReady!: () => void
    const gateReady = new Promise<void>((resolve) => { markGateReady = resolve })
    const gateRelease = new Promise<void>((resolve) => { releaseGate = resolve })
    let gateTask: Promise<unknown> | undefined

    await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS portal_publication_race_gate ON portal_publications')
    await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS portal_publication_race_gate()')
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION portal_publication_race_gate() RETURNS trigger AS $$
      BEGIN
        PERFORM pg_advisory_xact_lock(${gateKey});
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `)
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER portal_publication_race_gate
      BEFORE INSERT OR UPDATE ON portal_publications
      FOR EACH ROW EXECUTE FUNCTION portal_publication_race_gate()
    `)

    let saveResponse: Awaited<ReturnType<typeof app.inject>> | undefined
    let publishResponse: Awaited<ReturnType<typeof app.inject>> | undefined
    try {
      gateTask = prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SELECT pg_advisory_lock(${gateKey})`)
        markGateReady()
        await gateRelease
        await tx.$executeRawUnsafe(`SELECT pg_advisory_unlock(${gateKey})`)
      }, { timeout: 15_000 })
      await gateReady

      const publishing = app.inject({
        method: 'POST', url: '/api/v1/admin/portal/configuration/publish', headers,
        payload: { expectedVersion: 1, confirmed: true },
      })
      let publishReachedGate = false
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const [lock] = await prisma.$queryRaw<Array<{ waiting: number }>>(Prisma.sql`
          SELECT COUNT(*)::int AS waiting
          FROM pg_locks
          WHERE locktype = 'advisory' AND objid = ${gateKey} AND granted = false
        `)
        if (lock.waiting > 0) {
          publishReachedGate = true
          break
        }
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      expect(publishReachedGate).toBe(true)

      saveResponse = await app.inject({
        method: 'PUT', url: '/api/v1/admin/portal/configuration/draft', headers,
        payload: { expectedVersion: 1, entries: [{ slot: 'news', position: 1, contentSlug: 'publish-race-new' }] },
      })
      releaseGate()
      publishResponse = await publishing
      await gateTask
    } finally {
      releaseGate?.()
      await gateTask?.catch(() => undefined)
      await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS portal_publication_race_gate ON portal_publications')
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS portal_publication_race_gate()')
    }

    expect(saveResponse?.statusCode).toBe(200)
    expect(publishResponse?.statusCode).toBe(409)
    expect(publishResponse?.json().code).toBe('PORTAL_CONTENT_VERSION_CONFLICT')
    expect(await prisma.auditEvent.count()).toBe(auditsBeforeRace + 1)
    expect(await prisma.auditEvent.count({ where: { action: 'portal.configuration.published' } })).toBe(0)
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/portal' })).json())
      .toEqual({ publishedAt: null, entries: [] })
    expect((await app.inject({
      method: 'GET', url: '/api/v1/admin/portal/configuration/draft', headers,
    })).json()).toMatchObject({
      version: 2,
      entries: [{ content: { slug: 'publish-race-new' } }],
    })
  })

  it('rolls back publication and preserves the last public configuration when audit persistence fails', async () => {
    const center = await prisma.center.create({ data: { slug: 'rollback-center', name: 'Rollback Center' } })
    const owner = await createLoginAccount(prisma, 'portal-rollback-owner', {
      adminLevel: 'OWNER', studentId: 'portal-1060',
    })
    await publishedContent({ actorId: owner.id, centerId: center.id, slug: 'rollback-news', kind: 'ARTICLE', publishedAt: '2030-01-01T00:00:00.000Z' })
    const headers = await login(owner.username)
    expect((await app.inject({
      method: 'PUT', url: '/api/v1/admin/portal/configuration/draft', headers,
      payload: { expectedVersion: 0, entries: [{ slot: 'news', position: 1, contentSlug: 'rollback-news' }] },
    })).statusCode).toBe(200)
    const auditsBefore = await prisma.auditEvent.count()
    const failure = vi.spyOn(app.get(AuditService), 'record').mockRejectedValueOnce(new Error('injected portal audit failure'))
    try {
      const response = await app.inject({
        method: 'POST', url: '/api/v1/admin/portal/configuration/publish', headers,
        payload: { expectedVersion: 1, confirmed: true },
      })
      expect(response.statusCode).toBe(500)
      expect(response.json().code).toBe('PORTAL_CONFIG_PUBLICATION_FAILED')
      expect(await prisma.auditEvent.count()).toBe(auditsBefore)
      expect((await app.inject({ method: 'GET', url: '/api/v1/public/portal' })).json())
        .toEqual({ publishedAt: null, entries: [] })
    } finally {
      failure.mockRestore()
    }
  })

  it('publishes safe home visuals and preserves the previous public visual when a replacement is not ready', async () => {
    const center = await prisma.center.create({ data: { slug: 'baize-development', name: '门户视觉中心' } })
    const owner = await createLoginAccount(prisma, 'portal-visual-owner', { adminLevel: 'OWNER', studentId: 'portal-visual-1001' })
    const headers = await login(owner.username)
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
    const checksum = createHash('sha256').update(png).digest('hex')

    const visual = async (fileName: string) => {
      const intent = await app.inject({
        method: 'POST', url: '/api/v1/admin/uploads/intents', headers,
        payload: { expectedVersion: 0, centerId: center.id, fileName, mimeType: 'image/png', byteSize: png.length, checksumSha256: checksum, kind: 'image' },
      })
      expect(intent.statusCode).toBe(201)
      const completed = await app.inject({
        method: 'POST', url: `/api/v1/admin/uploads/${intent.json().id}/complete`, headers,
        payload: { expectedVersion: intent.json().version, parts: [{ partNumber: 1, etag: 'portal-test' }], testContentBase64: png.toString('base64') },
      })
      expect(completed.statusCode).toBe(200)
      const attached = await app.inject({
        method: 'POST', url: '/api/v1/admin/media/attachments', headers,
        payload: {
          uploadId: completed.json().id, expectedUploadVersion: completed.json().version,
          ownerType: 'portal_home', ownerId: 'global', centerId: center.id,
          role: 'visual', kind: 'image', title: '首页视觉', caption: '', alt: '门户首页视觉',
          aspect: 'wide', sortOrder: 0,
        },
      })
      expect(attached.statusCode).toBe(201)
      return attached.json()
    }

    const first = await visual('first.png')
    const firstAttachment = await prisma.mediaAttachment.findUniqueOrThrow({ where: { id: first.id }, include: { asset: true } })
    expect((await app.inject({ method: 'GET', url: `/api/v1/public/media/${firstAttachment.asset.publicToken}` })).statusCode).toBe(404)
    const saved = await app.inject({
      method: 'PUT', url: '/api/v1/admin/portal/configuration/draft', headers,
      payload: { expectedVersion: 0, entries: [], visuals: { home: { attachmentId: first.id, alt: '门户首页视觉' } } },
    })
    expect(saved.statusCode).toBe(200)
    expect(saved.json().visuals).toEqual({ home: { attachmentId: first.id, alt: '门户首页视觉' } })
    const published = await app.inject({
      method: 'POST', url: '/api/v1/admin/portal/configuration/publish', headers,
      payload: { expectedVersion: saved.json().version, confirmed: true },
    })
    expect(published.statusCode).toBe(201)
    const firstPublic = (await app.inject({ method: 'GET', url: '/api/v1/public/portal' })).json()
    expect(firstPublic.visuals.home).toEqual({
      url: expect.stringMatching(/^\/api\/v1\/public\/media\/[A-Za-z0-9_-]+$/),
      thumbnailUrl: expect.stringMatching(/^\/api\/v1\/public\/media\/[A-Za-z0-9_-]+\/thumbnail$/),
      alt: '门户首页视觉',
    })
    expect(JSON.stringify(firstPublic)).not.toMatch(/attachmentId|objectKey|original/i)
    const publishedVisualBytes = await app.inject({ method: 'GET', url: `/api/v1/public/media/${firstAttachment.asset.publicToken}` })
    expect(publishedVisualBytes.statusCode).toBe(200)
    expect(publishedVisualBytes.headers.location).toBeUndefined()
    expect(publishedVisualBytes.rawPayload).toEqual(png)

    const second = await visual('second.png')
    const replacementDraft = await app.inject({
      method: 'PUT', url: '/api/v1/admin/portal/configuration/draft', headers,
      payload: { expectedVersion: published.json().version, entries: [], visuals: { home: { attachmentId: second.id, alt: '替换视觉' } } },
    })
    expect(replacementDraft.statusCode).toBe(200)
    await prisma.mediaAsset.update({ where: { id: (await prisma.mediaAttachment.findUniqueOrThrow({ where: { id: second.id } })).assetId }, data: { status: 'PROCESSING' } })
    const rejected = await app.inject({
      method: 'POST', url: '/api/v1/admin/portal/configuration/publish', headers,
      payload: { expectedVersion: replacementDraft.json().version, confirmed: true },
    })
    expect(rejected.statusCode).toBe(422)
    expect(rejected.json().code).toBe('MEDIA_NOT_READY')
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/portal' })).json()).toEqual(firstPublic)
  })

  it('publishes typed OpenAPI schemas on the exact portal administration and public paths', async () => {
    const document = (await app.inject({ method: 'GET', url: '/api/docs-json' })).json()
    const responses = [
      ['get', '/api/v1/admin/portal/configuration/draft', '200', 'AdminPortalConfigurationResponseDto'],
      ['put', '/api/v1/admin/portal/configuration/draft', '200', 'AdminPortalConfigurationResponseDto'],
      ['get', '/api/v1/admin/portal/configuration/preview', '200', 'AdminPortalConfigurationResponseDto'],
      ['post', '/api/v1/admin/portal/configuration/publish', '201', 'PublishedPortalConfigurationResponseDto'],
      ['get', '/api/v1/public/portal', '200', 'PublicPortalResponseDto'],
    ] as const
    for (const [method, path, status, schema] of responses) {
      expect(document.paths[path][method].responses[status].content['application/json'].schema)
        .toEqual({ $ref: `#/components/schemas/${schema}` })
    }
    expect(document.paths['/api/v1/admin/portal/configuration/draft']
      .put.requestBody.content['application/json'].schema)
      .toEqual({ $ref: '#/components/schemas/SavePortalConfigurationDto' })
    expect(document.paths['/api/v1/admin/portal/configuration/publish']
      .post.requestBody.content['application/json'].schema)
      .toEqual({ $ref: '#/components/schemas/PublishPortalConfigurationDto' })
    expect(document.components.schemas.SavePortalConfigurationDto.required)
      .toEqual(['expectedVersion', 'entries'])
    expect(document.components.schemas.PublishPortalConfigurationDto.required)
      .toEqual(['expectedVersion', 'confirmed'])
    expect(document.components.schemas.PortalConfigurationEntryDto.required)
      .toEqual(['slot', 'position'])
    expect(document.components.schemas.PortalConfigurationEntryDto.properties.slot)
      .toMatchObject({ type: 'string', enum: ['flash', 'news', 'projects', 'activities', 'gallery', 'resources'] })
    expect(document.components.schemas.PortalConfigurationEntryDto.properties.entityType)
      .toMatchObject({ type: 'string', enum: ['flash', 'article', 'notice', 'project', 'activity', 'gallery', 'resource'] })
    expect(document.components.schemas.PortalResolvedEntryResponseDto.properties.slot)
      .toMatchObject({ type: 'string', enum: ['flash', 'news', 'projects', 'activities', 'gallery', 'resources'] })
    expect(document.components.schemas.PortalResolvedEntryResponseDto.properties.content)
      .toMatchObject({ nullable: true, oneOf: expect.arrayContaining([
        { $ref: '#/components/schemas/PublicContentResponseDto' },
        { $ref: '#/components/schemas/PortalCatalogSnapshotResponseDto' },
      ]) })
    expect(document.components.schemas.PortalCatalogSnapshotResponseDto.required).toEqual(['slug', 'title'])
    expect(document.components.schemas.PortalCatalogSnapshotResponseDto.properties.displayOrder)
      .toMatchObject({ type: 'number', nullable: true })
    expect(document.components.schemas.PortalCatalogSnapshotResponseDto.properties.memberCount)
      .toMatchObject({ type: 'number', minimum: 0 })
  })
})

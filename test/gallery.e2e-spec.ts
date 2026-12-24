import 'reflect-metadata'
import { createHash, randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'
import { resetDatabase } from './helpers/database'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for gallery HTTP tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target the hsd_test database')
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin
process.env.NODE_ENV = 'test'
process.env.OBJECT_STORAGE_DRIVER = 'memory'
process.env.MEDIA_SCANNER_DRIVER = 'memory'
const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const checksum = createHash('sha256').update(png).digest('hex')

describe('galleries HTTP API', () => {
  const prisma = new PrismaClient()
  let app: NestFastifyApplication

  beforeAll(async () => {
    await prisma.$connect()
    app = await createApp()
    app.useLogger(['error'])
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
  })
  beforeEach(async () => resetDatabase(prisma))
  afterAll(async () => {
    await resetDatabase(prisma)
    await app?.close()
    await prisma.$disconnect()
  })

  async function login(username: string) {
    const response = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: username, password: 'safe-password' } })
    expect(response.statusCode).toBe(201)
    return { cookie: authCookies(response.headers['set-cookie']), origin: testOrigin, 'x-csrf-token': response.json().csrfToken as string, 'x-request-id': `gallery-${username}` }
  }
  async function readyDetail(headers: Awaited<ReturnType<typeof login>>, centerId: string, ownerId: string, sortOrder: number, role: 'cover' | 'detail' = 'detail', optionalMetadata = false) {
    const intent = await app.inject({ method: 'POST', url: '/api/v1/admin/uploads/intents', headers, payload: { expectedVersion: 0, centerId, fileName: `gallery-${sortOrder}.png`, mimeType: 'image/png', byteSize: png.length, checksumSha256: checksum, kind: 'image' } })
    const complete = await app.inject({ method: 'POST', url: `/api/v1/admin/uploads/${intent.json().id}/complete`, headers, payload: { expectedVersion: intent.json().version, parts: [{ partNumber: 1, etag: 'gallery' }], testContentBase64: png.toString('base64') } })
    const attachment = await app.inject({ method: 'POST', url: '/api/v1/admin/media/attachments', headers, payload: { uploadId: complete.json().id, expectedUploadVersion: complete.json().version, ownerType: 'gallery', ownerId, centerId, role, kind: 'image', title: optionalMetadata ? '' : role === 'cover' ? 'Independent cover' : `Moment ${sortOrder}`, caption: '', ...(optionalMetadata ? {} : { alt: role === 'cover' ? 'Independent cover' : `Moment ${sortOrder}` }), aspect: 'wide', sortOrder } })
    expect(attachment.statusCode, attachment.body).toBe(201)
    return attachment.json()
  }

  it('persists an independent cover and explicit gallery metadata instead of deriving the cover from the first detail', async () => {
    const center = await prisma.center.create({ data: { slug: 'gallery-independent-cover', name: 'Gallery independent cover' } })
    const owner = await createLoginAccount(prisma, 'gallery-independent-cover-owner', { adminLevel: 'OWNER', studentId: '202608120009' })
    const headers = await login(owner.username)
    const created = await app.inject({ method: 'POST', url: '/api/v1/admin/galleries', headers, payload: {
      expectedVersion: 0, centerId: center.id, slug: 'independent-cover', title: 'Independent cover', category: 'event_documentary', year: '2025', description: 'Gallery description', team: 'Public team',
    } })
    expect(created.statusCode, created.body).toBe(201)
    const cover = await readyDetail(headers, center.id, created.json().id, 0, 'cover')
    const detail = await readyDetail(headers, center.id, created.json().id, 0, 'detail')
    const updated = await app.inject({ method: 'PATCH', url: `/api/v1/admin/galleries/${created.json().id}`, headers, payload: {
      expectedVersion: created.json().version, coverAttachmentId: cover.id, detailAttachmentIds: [detail.id],
    } })
    expect(updated.statusCode, updated.body).toBe(200)
    expect(updated.json()).toMatchObject({ category: 'event_documentary', year: '2025', coverAttachmentId: cover.id, detailAttachmentIds: [detail.id], cover: { id: cover.id }, details: [{ id: detail.id }] })
    const published = await app.inject({ method: 'POST', url: `/api/v1/admin/galleries/${created.json().id}/publish`, headers, payload: { expectedVersion: updated.json().version } })
    expect(published.statusCode, published.body).toBe(201)
    const publicGallery = await app.inject({ method: 'GET', url: '/api/v1/public/galleries/independent-cover' })
    expect(publicGallery.statusCode).toBe(200)
    expect(publicGallery.json()).toMatchObject({ category: 'event_documentary', year: '2025', cover: { title: 'Independent cover' }, details: [{ title: 'Moment 0' }] })
    expect(publicGallery.json().publishedAt).toBe(published.json().publishedAt)
    expect(Number.isFinite(Date.parse(publicGallery.json().publishedAt))).toBe(true)
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/galleries' })).json().items[0].publishedAt).toBe(published.json().publishedAt)
    const paged = await app.inject({ method: 'GET', url: '/api/v1/public/galleries?page=1&pageSize=1&category=event_documentary' })
    expect(paged.statusCode).toBe(200)
    expect(paged.json()).toMatchObject({ page: 1, pageSize: 1, total: 1, items: [expect.objectContaining({ slug: 'independent-cover' })] })
    expect(paged.json().items[0]).not.toHaveProperty('details')
    expect(paged.json().items[0].detailCount).toBe(1)
    expect(paged.json().items[0].publishedAt).toBe(published.json().publishedAt)
    const edited = await app.inject({ method: 'PATCH', url: `/api/v1/admin/galleries/${created.json().id}`, headers, payload: { expectedVersion: published.json().version, title: 'Private gallery draft' } })
    expect(edited.statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/galleries/independent-cover' })).json()).toEqual(publicGallery.json())
    const republished = await app.inject({ method: 'POST', url: `/api/v1/admin/galleries/${created.json().id}/publish`, headers, payload: { expectedVersion: edited.json().version } })
    expect(republished.statusCode).toBe(201)
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/galleries/independent-cover' })).json()).toMatchObject({ title: 'Private gallery draft', publishedAt: republished.json().publishedAt })
  })

  it('publishes gallery media without optional title, caption, or alt metadata', async () => {
    const center = await prisma.center.create({ data: { slug: 'gallery-optional-metadata', name: 'Gallery optional metadata' } })
    const owner = await createLoginAccount(prisma, 'gallery-optional-metadata-owner', { adminLevel: 'OWNER', studentId: '202608120019' })
    const headers = await login(owner.username)
    const created = await app.inject({ method: 'POST', url: '/api/v1/admin/galleries', headers, payload: {
      expectedVersion: 0, centerId: center.id, slug: 'optional-metadata', title: 'Optional metadata', category: 'event_documentary', year: '2025', description: 'Gallery description', team: 'Public team',
    } })
    expect(created.statusCode, created.body).toBe(201)
    const cover = await readyDetail(headers, center.id, created.json().id, 0, 'cover', true)
    const detail = await readyDetail(headers, center.id, created.json().id, 1, 'detail', true)
    expect(cover).not.toHaveProperty('alt')
    const updated = await app.inject({ method: 'PATCH', url: `/api/v1/admin/galleries/${created.json().id}`, headers, payload: { expectedVersion: created.json().version, coverAttachmentId: cover.id, detailAttachmentIds: [detail.id] } })
    expect(updated.statusCode, updated.body).toBe(200)
    const published = await app.inject({ method: 'POST', url: `/api/v1/admin/galleries/${created.json().id}/publish`, headers, payload: { expectedVersion: updated.json().version } })
    expect(published.statusCode, published.body).toBe(201)
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/galleries/optional-metadata' })).json().cover).not.toHaveProperty('alt')
  })

  it('returns a gallery draft by id for the authenticated administrator', async () => {
    const center = await prisma.center.create({ data: { slug: 'gallery-admin-detail', name: 'Gallery admin detail' } })
    const owner = await createLoginAccount(prisma, 'gallery-admin-detail-owner', { adminLevel: 'OWNER', studentId: '202608120011' })
    const headers = await login(owner.username)
    const created = await app.inject({ method: 'POST', url: '/api/v1/admin/galleries', headers, payload: {
      expectedVersion: 0, centerId: center.id, slug: 'admin-detail', title: 'Admin detail', description: 'Draft description', detailAttachmentIds: [],
    } })
    expect(created.statusCode, created.body).toBe(201)

    const detail = await app.inject({ method: 'GET', url: `/api/v1/admin/galleries/${created.json().id}`, headers })
    expect(detail.statusCode, detail.body).toBe(200)
    expect(detail.json()).toMatchObject({ id: created.json().id, centerId: center.id, slug: 'admin-detail', status: 'draft', version: 1, title: 'Admin detail' })
  })

  it('rejects more than twenty gallery detail attachments at the API boundary', async () => {
    const center = await prisma.center.create({ data: { slug: 'gallery-detail-limit', name: 'Gallery detail limit' } })
    const owner = await createLoginAccount(prisma, 'gallery-detail-limit-owner', { adminLevel: 'OWNER', studentId: '202608120010' })
    const headers = await login(owner.username)
    const created = await app.inject({ method: 'POST', url: '/api/v1/admin/galleries', headers, payload: {
      expectedVersion: 0, centerId: center.id, slug: 'detail-limit', title: 'Detail limit', category: 'event_documentary', year: '2025', description: 'Gallery description', team: 'Public team',
    } })
    expect(created.statusCode).toBe(201)
    const tooMany = await app.inject({ method: 'PATCH', url: `/api/v1/admin/galleries/${created.json().id}`, headers, payload: {
      expectedVersion: created.json().version, detailAttachmentIds: Array.from({ length: 21 }, () => randomUUID()),
    } })
    expect(tooMany.statusCode).toBe(400)
  })

  it('scopes gallery drafts, preserves ordered image/video details, publishes only a safe projection, and takes stale/offline records public', async () => {
    const alpha = await prisma.center.create({ data: { slug: 'gallery-alpha', name: 'Gallery alpha' } })
    const beta = await prisma.center.create({ data: { slug: 'gallery-beta', name: 'Gallery beta' } })
    const alphaAdmin = await createLoginAccount(prisma, 'gallery-alpha-admin', { adminLevel: 'ADMIN', adminCenterId: alpha.id, studentId: '202608120001' })
    const owner = await createLoginAccount(prisma, 'gallery-owner', { adminLevel: 'OWNER', studentId: '202608120002' })
    const alphaHeaders = await login(alphaAdmin.username)
    const ownerHeaders = await login(owner.username)

    const denied = await app.inject({ method: 'POST', url: '/api/v1/admin/galleries', headers: alphaHeaders, payload: { expectedVersion: 0, centerId: beta.id, slug: 'cross-center-gallery', title: 'Cross center', description: 'Denied' } })
    expect(denied.statusCode, denied.body).toBe(403)

    const created = await app.inject({ method: 'POST', url: '/api/v1/admin/galleries', headers: ownerHeaders, payload: { expectedVersion: 0, centerId: alpha.id, slug: 'campus-moments', title: 'Campus moments', description: 'Safe public description', team: 'Photography team', detailAttachmentIds: [] } })
    expect(created.statusCode, created.body).toBe(201)
    expect(created.json()).toMatchObject({ slug: 'campus-moments', status: 'draft', version: 1 })

    const duplicate = await app.inject({ method: 'POST', url: '/api/v1/admin/galleries', headers: ownerHeaders, payload: { expectedVersion: 0, centerId: alpha.id, slug: 'campus-moments', title: 'Duplicate', description: 'Duplicate', detailAttachmentIds: [] } })
    expect(duplicate.statusCode).toBe(409)

    const updated = await app.inject({ method: 'PATCH', url: `/api/v1/admin/galleries/${created.json().id}`, headers: ownerHeaders, payload: { expectedVersion: 1, title: 'Updated gallery' } })
    expect(updated.statusCode).toBe(200)
    const stale = await app.inject({ method: 'PATCH', url: `/api/v1/admin/galleries/${created.json().id}`, headers: ownerHeaders, payload: { expectedVersion: 1, title: 'Stale' } })
    expect(stale.statusCode, stale.body).toBe(409)
    expect(stale.json().code).toBe('GALLERY_VERSION_CONFLICT')

    const publishWithoutDetails = await app.inject({ method: 'POST', url: `/api/v1/admin/galleries/${created.json().id}/publish`, headers: ownerHeaders, payload: { expectedVersion: updated.json().version } })
    expect(publishWithoutDetails.statusCode).toBe(422)
    expect(publishWithoutDetails.json().code).toBe('GALLERY_DETAILS_REQUIRED')

    const publicBeforePublish = await app.inject({ method: 'GET', url: '/api/v1/public/galleries/campus-moments' })
    expect(publicBeforePublish.statusCode).toBe(404)
  })

  it('publishes ordered ready detail media with the first item as cover, keeps team private, locks the slug, and removes public access when offline', async () => {
    const center = await prisma.center.create({ data: { slug: 'gallery-public', name: 'Gallery public' } })
    const owner = await createLoginAccount(prisma, 'gallery-public-owner', { adminLevel: 'OWNER', studentId: '202608120003' })
    const headers = await login(owner.username)
    const created = await app.inject({ method: 'POST', url: '/api/v1/admin/galleries', headers, payload: { expectedVersion: 0, centerId: center.id, slug: 'ordered-moments', title: 'Ordered moments', description: 'Safe description', team: 'Private team', detailAttachmentIds: [] } })
    expect(created.statusCode).toBe(201)
    const cover = await readyDetail(headers, center.id, created.json().id, 99, 'cover')
    const first = await readyDetail(headers, center.id, created.json().id, 0)
    const second = await readyDetail(headers, center.id, created.json().id, 1)
    const updated = await app.inject({ method: 'PATCH', url: `/api/v1/admin/galleries/${created.json().id}`, headers, payload: { expectedVersion: created.json().version, coverAttachmentId: cover.id, detailAttachmentIds: [first.id, second.id] } })
    const published = await app.inject({ method: 'POST', url: `/api/v1/admin/galleries/${created.json().id}/publish`, headers, payload: { expectedVersion: updated.json().version } })
    expect(published.statusCode, published.body).toBe(201)
    const publicGallery = await app.inject({ method: 'GET', url: '/api/v1/public/galleries/ordered-moments' })
    expect(publicGallery.statusCode).toBe(200)
    expect(publicGallery.json()).toMatchObject({ slug: 'ordered-moments', cover: { sortOrder: 99 }, details: [{ sortOrder: 0 }, { sortOrder: 1 }] })
    expect(JSON.stringify(publicGallery.json())).not.toContain('Private team')
    for (const detail of publicGallery.json().details) expect((await app.inject({ method: 'GET', url: detail.url })).statusCode).toBe(200)
    expect((await app.inject({ method: 'PATCH', url: `/api/v1/admin/galleries/${created.json().id}`, headers, payload: { expectedVersion: published.json().version, slug: 'renamed' } })).statusCode).toBe(409)
    expect((await app.inject({ method: 'POST', url: `/api/v1/admin/galleries/${created.json().id}/offline`, headers, payload: { expectedVersion: published.json().version, reason: 'Archived' } })).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/galleries/ordered-moments' })).statusCode).toBe(404)
    expect((await prisma.auditEvent.findMany({ where: { targetId: created.json().id }, select: { action: true } })).map((event) => event.action).sort())
      .toEqual(['gallery.draft.created', 'gallery.draft.updated', 'gallery.offline', 'gallery.published'])
  })

  it('allows only one concurrent publish or offline command for the expected version', async () => {
    const center = await prisma.center.create({ data: { slug: 'gallery-race', name: 'Gallery race' } })
    const owner = await createLoginAccount(prisma, 'gallery-race-owner', { adminLevel: 'OWNER', studentId: '202608120004' })
    const headers = await login(owner.username)
    const created = await app.inject({ method: 'POST', url: '/api/v1/admin/galleries', headers, payload: { expectedVersion: 0, centerId: center.id, slug: 'race-moments', title: 'Race moments', description: 'Race description', detailAttachmentIds: [] } })
    const cover = await readyDetail(headers, center.id, created.json().id, 99, 'cover')
    const detail = await readyDetail(headers, center.id, created.json().id, 0)
    const updated = await app.inject({ method: 'PATCH', url: `/api/v1/admin/galleries/${created.json().id}`, headers, payload: { expectedVersion: created.json().version, coverAttachmentId: cover.id, detailAttachmentIds: [detail.id] } })
    const publishPayload = { expectedVersion: updated.json().version }
    const published = await Promise.all([1, 2].map(() => app.inject({ method: 'POST', url: `/api/v1/admin/galleries/${created.json().id}/publish`, headers, payload: publishPayload })))
    expect(published.map((response) => response.statusCode).sort()).toEqual([201, 409])
    expect(published.find((response) => response.statusCode === 409)?.json().code).toBe('GALLERY_VERSION_CONFLICT')
    const version = published.find((response) => response.statusCode === 201)!.json().version
    const offlinePayload = { expectedVersion: version, reason: 'Concurrent archive' }
    const offlined = await Promise.all([1, 2].map(() => app.inject({ method: 'POST', url: `/api/v1/admin/galleries/${created.json().id}/offline`, headers, payload: offlinePayload })))
    expect(offlined.map((response) => response.statusCode).sort()).toEqual([200, 409])
    expect(offlined.find((response) => response.statusCode === 409)?.json().code).toBe('GALLERY_VERSION_CONFLICT')
  })

  it('restricts deleting a center referenced by a gallery', async () => {
    const center = await prisma.center.create({ data: { slug: 'gallery-fk-center', name: 'Gallery FK center' } })
    const creator = await createLoginAccount(prisma, 'gallery-fk-center-creator', { studentId: '202608120005' })
    await prisma.gallery.create({
      data: { centerId: center.id, slug: 'gallery-fk-center', createdByAccountId: creator.id },
    })

    await expect(prisma.center.delete({ where: { id: center.id } })).rejects.toMatchObject({ code: 'P2003' })
  })

  it('restricts deleting an account that created a gallery', async () => {
    const center = await prisma.center.create({ data: { slug: 'gallery-fk-creator', name: 'Gallery FK creator' } })
    const creator = await createLoginAccount(prisma, 'gallery-fk-gallery-creator', { studentId: '202608120006' })
    await prisma.gallery.create({
      data: { centerId: center.id, slug: 'gallery-fk-creator', createdByAccountId: creator.id },
    })

    await expect(prisma.account.delete({ where: { id: creator.id } })).rejects.toMatchObject({ code: 'P2003' })
  })

  it('restricts deleting an account that created a gallery revision', async () => {
    const center = await prisma.center.create({ data: { slug: 'gallery-fk-revision', name: 'Gallery FK revision' } })
    const galleryCreator = await createLoginAccount(prisma, 'gallery-fk-document-creator', { studentId: '202608120007' })
    const revisionCreator = await createLoginAccount(prisma, 'gallery-fk-revision-creator', { studentId: '202608120008' })
    const gallery = await prisma.gallery.create({
      data: { centerId: center.id, slug: 'gallery-fk-revision', createdByAccountId: galleryCreator.id },
    })
    await prisma.galleryRevision.create({
      data: {
        galleryId: gallery.id,
        revisionNumber: 1,
        title: 'Gallery revision FK',
        description: 'Revision creator must remain referentially valid.',
        createdByAccountId: revisionCreator.id,
      },
    })

    await expect(prisma.account.delete({ where: { id: revisionCreator.id } })).rejects.toMatchObject({ code: 'P2003' })
  })
})

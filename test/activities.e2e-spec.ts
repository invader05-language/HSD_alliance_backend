import 'reflect-metadata'
import { createHash } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'
import { resetDatabase } from './helpers/database'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for activity HTTP tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target the hsd_test database')
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin
process.env.NODE_ENV = 'test'
process.env.OBJECT_STORAGE_DRIVER = 'memory'
process.env.MEDIA_SCANNER_DRIVER = 'memory'
const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const checksum = createHash('sha256').update(png).digest('hex')

describe('activities HTTP API', () => {
  const prisma = new PrismaClient()
  let app: NestFastifyApplication
  beforeAll(async () => { await prisma.$connect(); app = await createApp(); await app.init(); await app.getHttpAdapter().getInstance().ready() })
  beforeEach(async () => resetDatabase(prisma))
  afterAll(async () => { await app?.close(); await prisma.$disconnect() })

  async function login(username: string) {
    const response = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: username, password: 'safe-password' } })
    expect(response.statusCode).toBe(201)
    return { cookie: authCookies(response.headers['set-cookie']), origin: testOrigin, 'x-csrf-token': response.json().csrfToken as string, 'x-request-id': `activity-${username}` }
  }
  async function createDraft(headers: Awaited<ReturnType<typeof login>>, centerId: string, slug: string) {
    return app.inject({ method: 'POST', url: '/api/v1/admin/activities', headers, payload: {
      expectedVersion: 0, centerId, slug, title: 'Activity title', type: 'workshop', date: '2099-10-12', time: '19:00-21:00',
      location: 'Lab', summary: 'Public summary', content: 'Public content', agenda: ['Welcome'], registrationEndAt: '2099-10-11T23:59:59.000Z',
    } })
  }
  async function cover(headers: Awaited<ReturnType<typeof login>>, centerId: string, ownerId: string) {
    const intent = await app.inject({ method: 'POST', url: '/api/v1/admin/uploads/intents', headers, payload: { expectedVersion: 0, centerId, fileName: 'activity.png', mimeType: 'image/png', byteSize: png.length, checksumSha256: checksum, kind: 'image' } })
    const complete = await app.inject({ method: 'POST', url: `/api/v1/admin/uploads/${intent.json().id}/complete`, headers, payload: { expectedVersion: intent.json().version, parts: [{ partNumber: 1, etag: 'etag' }], testContentBase64: png.toString('base64') } })
    const bound = await app.inject({ method: 'POST', url: '/api/v1/admin/media/attachments', headers, payload: { uploadId: complete.json().id, expectedUploadVersion: complete.json().version, ownerType: 'activity', ownerId, centerId, role: 'cover', kind: 'image', title: 'Cover', caption: '', alt: 'Activity cover', aspect: 'wide', sortOrder: 0 } })
    expect(bound.statusCode).toBe(201)
    return bound.json()
  }
  async function detail(headers: Awaited<ReturnType<typeof login>>, centerId: string, ownerId: string) {
    const intent = await app.inject({ method: 'POST', url: '/api/v1/admin/uploads/intents', headers, payload: { expectedVersion: 0, centerId, fileName: 'activity-detail.png', mimeType: 'image/png', byteSize: png.length, checksumSha256: checksum, kind: 'image' } })
    const complete = await app.inject({ method: 'POST', url: `/api/v1/admin/uploads/${intent.json().id}/complete`, headers, payload: { expectedVersion: intent.json().version, parts: [{ partNumber: 1, etag: 'etag' }], testContentBase64: png.toString('base64') } })
    const bound = await app.inject({ method: 'POST', url: '/api/v1/admin/media/attachments', headers, payload: { uploadId: complete.json().id, expectedUploadVersion: complete.json().version, ownerType: 'activity', ownerId, centerId, role: 'detail', kind: 'image', title: '', caption: '', alt: 'Activity detail', aspect: 'landscape', sortOrder: 0 } })
    expect(bound.statusCode).toBe(201)
    return bound.json()
  }

  it('enforces center scope, slug uniqueness, optimistic locking and immutable published slugs', async () => {
    const alpha = await prisma.center.create({ data: { slug: 'activity-alpha', name: 'Activity alpha' } })
    const beta = await prisma.center.create({ data: { slug: 'activity-beta', name: 'Activity beta' } })
    const admin = await createLoginAccount(prisma, 'activity-alpha-admin', { adminLevel: 'ADMIN', adminCenterId: alpha.id, studentId: '202608110101' })
    const owner = await createLoginAccount(prisma, 'activity-owner', { adminLevel: 'OWNER', studentId: '202608110102' })
    const adminHeaders = await login(admin.username)
    const ownerHeaders = await login(owner.username)
    expect((await createDraft(adminHeaders, beta.id, 'cross-center-activity')).statusCode).toBe(403)
    const draft = await createDraft(adminHeaders, alpha.id, 'unique-activity')
    expect(draft.statusCode).toBe(201)
    expect((await createDraft(ownerHeaders, beta.id, 'unique-activity')).statusCode).toBe(409)
    const stale = await app.inject({ method: 'PATCH', url: `/api/v1/admin/activities/${draft.json().id}`, headers: adminHeaders, payload: { expectedVersion: 99, title: 'Stale' } })
    expect(stale.statusCode).toBe(409)
    expect(stale.json().code).toBe('ACTIVITY_VERSION_CONFLICT')
    const attachment = await cover(adminHeaders, alpha.id, draft.json().id)
    const updated = await app.inject({ method: 'PATCH', url: `/api/v1/admin/activities/${draft.json().id}`, headers: adminHeaders, payload: { expectedVersion: draft.json().version, coverAttachmentId: attachment.id } })
    const published = await app.inject({ method: 'POST', url: `/api/v1/admin/activities/${draft.json().id}/publish`, headers: adminHeaders, payload: { expectedVersion: updated.json().version } })
    expect(published.statusCode).toBe(201)
    const renamed = await app.inject({ method: 'PATCH', url: `/api/v1/admin/activities/${draft.json().id}`, headers: adminHeaders, payload: { expectedVersion: published.json().version, slug: 'renamed-activity' } })
    expect(renamed.statusCode).toBe(409)
    expect(renamed.json().code).toBe('ACTIVITY_SLUG_IMMUTABLE')
  })

  it('translates a concurrent activity slug race into the stable slug conflict', async () => {
    const center = await prisma.center.create({ data: { slug: 'activity-race', name: 'Activity race' } })
    const owner = await createLoginAccount(prisma, 'activity-race-owner', { adminLevel: 'OWNER', studentId: '202608110191' })
    const headers = await login(owner.username)

    const responses = await Promise.all([
      createDraft(headers, center.id, 'concurrent-activity'),
      createDraft(headers, center.id, 'concurrent-activity'),
    ])
    expect(responses.map((response) => response.statusCode).sort()).toEqual([201, 409])
    expect(responses.find((response) => response.statusCode === 409)?.json().code).toBe('ACTIVITY_SLUG_CONFLICT')
  })

  it('lists and reads only activities within the administrator center scope', async () => {
    const alpha = await prisma.center.create({ data: { slug: 'activity-read-alpha', name: 'Activity read alpha' } })
    const beta = await prisma.center.create({ data: { slug: 'activity-read-beta', name: 'Activity read beta' } })
    const admin = await createLoginAccount(prisma, 'activity-read-admin', { adminLevel: 'ADMIN', adminCenterId: alpha.id, studentId: '202608110199' })
    const owner = await createLoginAccount(prisma, 'activity-read-owner', { adminLevel: 'OWNER', studentId: '202608110198' })
    const headers = await login(admin.username)
    const ownerHeaders = await login(owner.username)
    const alphaDraft = await createDraft(headers, alpha.id, 'alpha-readable-activity')
    const betaDraft = await createDraft(ownerHeaders, beta.id, 'beta-hidden-activity')

    const list = await app.inject({ method: 'GET', url: '/api/v1/admin/activities', headers })
    expect(list.statusCode).toBe(200)
    expect(list.json().items).toEqual([expect.objectContaining({ id: alphaDraft.json().id, slug: 'alpha-readable-activity' })])
    expect((await app.inject({ method: 'GET', url: `/api/v1/admin/activities/${alphaDraft.json().id}`, headers })).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: `/api/v1/admin/activities/${betaDraft.json().id}`, headers })).statusCode).toBe(403)
  })

  it('requires one ready image cover and keeps draft changes out of public responses', async () => {
    const center = await prisma.center.create({ data: { slug: 'activity-public', name: 'Activity public' } })
    const owner = await createLoginAccount(prisma, 'activity-public-owner', { adminLevel: 'OWNER', studentId: '202608110103' })
    const headers = await login(owner.username)
    const draft = await createDraft(headers, center.id, 'public-activity')
    const missingCover = await app.inject({ method: 'POST', url: `/api/v1/admin/activities/${draft.json().id}/publish`, headers, payload: { expectedVersion: draft.json().version } })
    expect(missingCover.statusCode).toBe(422)
    expect(missingCover.json().code).toBe('ACTIVITY_COVER_REQUIRED')
    const attachment = await cover(headers, center.id, draft.json().id)
    const updated = await app.inject({ method: 'PATCH', url: `/api/v1/admin/activities/${draft.json().id}`, headers, payload: { expectedVersion: draft.json().version, coverAttachmentId: attachment.id } })
    const published = await app.inject({ method: 'POST', url: `/api/v1/admin/activities/${draft.json().id}/publish`, headers, payload: { expectedVersion: updated.json().version } })
    expect(published.statusCode).toBe(201)
    const first = await app.inject({ method: 'GET', url: '/api/v1/public/activities/public-activity' })
    expect(first.statusCode).toBe(200)
    expect(first.json()).toMatchObject({ slug: 'public-activity', title: 'Activity title', available: true, registrationOpen: false, cover: { url: expect.stringMatching(/^\/api\/v1\/public\/media\//) } })
    expect(first.json().publishedAt).toBe(published.json().publishedAt)
    expect(Number.isFinite(Date.parse(first.json().publishedAt))).toBe(true)
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/activities' })).json().items[0].publishedAt).toBe(published.json().publishedAt)
    const paged = await app.inject({ method: 'GET', url: '/api/v1/public/activities?page=1&pageSize=1' })
    expect(paged.statusCode).toBe(200)
    expect(paged.json()).toMatchObject({ page: 1, pageSize: 1, total: 1, items: [expect.objectContaining({ slug: 'public-activity' })] })
    expect(paged.json().items[0]).not.toHaveProperty('details')
    expect(paged.json().items[0].detailCount).toBe(0)
    expect(paged.json().items[0].publishedAt).toBe(published.json().publishedAt)
    expect(JSON.stringify(first.json())).not.toMatch(/\b(id|centerId|account|audit|objectKey|attachmentId|draft|capacity|waitlist)\b/i)
    const edited = await app.inject({ method: 'PATCH', url: `/api/v1/admin/activities/${draft.json().id}`, headers, payload: { expectedVersion: published.json().version, title: 'Private activity draft' } })
    expect(edited.statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/activities/public-activity' })).json()).toEqual(first.json())
    const republished = await app.inject({ method: 'POST', url: `/api/v1/admin/activities/${draft.json().id}/publish`, headers, payload: { expectedVersion: edited.json().version } })
    expect(republished.statusCode).toBe(201)
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/activities/public-activity' })).json()).toMatchObject({ title: 'Private activity draft', publishedAt: republished.json().publishedAt })
    expect(Date.parse(republished.json().publishedAt)).toBeGreaterThanOrEqual(Date.parse(first.json().publishedAt))
  })

  it('returns complete existing activity media in admin responses', async () => {
    const center = await prisma.center.create({ data: { slug: 'activity-admin-media', name: 'Activity admin media' } })
    const owner = await createLoginAccount(prisma, 'activity-admin-media-owner', { adminLevel: 'OWNER', studentId: '202608110106' })
    const headers = await login(owner.username)
    const draft = await createDraft(headers, center.id, 'activity-admin-media-project')
    const attachment = await cover(headers, center.id, draft.json().id)
    const updated = await app.inject({ method: 'PATCH', url: `/api/v1/admin/activities/${draft.json().id}`, headers, payload: { expectedVersion: draft.json().version, coverAttachmentId: attachment.id } })
    expect(updated.statusCode).toBe(200)
    expect(updated.json()).toMatchObject({ cover: { id: attachment.id, url: expect.stringContaining('/api/v1/admin/uploads/') }, details: [] })
  })

  it('publishes activity detail media with only the user-facing image description', async () => {
    const center = await prisma.center.create({ data: { slug: 'activity-detail-metadata', name: 'Activity detail metadata' } })
    const owner = await createLoginAccount(prisma, 'activity-detail-metadata-owner', { adminLevel: 'OWNER', studentId: '202608110109' })
    const headers = await login(owner.username)
    const draft = await createDraft(headers, center.id, 'activity-detail-metadata')
    const coverAttachment = await cover(headers, center.id, draft.json().id)
    const detailAttachment = await detail(headers, center.id, draft.json().id)
    const updated = await app.inject({ method: 'PATCH', url: `/api/v1/admin/activities/${draft.json().id}`, headers, payload: { expectedVersion: draft.json().version, coverAttachmentId: coverAttachment.id, detailAttachmentIds: [detailAttachment.id] } })
    const published = await app.inject({ method: 'POST', url: `/api/v1/admin/activities/${draft.json().id}/publish`, headers, payload: { expectedVersion: updated.json().version } })
    expect(published.statusCode).toBe(201)
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/activities/activity-detail-metadata' })).json().details).toEqual([expect.objectContaining({ title: '', caption: '' })])
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/activities/activity-detail-metadata' })).json().details[0]).not.toHaveProperty('alt')
  })

  it('allows activity media to bind and publish without alt metadata', async () => {
    const center = await prisma.center.create({ data: { slug: 'activity-no-alt', name: 'Activity no alt' } })
    const owner = await createLoginAccount(prisma, 'activity-no-alt-owner', { adminLevel: 'OWNER', studentId: '202608110191' })
    const headers = await login(owner.username)
    const draft = await createDraft(headers, center.id, 'activity-no-alt')
    const intent = await app.inject({ method: 'POST', url: '/api/v1/admin/uploads/intents', headers, payload: { expectedVersion: 0, centerId: center.id, fileName: 'activity-no-alt.png', mimeType: 'image/png', byteSize: png.length, checksumSha256: checksum, kind: 'image' } })
    const complete = await app.inject({ method: 'POST', url: `/api/v1/admin/uploads/${intent.json().id}/complete`, headers, payload: { expectedVersion: intent.json().version, parts: [{ partNumber: 1, etag: 'etag' }], testContentBase64: png.toString('base64') } })
    const bound = await app.inject({ method: 'POST', url: '/api/v1/admin/media/attachments', headers, payload: { uploadId: complete.json().id, expectedUploadVersion: complete.json().version, ownerType: 'activity', ownerId: draft.json().id, centerId: center.id, role: 'cover', kind: 'image', title: '', caption: '', aspect: 'wide', sortOrder: 0 } })
    expect(bound.statusCode, bound.body).toBe(201)
    expect(bound.json()).not.toHaveProperty('alt')
    const updated = await app.inject({ method: 'PATCH', url: `/api/v1/admin/activities/${draft.json().id}`, headers, payload: { expectedVersion: draft.json().version, coverAttachmentId: bound.json().id } })
    const published = await app.inject({ method: 'POST', url: `/api/v1/admin/activities/${draft.json().id}/publish`, headers, payload: { expectedVersion: updated.json().version } })
    expect(published.statusCode, published.body).toBe(201)
  })

  it('writes a privacy-safe activity.registration.opened outbox event in the opening transaction only', async () => {
    const center = await prisma.center.create({ data: { slug: 'activity-open', name: 'Activity open' } })
    const owner = await createLoginAccount(prisma, 'activity-open-owner', { adminLevel: 'OWNER', studentId: '202608110104' })
    const headers = await login(owner.username)
    const draft = await createDraft(headers, center.id, 'registration-open-event')
    const attachment = await cover(headers, center.id, draft.json().id)
    const updated = await app.inject({ method: 'PATCH', url: `/api/v1/admin/activities/${draft.json().id}`, headers, payload: { expectedVersion: draft.json().version, coverAttachmentId: attachment.id } })
    const published = await app.inject({ method: 'POST', url: `/api/v1/admin/activities/${draft.json().id}/publish`, headers, payload: { expectedVersion: updated.json().version } })
    expect(await prisma.outboxEvent.count({ where: { eventType: 'activity.registration.opened' } })).toBe(0)
    const opened = await app.inject({ method: 'POST', url: `/api/v1/admin/activities/${draft.json().id}/registration/open`, headers, payload: { expectedVersion: published.json().version } })
    expect(opened.statusCode).toBe(200)
    expect(opened.json().registrationOpen).toBe(true)
    const event = await prisma.outboxEvent.findFirstOrThrow({ where: { eventType: 'activity.registration.opened' } })
    expect(event.payload).toEqual({ title: 'Activity title', slug: 'registration-open-event', route: '/activities/registration-open-event', registrationEndAt: '2099-10-11T23:59:59.000Z', registrationOpen: true })
    expect(JSON.stringify(event.payload)).not.toMatch(/id|center|account|audit|object/i)
    expect((await app.inject({ method: 'POST', url: `/api/v1/admin/activities/${draft.json().id}/registration/open`, headers, payload: { expectedVersion: opened.json().version } })).statusCode).toBe(409)
    expect(await prisma.outboxEvent.count({ where: { eventType: 'activity.registration.opened' } })).toBe(1)
  })

  it('closing and offlining remove registration CTA and portal eligibility without deleting event history', async () => {
    const center = await prisma.center.create({ data: { slug: 'activity-close', name: 'Activity close' } })
    const owner = await createLoginAccount(prisma, 'activity-close-owner', { adminLevel: 'OWNER', studentId: '202608110105' })
    const headers = await login(owner.username)
    const draft = await createDraft(headers, center.id, 'closing-activity')
    const attachment = await cover(headers, center.id, draft.json().id)
    const updated = await app.inject({ method: 'PATCH', url: `/api/v1/admin/activities/${draft.json().id}`, headers, payload: { expectedVersion: draft.json().version, coverAttachmentId: attachment.id } })
    const published = await app.inject({ method: 'POST', url: `/api/v1/admin/activities/${draft.json().id}/publish`, headers, payload: { expectedVersion: updated.json().version } })
    const opened = await app.inject({ method: 'POST', url: `/api/v1/admin/activities/${draft.json().id}/registration/open`, headers, payload: { expectedVersion: published.json().version } })
    const closed = await app.inject({ method: 'POST', url: `/api/v1/admin/activities/${draft.json().id}/registration/close`, headers, payload: { expectedVersion: opened.json().version } })
    expect(closed.statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/activities/closing-activity' })).json().registrationOpen).toBe(false)
    expect(await prisma.outboxEvent.count({ where: { eventType: 'activity.registration.opened' } })).toBe(1)
    const offline = await app.inject({ method: 'POST', url: `/api/v1/admin/activities/${draft.json().id}/offline`, headers, payload: { expectedVersion: closed.json().version, reason: 'Cancelled' } })
    expect(offline.statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/activities/closing-activity' })).statusCode).toBe(404)
    expect(await prisma.outboxEvent.count({ where: { eventType: 'activity.registration.opened' } })).toBe(1)
    const republished = await app.inject({ method: 'POST', url: `/api/v1/admin/activities/${draft.json().id}/publish`, headers, payload: { expectedVersion: offline.json().version } })
    expect(republished.statusCode).toBe(201)
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/activities/closing-activity' })).statusCode).toBe(200)
  })

  it('accepts an incomplete draft without a registration deadline but requires it for publication', async () => {
    const center = await prisma.center.create({ data: { slug: 'activity-draft-deadline', name: 'Activity draft deadline' } })
    const owner = await createLoginAccount(prisma, 'activity-draft-deadline-owner', { adminLevel: 'OWNER', studentId: '202608110107' })
    const headers = await login(owner.username)
    const draft = await app.inject({ method: 'POST', url: '/api/v1/admin/activities', headers, payload: {
      expectedVersion: 0, centerId: center.id, slug: 'draft-without-deadline', title: '', type: 'workshop', date: '', time: '', location: '', summary: '', content: '', agenda: [],
    } })
    expect(draft.statusCode).toBe(201)
    expect(draft.json().registrationEndAt).toBeNull()
    const publish = await app.inject({ method: 'POST', url: `/api/v1/admin/activities/${draft.json().id}/publish`, headers, payload: { expectedVersion: draft.json().version } })
    expect(publish.statusCode).toBe(422)
    expect(publish.json().code).toBe('ACTIVITY_INCOMPLETE')
  })

  it('requires an explicit deadline override to reopen registration after expiry', async () => {
    const center = await prisma.center.create({ data: { slug: 'activity-expiry-override', name: 'Activity expiry override' } })
    const owner = await createLoginAccount(prisma, 'activity-expiry-override-owner', { adminLevel: 'OWNER', studentId: '202608110108' })
    const headers = await login(owner.username)
    const draft = await createDraft(headers, center.id, 'expiry-override-activity')
    const attachment = await cover(headers, center.id, draft.json().id)
    const updated = await app.inject({ method: 'PATCH', url: `/api/v1/admin/activities/${draft.json().id}`, headers, payload: { expectedVersion: draft.json().version, coverAttachmentId: attachment.id, registrationEndAt: '2020-01-01T00:00:00.000Z' } })
    const published = await app.inject({ method: 'POST', url: `/api/v1/admin/activities/${draft.json().id}/publish`, headers, payload: { expectedVersion: updated.json().version } })
    const rejected = await app.inject({ method: 'POST', url: `/api/v1/admin/activities/${draft.json().id}/registration/open`, headers, payload: { expectedVersion: published.json().version } })
    expect(rejected.statusCode).toBe(409)
    expect(rejected.json().code).toBe('ACTIVITY_REGISTRATION_CLOSED')
    const reopened = await app.inject({ method: 'POST', url: `/api/v1/admin/activities/${draft.json().id}/registration/open`, headers, payload: { expectedVersion: rejected.json().version ?? published.json().version, overrideDeadline: true } })
    expect(reopened.statusCode).toBe(200)
    expect(reopened.json().registrationOpen).toBe(true)
  })

  it('accepts an incomplete draft without a registration deadline but requires it for publication', async () => {
    const center = await prisma.center.create({ data: { slug: 'activity-draft-deadline', name: 'Activity draft deadline' } })
    const owner = await createLoginAccount(prisma, 'activity-draft-deadline-owner', { adminLevel: 'OWNER', studentId: '202608110107' })
    const headers = await login(owner.username)
    const draft = await app.inject({ method: 'POST', url: '/api/v1/admin/activities', headers, payload: {
      expectedVersion: 0, centerId: center.id, slug: 'draft-without-deadline', title: '', type: 'workshop', date: '', time: '', location: '', summary: '', content: '', agenda: [],
    } })
    expect(draft.statusCode).toBe(201)
    expect(draft.json().registrationEndAt).toBeNull()
    const publish = await app.inject({ method: 'POST', url: `/api/v1/admin/activities/${draft.json().id}/publish`, headers, payload: { expectedVersion: draft.json().version } })
    expect(publish.statusCode).toBe(422)
    expect(publish.json().code).toBe('ACTIVITY_INCOMPLETE')
  })

  it('requires an explicit deadline override to reopen registration after expiry', async () => {
    const center = await prisma.center.create({ data: { slug: 'activity-expiry-override', name: 'Activity expiry override' } })
    const owner = await createLoginAccount(prisma, 'activity-expiry-override-owner', { adminLevel: 'OWNER', studentId: '202608110108' })
    const headers = await login(owner.username)
    const draft = await createDraft(headers, center.id, 'expiry-override-activity')
    const attachment = await cover(headers, center.id, draft.json().id)
    const updated = await app.inject({ method: 'PATCH', url: `/api/v1/admin/activities/${draft.json().id}`, headers, payload: { expectedVersion: draft.json().version, coverAttachmentId: attachment.id, registrationEndAt: '2020-01-01T00:00:00.000Z' } })
    const published = await app.inject({ method: 'POST', url: `/api/v1/admin/activities/${draft.json().id}/publish`, headers, payload: { expectedVersion: updated.json().version } })
    const rejected = await app.inject({ method: 'POST', url: `/api/v1/admin/activities/${draft.json().id}/registration/open`, headers, payload: { expectedVersion: published.json().version } })
    expect(rejected.statusCode).toBe(409)
    expect(rejected.json().code).toBe('ACTIVITY_REGISTRATION_CLOSED')
    const reopened = await app.inject({ method: 'POST', url: `/api/v1/admin/activities/${draft.json().id}/registration/open`, headers, payload: { expectedVersion: rejected.json().version ?? published.json().version, overrideDeadline: true } })
    expect(reopened.statusCode).toBe(200)
    expect(reopened.json().registrationOpen).toBe(true)
  })
})

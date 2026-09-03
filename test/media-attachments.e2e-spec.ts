import 'reflect-metadata'
import { createHash } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'
import { resetDatabase } from './helpers/database'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for media attachment HTTP tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target the hsd_test database')
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin
process.env.NODE_ENV = 'test'
process.env.OBJECT_STORAGE_DRIVER = 'memory'
process.env.MEDIA_SCANNER_DRIVER = 'memory'

const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const checksum = createHash('sha256').update(png).digest('hex')

describe('media attachment ownership HTTP API', () => {
  const prisma = new PrismaClient()
  let app: NestFastifyApplication

  beforeAll(async () => {
    await prisma.$connect()
    app = await createApp()
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
  })
  beforeEach(async () => resetDatabase(prisma))
  afterAll(async () => { await app?.close(); await prisma.$disconnect() })

  async function login(username: string) {
    const response = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: username, password: 'safe-password' } })
    expect(response.statusCode).toBe(201)
    return {
      cookie: authCookies(response.headers['set-cookie']), origin: testOrigin,
      'x-csrf-token': response.json().csrfToken as string, 'x-request-id': `media-${username}`,
    }
  }

  async function readyUpload(headers: Awaited<ReturnType<typeof login>>, centerId: string) {
    const intent = await app.inject({
      method: 'POST', url: '/api/v1/admin/uploads/intents', headers,
      payload: { expectedVersion: 0, centerId, fileName: 'owned.png', mimeType: 'image/png', byteSize: png.length, checksumSha256: checksum, kind: 'image' },
    })
    expect(intent.statusCode).toBe(201)
    const complete = await app.inject({
      method: 'POST', url: `/api/v1/admin/uploads/${intent.json().id}/complete`, headers,
      payload: { expectedVersion: intent.json().version, parts: [{ partNumber: 1, etag: 'test-etag' }], testContentBase64: png.toString('base64') },
    })
    expect(complete.statusCode).toBe(200)
    return complete.json()
  }

  async function createContent(headers: Awaited<ReturnType<typeof login>>, centerId: string, slug: string) {
    const response = await app.inject({
      method: 'POST', url: '/api/v1/admin/content', headers,
      payload: { centerId, kind: 'article', slug, title: slug, summary: '媒体归属测试摘要', blocks: [{ type: 'paragraph', text: '正文' }] },
    })
    expect(response.statusCode).toBe(201)
    return response.json()
  }

  async function bind(headers: Awaited<ReturnType<typeof login>>, upload: Record<string, unknown>, ownerId: string, centerId: string) {
    return app.inject({
      method: 'POST', url: '/api/v1/admin/media/attachments', headers,
      payload: {
        uploadId: upload.id, expectedUploadVersion: upload.version,
        ownerType: 'content', ownerId, centerId,
        role: 'detail', kind: 'image', title: '配图', caption: '说明', alt: '安全替代文本',
        aspect: 'landscape', sortOrder: 0,
      },
    })
  }

  it('binds a ready upload exactly once and never reveals private object metadata', async () => {
    const center = await prisma.center.create({ data: { slug: 'media-owned', name: '媒体归属中心' } })
    const admin = await createLoginAccount(prisma, 'media-owned-admin', { adminLevel: 'ADMIN', adminCenterId: center.id, studentId: '202608100201' })
    const headers = await login(admin.username)
    const contentA = await createContent(headers, center.id, 'media-owner-a')
    const contentB = await createContent(headers, center.id, 'media-owner-b')
    const upload = await readyUpload(headers, center.id)

    const first = await bind(headers, upload, contentA.id, center.id)
    expect(first.statusCode).toBe(201)
    expect(first.json()).toMatchObject({ ownerType: 'content', ownerId: contentA.id, status: 'ready', version: 1 })
    expect(JSON.stringify(first.json())).not.toMatch(/objectKey|checksumSha256|original/i)

    const rebound = await bind(headers, { ...upload, version: first.json().uploadVersion }, contentB.id, center.id)
    expect(rebound.statusCode).toBe(409)
    expect(rebound.json().code).toBe('MEDIA_ATTACHMENT_ALREADY_BOUND')
  })

  it('updates attachment metadata with optimistic concurrency and keeps ownership immutable', async () => {
    const center = await prisma.center.create({ data: { slug: 'media-metadata', name: 'Media metadata' } })
    const owner = await createLoginAccount(prisma, 'media-metadata-owner', { adminLevel: 'OWNER', studentId: '202608100206' })
    const headers = await login(owner.username)
    const content = await createContent(headers, center.id, 'media-metadata-content')
    const upload = await readyUpload(headers, center.id)
    const attachment = await bind(headers, upload, content.id, center.id)
    expect(attachment.statusCode).toBe(201)
    const updated = await app.inject({ method: 'PATCH', url: `/api/v1/admin/media/attachments/${attachment.json().id}`, headers, payload: {
      expectedVersion: attachment.json().version, title: 'Updated title', caption: 'Updated caption', alt: 'Updated alt', aspect: 'wide', sortOrder: 4,
    } })
    expect(updated.statusCode, updated.body).toBe(200)
    expect(updated.json()).toMatchObject({ id: attachment.json().id, title: 'Updated title', caption: 'Updated caption', alt: 'Updated alt', aspect: 'wide', sortOrder: 4, version: 2 })
    const stale = await app.inject({ method: 'PATCH', url: `/api/v1/admin/media/attachments/${attachment.json().id}`, headers, payload: { expectedVersion: attachment.json().version, title: 'Stale' } })
    expect(stale.statusCode).toBe(409)
    expect(stale.json().code).toBe('MEDIA_ATTACHMENT_VERSION_CONFLICT')
  })

  it('rejects non-ready uploads and cross-center owner tuples', async () => {
    const alpha = await prisma.center.create({ data: { slug: 'media-alpha', name: '媒体甲中心' } })
    const beta = await prisma.center.create({ data: { slug: 'media-beta', name: '媒体乙中心' } })
    const alphaAdmin = await createLoginAccount(prisma, 'media-alpha-admin', { adminLevel: 'ADMIN', adminCenterId: alpha.id, studentId: '202608100202' })
    const owner = await createLoginAccount(prisma, 'media-global-owner', { adminLevel: 'OWNER', studentId: '202608100203' })
    const alphaHeaders = await login(alphaAdmin.username)
    const ownerHeaders = await login(owner.username)
    const betaContent = await createContent(ownerHeaders, beta.id, 'media-beta-owner')

    const pending = await app.inject({
      method: 'POST', url: '/api/v1/admin/uploads/intents', headers: alphaHeaders,
      payload: { expectedVersion: 0, centerId: alpha.id, fileName: 'pending.png', mimeType: 'image/png', byteSize: png.length, checksumSha256: checksum, kind: 'image' },
    })
    expect(pending.statusCode).toBe(201)
    const notReady = await bind(alphaHeaders, pending.json(), betaContent.id, alpha.id)
    expect(notReady.statusCode).toBe(422)
    expect(notReady.json().code).toBe('MEDIA_NOT_READY')

    const upload = await readyUpload(alphaHeaders, alpha.id)
    const crossCenter = await bind(alphaHeaders, upload, betaContent.id, alpha.id)
    expect(crossCenter.statusCode).toBe(403)
    expect(crossCenter.json().code).toBe('MEDIA_OWNER_SCOPE_MISMATCH')
  })

  it('derives the global portal visual center on the server and keeps portal ownership restricted', async () => {
    const systemCenter = await prisma.center.create({ data: { slug: 'baize-development', name: '门户系统中心' } })
    const forgedCenter = await prisma.center.create({ data: { slug: 'forged-portal-center', name: '伪造门户中心' } })
    const owner = await createLoginAccount(prisma, 'media-portal-owner', { adminLevel: 'OWNER', studentId: '202608100207' })
    const scopedAdmin = await createLoginAccount(prisma, 'media-portal-admin', {
      adminLevel: 'ADMIN', adminCenterId: systemCenter.id, studentId: '202608100208',
    })
    const ownerHeaders = await login(owner.username)
    const adminHeaders = await login(scopedAdmin.username)
    const ownerUpload = await readyUpload(ownerHeaders, systemCenter.id)

    const bound = await app.inject({
      method: 'POST', url: '/api/v1/admin/media/attachments', headers: ownerHeaders,
      payload: {
        uploadId: ownerUpload.id, expectedUploadVersion: ownerUpload.version,
        ownerType: 'portal_home', ownerId: 'global', centerId: forgedCenter.id,
        role: 'visual', kind: 'image', title: '首页视觉', caption: '', alt: '门户首页视觉',
        aspect: 'wide', sortOrder: 0,
      },
    })
    expect(bound.statusCode, bound.body).toBe(201)
    expect(bound.json()).toMatchObject({ ownerType: 'portal_home', ownerId: 'global', centerId: systemCenter.id })
    expect(await prisma.mediaAttachment.findUniqueOrThrow({ where: { id: bound.json().id } }))
      .toMatchObject({ centerId: systemCenter.id, ownerType: 'PORTAL_HOME', ownerId: 'global' })

    const adminUpload = await readyUpload(adminHeaders, systemCenter.id)
    const denied = await app.inject({
      method: 'POST', url: '/api/v1/admin/media/attachments', headers: adminHeaders,
      payload: {
        uploadId: adminUpload.id, expectedUploadVersion: adminUpload.version,
        ownerType: 'portal_join', ownerId: 'global', centerId: forgedCenter.id,
        role: 'visual', kind: 'image', title: '加入视觉', caption: '', alt: '门户加入视觉',
        aspect: 'wide', sortOrder: 0,
      },
    })
    expect(denied.statusCode).toBe(403)
    expect(denied.json().code).toBe('MEDIA_OWNER_SCOPE_MISMATCH')

    const wrongOwnerUpload = await readyUpload(ownerHeaders, systemCenter.id)
    const wrongOwner = await app.inject({
      method: 'POST', url: '/api/v1/admin/media/attachments', headers: ownerHeaders,
      payload: {
        uploadId: wrongOwnerUpload.id, expectedUploadVersion: wrongOwnerUpload.version,
        ownerType: 'portal_join', ownerId: 'not-global', centerId: forgedCenter.id,
        role: 'visual', kind: 'image', title: '错误视觉', caption: '', alt: '错误门户视觉',
        aspect: 'wide', sortOrder: 0,
      },
    })
    expect(wrongOwner.statusCode).toBe(403)
    expect(wrongOwner.json().code).toBe('MEDIA_OWNER_SCOPE_MISMATCH')
  })

  it('requires the exact content owner tuple even for another document in the same center and for global content', async () => {
    const center = await prisma.center.create({ data: { slug: 'media-exact-owner', name: 'Exact owner center' } })
    const owner = await createLoginAccount(prisma, 'media-exact-owner-account', { adminLevel: 'OWNER', studentId: '202608100205' })
    const headers = await login(owner.username)
    const contentA = await createContent(headers, center.id, 'media-exact-a')
    const contentB = await createContent(headers, center.id, 'media-exact-b')
    const upload = await readyUpload(headers, center.id)
    const attachment = await bind(headers, upload, contentA.id, center.id)
    expect(attachment.statusCode).toBe(201)

    const crossDocument = await app.inject({
      method: 'PATCH', url: `/api/v1/admin/content/${contentB.id}`, headers,
      payload: {
        expectedVersion: contentB.version,
        blocks: [{ type: 'image', attachmentId: attachment.json().id, alt: 'Wrong same-center document' }],
      },
    })
    expect(crossDocument.statusCode).toBe(403)
    expect(crossDocument.json().code).toBe('MEDIA_OWNER_SCOPE_MISMATCH')

    const globalDocument = await prisma.contentDocument.create({
      data: { slug: 'media-global-content', kind: 'ARTICLE', status: 'PENDING_PUBLICATION', createdByAccountId: owner.id },
    })
    const globalRevision = await prisma.contentRevision.create({
      data: {
        documentId: globalDocument.id, revisionNumber: 1, title: 'Global content', createdByAccountId: owner.id,
        blocks: [{ type: 'image', attachmentId: attachment.json().id, alt: 'Center media in global content' }],
      },
    })
    await prisma.contentDocument.update({ where: { id: globalDocument.id }, data: { workingRevisionId: globalRevision.id } })
    const globalPublish = await app.inject({
      method: 'POST', url: `/api/v1/admin/content/${globalDocument.id}/publish`, headers,
      payload: { expectedVersion: globalDocument.version, confirmed: true },
    })
    expect(globalPublish.statusCode).toBe(403)
    expect(globalPublish.json().code).toBe('MEDIA_OWNER_SCOPE_MISMATCH')
  })

  it('publishes only safe media variants and keeps the published snapshot immutable', async () => {
    const center = await prisma.center.create({ data: { slug: 'media-public', name: '媒体公开中心' } })
    const owner = await createLoginAccount(prisma, 'media-public-owner', { adminLevel: 'OWNER', studentId: '202608100204' })
    const headers = await login(owner.username)
    const content = await createContent(headers, center.id, 'safe-owned-image')
    const upload = await readyUpload(headers, center.id)
    const attachment = await bind(headers, upload, content.id, center.id)
    expect(attachment.statusCode).toBe(201)
    expect(attachment.json().url).toBe(`/api/v1/admin/uploads/${upload.id}/preview`)
    expect(JSON.stringify(attachment.json())).not.toContain('/api/v1/public/media/')
    const asset = await prisma.mediaAsset.findUniqueOrThrow({ where: { uploadId: upload.id } })

    const anonymousDraft = await app.inject({ method: 'GET', url: `/api/v1/public/media/${asset.publicToken}` })
    expect(anonymousDraft.statusCode).toBe(404)

    const updated = await app.inject({
      method: 'PATCH', url: `/api/v1/admin/content/${content.id}`, headers,
      payload: {
        expectedVersion: content.version, title: '含安全媒体的内容',
        blocks: [
          { type: 'paragraph', text: '正文内容' },
          { type: 'image', attachmentId: attachment.json().id, alt: '公开替代文本', caption: '公开说明' },
        ],
      },
    })
    expect(updated.statusCode).toBe(200)
    const submitted = await app.inject({ method: 'POST', url: `/api/v1/admin/content/${content.id}/submit-review`, headers, payload: { expectedVersion: updated.json().version } })
    expect(submitted.statusCode).toBe(200)
    const approved = await app.inject({ method: 'POST', url: `/api/v1/admin/content/${content.id}/approve-publication`, headers, payload: { expectedVersion: submitted.json().version } })
    expect(approved.statusCode).toBe(200)
    const published = await app.inject({ method: 'POST', url: `/api/v1/admin/content/${content.id}/publish`, headers, payload: { expectedVersion: approved.json().version, confirmed: true } })
    expect(published.statusCode).toBe(201)

    const publicResponse = await app.inject({ method: 'GET', url: '/api/v1/public/content/safe-owned-image' })
    expect(publicResponse.statusCode).toBe(200)
    expect(publicResponse.json().blocks).toEqual([
      { type: 'paragraph', text: '正文内容' },
      {
        type: 'image', url: expect.stringMatching(/^\/api\/v1\/public\/media\/[A-Za-z0-9_-]+$/),
        thumbnailUrl: expect.stringMatching(/^\/api\/v1\/public\/media\/[A-Za-z0-9_-]+\/thumbnail$/),
        alt: '公开替代文本', caption: '公开说明',
      },
    ])
    const publicJson = JSON.stringify(publicResponse.json())
    expect(publicJson).not.toMatch(/objectKey|checksum|attachmentId|mediaId|original/i)
    expect(publicJson).not.toContain(attachment.json().id)
    expect(publicJson).not.toContain(upload.id)

    const publicBytes = await app.inject({
      method: 'GET', url: `/api/v1/public/media/${asset.publicToken}`,
      headers: { 'x-request-id': center.id },
    })
    expect(publicBytes.statusCode).toBe(200)
    expect(publicBytes.headers.location).toBeUndefined()
    expect(publicBytes.headers['cache-control']).toBe('public, max-age=31536000, immutable')
    expect(publicBytes.headers.etag).toMatch(/^"[0-9a-f]{64}"$/)
    expect(publicBytes.headers['cross-origin-resource-policy']).toBe('cross-origin')
    expect(publicBytes.headers['x-request-id']).toMatch(/^req_[A-Za-z0-9_-]{20,}$/)
    expect(publicBytes.rawPayload).toEqual(png)
    const revalidated = await app.inject({
      method: 'GET', url: `/api/v1/public/media/${asset.publicToken}`,
      headers: { 'if-none-match': publicBytes.headers.etag },
    })
    expect(revalidated.statusCode).toBe(304)
    expect(revalidated.headers.etag).toBe(publicBytes.headers.etag)
    expect(JSON.stringify(publicBytes.headers)).not.toContain(asset.objectKey)
    expect(JSON.stringify(publicBytes.headers)).not.toContain(center.id)
    expect(`${JSON.stringify(publicBytes.headers)}${publicBytes.rawPayload.toString('hex')}`)
      .not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i)

    const canonicalUuids = [
      '01912345-6789-7abc-8def-0123456789ab',
      '00000000-0000-0000-0000-000000000000',
    ]
    for (const suppliedRequestId of canonicalUuids) {
      const successfulMediaRead = await app.inject({
        method: 'GET',
        url: `/api/v1/public/media/${asset.publicToken}`,
        headers: { 'x-request-id': suppliedRequestId },
      })
      expect(successfulMediaRead.statusCode).toBe(200)
      expect.soft(successfulMediaRead.headers['x-request-id']).toMatch(/^req_[A-Za-z0-9_-]{20,}$/)
      expect.soft(JSON.stringify(successfulMediaRead.headers)).not.toContain(suppliedRequestId)

      const missingMediaRead = await app.inject({
        method: 'GET',
        url: '/api/v1/public/media/missing-opaque-token',
        headers: { 'x-request-id': suppliedRequestId },
      })
      const missingMediaBody = missingMediaRead.json()
      expect(missingMediaRead.statusCode).toBe(404)
      expect.soft(missingMediaRead.headers['x-request-id']).toMatch(/^req_[A-Za-z0-9_-]{20,}$/)
      expect(missingMediaBody.requestId).toBe(missingMediaRead.headers['x-request-id'])
      expect.soft(JSON.stringify({ headers: missingMediaRead.headers, body: missingMediaBody }))
        .not.toContain(suppliedRequestId)
    }
  })

  it('dual-reads immutable snapshots written during a rolling deployment without exposing drafts', async () => {
    const center = await prisma.center.create({ data: { slug: 'media-rollout', name: 'Media rollout center' } })
    const owner = await createLoginAccount(prisma, 'media-rollout-owner', { adminLevel: 'OWNER', studentId: '202608100206' })
    const headers = await login(owner.username)

    const publishedUpload = await readyUpload(headers, center.id)
    const publishedAsset = await prisma.mediaAsset.findUniqueOrThrow({ where: { uploadId: publishedUpload.id } })
    const publishedDocument = await prisma.contentDocument.create({
      data: { centerId: center.id, slug: 'old-writer-published', kind: 'ARTICLE', status: 'PUBLISHED', createdByAccountId: owner.id, publishedAt: new Date() },
    })
    const publishedRevision = await prisma.contentRevision.create({
      data: {
        documentId: publishedDocument.id, revisionNumber: 1, title: 'Old writer publication', summary: 'Immutable snapshot',
        blocks: [{ type: 'paragraph', text: 'Draft representation' }],
        publishedBlocks: [{ type: 'image', url: `/api/v1/public/media/${publishedAsset.publicToken}`, alt: 'Published during rollout' }],
        createdByAccountId: owner.id,
      },
    })
    await prisma.contentDocument.update({
      where: { id: publishedDocument.id },
      data: { workingRevisionId: publishedRevision.id, publishedRevisionId: publishedRevision.id },
    })
    expect(await prisma.contentPublishedMediaReference.count({ where: { assetId: publishedAsset.id } })).toBe(0)

    const oldWriterRead = await app.inject({ method: 'GET', url: `/api/v1/public/media/${publishedAsset.publicToken}` })
    expect(oldWriterRead.statusCode).toBe(200)
    expect(oldWriterRead.rawPayload).toEqual(png)

    const draftUpload = await readyUpload(headers, center.id)
    const draftAsset = await prisma.mediaAsset.findUniqueOrThrow({ where: { uploadId: draftUpload.id } })
    const draftDocument = await prisma.contentDocument.create({
      data: { centerId: center.id, slug: 'old-writer-draft', kind: 'ARTICLE', status: 'DRAFT', createdByAccountId: owner.id },
    })
    const draftRevision = await prisma.contentRevision.create({
      data: {
        documentId: draftDocument.id, revisionNumber: 1, title: 'Draft only', summary: 'Private draft',
        blocks: [{ type: 'image', url: `/api/v1/public/media/${draftAsset.publicToken}`, alt: 'Must remain private' }],
        publishedBlocks: [{ type: 'image', url: `/api/v1/public/media/${draftAsset.publicToken}`, alt: 'Must remain private' }],
        createdByAccountId: owner.id,
      },
    })
    await prisma.contentDocument.update({ where: { id: draftDocument.id }, data: { workingRevisionId: draftRevision.id } })

    const draftRead = await app.inject({ method: 'GET', url: `/api/v1/public/media/${draftAsset.publicToken}` })
    expect(draftRead.statusCode).toBe(404)
  })
})

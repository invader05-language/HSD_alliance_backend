import 'reflect-metadata'
import { createHash } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.factory'
import { PrismaService } from '../src/prisma/prisma.service'
import { resetDatabase } from './helpers/database'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for resource HTTP tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target the hsd_test database')
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin
process.env.NODE_ENV = 'test'
process.env.OBJECT_STORAGE_DRIVER = 'memory'
process.env.MEDIA_SCANNER_DRIVER = 'memory'

const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const checksum = createHash('sha256').update(png).digest('hex')

describe('resources HTTP API', () => {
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
  afterAll(async () => { await app?.close(); await prisma.$disconnect() })

  async function login(username: string) {
    const response = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: username, password: 'safe-password' } })
    expect(response.statusCode).toBe(201)
    return { cookie: authCookies(response.headers['set-cookie']), origin: testOrigin, 'x-csrf-token': response.json().csrfToken as string, 'x-request-id': `resource-${username}` }
  }

  async function readyResourceAttachment(headers: Awaited<ReturnType<typeof login>>, centerId: string, resourceId: string) {
    const intent = await app.inject({ method: 'POST', url: '/api/v1/admin/uploads/intents', headers, payload: { expectedVersion: 0, centerId, fileName: 'resource-variant.png', mimeType: 'image/png', byteSize: png.length, checksumSha256: checksum, kind: 'image' } })
    expect(intent.statusCode, intent.body).toBe(201)
    const complete = await app.inject({ method: 'POST', url: `/api/v1/admin/uploads/${intent.json().id}/complete`, headers, payload: { expectedVersion: intent.json().version, parts: [{ partNumber: 1, etag: 'resource' }], testContentBase64: png.toString('base64') } })
    expect(complete.statusCode, complete.body).toBe(200)
    const attachment = await app.inject({ method: 'POST', url: '/api/v1/admin/media/attachments', headers, payload: { uploadId: complete.json().id, expectedUploadVersion: complete.json().version, ownerType: 'resource', ownerId: resourceId, centerId, role: 'detail', kind: 'image', title: 'Safe resource variant', caption: '', alt: 'Safe resource variant', aspect: 'wide', sortOrder: 0 } })
    expect(attachment.statusCode, attachment.body).toBe(201)
    return attachment.json()
  }

  it('enforces center scope, preserves version access history, exposes safe public variants, and hides unavailable or unpublished resources', async () => {
    const alpha = await prisma.center.create({ data: { slug: 'resource-alpha', name: 'Resource alpha' } })
    const beta = await prisma.center.create({ data: { slug: 'resource-beta', name: 'Resource beta' } })
    const alphaAdmin = await createLoginAccount(prisma, 'resource-alpha-admin', { adminLevel: 'ADMIN', adminCenterId: alpha.id, studentId: '202608130001' })
    const owner = await createLoginAccount(prisma, 'resource-owner', { adminLevel: 'OWNER', studentId: '202608130002' })
    const member = await createLoginAccount(prisma, 'resource-member', { adminLevel: 'MEMBER', studentId: '202608130003' })
    const alphaHeaders = await login(alphaAdmin.username)
    const ownerHeaders = await login(owner.username)
    const memberHeaders = await login(member.username)

    const denied = await app.inject({ method: 'POST', url: '/api/v1/admin/resources', headers: alphaHeaders, payload: {
      expectedVersion: 0, centerId: beta.id, slug: 'cross-center-resource', title: 'Denied resource', summary: 'Denied',
      kind: 'ARTICLE', format: 'WEB', access: 'PUBLIC', availability: 'AVAILABLE', versionLabel: 'v1.0', content: 'Denied content',
    } })
    expect(denied.statusCode, denied.body).toBe(403)

    const created = await app.inject({ method: 'POST', url: '/api/v1/admin/resources', headers: ownerHeaders, payload: {
      expectedVersion: 0, centerId: alpha.id, slug: 'member-handbook', title: 'Member handbook', summary: 'Private working handbook',
      kind: 'ARTICLE', format: 'WEB', access: 'MEMBER', availability: 'AVAILABLE', versionLabel: 'v1.0', content: 'Version one content',
    } })
    expect(created.statusCode, created.body).toBe(201)

    const publishedMemberVersion = await app.inject({ method: 'POST', url: `/api/v1/admin/resources/${created.json().id}/publish`, headers: alphaHeaders, payload: { expectedVersion: created.json().version } })
    expect(publishedMemberVersion.statusCode, publishedMemberVersion.body).toBe(201)
    const privateVersion = await app.inject({ method: 'GET', url: '/api/v1/public/resources/member-handbook/versions/v1.0' })
    expect(privateVersion.statusCode).toBe(401)
    const memberVersion = await app.inject({ method: 'GET', url: '/api/v1/public/resources/member-handbook/versions/v1.0', headers: memberHeaders })
    expect(memberVersion.statusCode).toBe(200)
    expect(memberVersion.json()).toMatchObject({ versionLabel: 'v1.0', access: 'member', content: 'Version one content' })
    const publicList = await app.inject({ method: 'GET', url: '/api/v1/public/resources' })
    expect(publicList.statusCode, publicList.body).toBe(200)
    expect(publicList.json().items).toEqual([expect.objectContaining({
      slug: 'member-handbook', title: 'Member handbook', summary: 'Private working handbook',
      kind: 'article', format: 'web', versionLabel: 'v1.0', access: 'member',
    })])
    expect(JSON.stringify(publicList.json())).not.toMatch(/content|variant|attachmentId|objectKey|storageKey|centerId/)
    const secondVersion = await app.inject({ method: 'POST', url: `/api/v1/admin/resources/${created.json().id}/versions`, headers: alphaHeaders, payload: {
      expectedVersion: publishedMemberVersion.json().version, versionLabel: 'v1.1', content: 'Version two content', access: 'PUBLIC', availability: 'AVAILABLE',
    } })
    expect(secondVersion.statusCode, secondVersion.body).toBe(201)
    expect(secondVersion.json()).toMatchObject({ versionLabel: 'v1.1', access: 'public', availability: 'available' })

    const history = await app.inject({ method: 'GET', url: `/api/v1/admin/resources/${created.json().id}/versions`, headers: alphaHeaders })
    expect(history.statusCode).toBe(200)
    expect(history.json().items).toEqual(expect.arrayContaining([
      expect.objectContaining({ versionLabel: 'v1.0', access: 'member' }),
      expect.objectContaining({ versionLabel: 'v1.1', access: 'public' }),
    ]))

    const published = await app.inject({ method: 'POST', url: `/api/v1/admin/resources/${created.json().id}/publish`, headers: alphaHeaders, payload: { expectedVersion: secondVersion.json().resourceVersion } })
    expect(published.statusCode, published.body).toBe(201)

    const publicResource = await app.inject({ method: 'GET', url: '/api/v1/public/resources/member-handbook' })
    expect(publicResource.statusCode).toBe(200)
    expect(publicResource.json()).toMatchObject({ slug: 'member-handbook', versionLabel: 'v1.1', access: 'public', content: 'Version two content' })
    expect(JSON.stringify(publicResource.json())).not.toMatch(/"(?:id|centerId|accountId|objectKey|storageKey)"/)

    const unpublishedPublicVersion = await app.inject({ method: 'POST', url: `/api/v1/admin/resources/${created.json().id}/versions`, headers: alphaHeaders, payload: {
      expectedVersion: published.json().version, versionLabel: 'v1.2', content: 'Unpublished public content', access: 'PUBLIC', availability: 'AVAILABLE',
    } })
    expect(unpublishedPublicVersion.statusCode, unpublishedPublicVersion.body).toBe(201)
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/resources/member-handbook/versions/v1.2' })).statusCode).toBe(404)

    const unavailable = await app.inject({ method: 'POST', url: `/api/v1/admin/resources/${created.json().id}/versions`, headers: alphaHeaders, payload: {
      expectedVersion: unpublishedPublicVersion.json().resourceVersion, versionLabel: 'v1.3', content: 'Unavailable content', access: 'PUBLIC', availability: 'UNAVAILABLE',
    } })
    expect(unavailable.statusCode).toBe(201)
    const unavailablePublished = await app.inject({ method: 'POST', url: `/api/v1/admin/resources/${created.json().id}/publish`, headers: alphaHeaders, payload: { expectedVersion: unavailable.json().resourceVersion } })
    expect(unavailablePublished.statusCode).toBe(422)
    expect((await app.inject({ method: 'POST', url: `/api/v1/admin/resources/${created.json().id}/offline`, headers: alphaHeaders, payload: { expectedVersion: unavailable.json().resourceVersion, reason: 'Withdrawn' } })).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/resources/member-handbook' })).statusCode).toBe(404)
  })

  it('rejects arbitrary file content and publishes non-article resources only through an owned ready safe variant', async () => {
    const center = await prisma.center.create({ data: { slug: 'resource-files', name: 'Resource files' } })
    const owner = await createLoginAccount(prisma, 'resource-files-owner', { adminLevel: 'OWNER', studentId: '202608130004' })
    const headers = await login(owner.username)
    const arbitrary = await app.inject({ method: 'POST', url: '/api/v1/admin/resources', headers, payload: { expectedVersion: 0, centerId: center.id, slug: 'unsafe-pdf', title: 'Unsafe PDF', summary: 'Must reject arbitrary content', kind: 'PDF', format: 'PDF', access: 'PUBLIC', availability: 'AVAILABLE', versionLabel: 'v1.0', content: 'https://untrusted.example/file.pdf' } })
    expect(arbitrary.statusCode, arbitrary.body).toBe(422)

    const created = await app.inject({ method: 'POST', url: '/api/v1/admin/resources', headers, payload: { expectedVersion: 0, centerId: center.id, slug: 'safe-pdf', title: 'Safe PDF', summary: 'Owned safe variant', kind: 'PDF', format: 'PDF', access: 'PUBLIC', availability: 'AVAILABLE', versionLabel: 'v1.0', content: '' } })
    expect(created.statusCode, created.body).toBe(201)
    expect((await app.inject({ method: 'POST', url: `/api/v1/admin/resources/${created.json().id}/publish`, headers, payload: { expectedVersion: created.json().version } })).statusCode).toBe(422)

    const attachment = await readyResourceAttachment(headers, center.id, created.json().id)
    const version = await app.inject({ method: 'POST', url: `/api/v1/admin/resources/${created.json().id}/versions`, headers, payload: { expectedVersion: created.json().version, versionLabel: 'v1.1', content: '', access: 'PUBLIC', availability: 'AVAILABLE', attachmentId: attachment.id } })
    expect(version.statusCode, version.body).toBe(201)
    const published = await app.inject({ method: 'POST', url: `/api/v1/admin/resources/${created.json().id}/publish`, headers, payload: { expectedVersion: version.json().resourceVersion } })
    expect(published.statusCode, published.body).toBe(201)
    const publicResource = await app.inject({ method: 'GET', url: '/api/v1/public/resources/safe-pdf' })
    expect(publicResource.statusCode).toBe(200)
    expect(publicResource.json()).toMatchObject({ kind: 'pdf', format: 'pdf', versionLabel: 'v1.1', content: '', variant: { url: expect.stringMatching(/^\/api\/v1\/public\/media\//) } })
    expect(JSON.stringify(publicResource.json())).not.toMatch(/attachmentId|objectKey|storageKey/)
    expect((await app.inject({ method: 'GET', url: publicResource.json().variant.url })).statusCode).toBe(200)
  })

  it('does not authorize member-only resource safe variants for anonymous media reads', async () => {
    const center = await prisma.center.create({ data: { slug: 'member-resource-files', name: 'Member resource files' } })
    const owner = await createLoginAccount(prisma, 'member-resource-owner', { adminLevel: 'OWNER', studentId: '202608130005' })
    const member = await createLoginAccount(prisma, 'member-resource-reader', { adminLevel: 'MEMBER', studentId: '202608130006' })
    const ownerHeaders = await login(owner.username)
    const memberHeaders = await login(member.username)
    const created = await app.inject({ method: 'POST', url: '/api/v1/admin/resources', headers: ownerHeaders, payload: { expectedVersion: 0, centerId: center.id, slug: 'member-pdf', title: 'Member PDF', summary: 'Member-only safe variant', kind: 'PDF', format: 'PDF', access: 'MEMBER', availability: 'AVAILABLE', versionLabel: 'v1.0', content: '' } })
    expect(created.statusCode, created.body).toBe(201)
    const attachment = await readyResourceAttachment(ownerHeaders, center.id, created.json().id)
    const version = await app.inject({ method: 'POST', url: `/api/v1/admin/resources/${created.json().id}/versions`, headers: ownerHeaders, payload: { expectedVersion: created.json().version, versionLabel: 'v1.1', content: '', access: 'MEMBER', availability: 'AVAILABLE', attachmentId: attachment.id } })
    expect(version.statusCode, version.body).toBe(201)
    const published = await app.inject({ method: 'POST', url: `/api/v1/admin/resources/${created.json().id}/publish`, headers: ownerHeaders, payload: { expectedVersion: version.json().resourceVersion } })
    expect(published.statusCode, published.body).toBe(201)

    expect((await app.inject({ method: 'GET', url: '/api/v1/public/resources/member-pdf' })).statusCode).toBe(404)
    const memberResource = await app.inject({ method: 'GET', url: '/api/v1/public/resources/member-pdf/versions/v1.1', headers: memberHeaders })
    expect(memberResource.statusCode, memberResource.body).toBe(200)
    expect(memberResource.json().variant.url).toBe('/api/v1/public/resources/member-pdf/versions/v1.1/variant')
    expect((await app.inject({ method: 'GET', url: memberResource.json().variant.url })).statusCode).toBe(401)
    const memberVariant = await app.inject({ method: 'GET', url: memberResource.json().variant.url, headers: memberHeaders })
    expect(memberVariant.statusCode).toBe(200)
    expect(memberVariant.rawPayload).toEqual(png)
    const asset = await prisma.mediaAttachment.findUniqueOrThrow({ where: { id: attachment.id }, include: { asset: true } })
    expect((await app.inject({ method: 'GET', url: `/api/v1/public/media/${asset.asset.publicToken}` })).statusCode).toBe(404)
  })

  it('lists and reads canonical resources within live center scope without CSRF', async () => {
    const alpha = await prisma.center.create({ data: { slug: 'resource-read-alpha', name: 'Resource read alpha' } })
    const beta = await prisma.center.create({ data: { slug: 'resource-read-beta', name: 'Resource read beta' } })
    const alphaAdmin = await createLoginAccount(prisma, 'resource-read-alpha-admin', {
      adminLevel: 'ADMIN', adminCenterId: alpha.id, studentId: '202608130010',
    })
    const member = await createLoginAccount(prisma, 'resource-read-member', {
      adminLevel: 'MEMBER', studentId: '202608130011',
    })
    const owner = await createLoginAccount(prisma, 'resource-read-owner', {
      adminLevel: 'OWNER', studentId: '202608130012',
    })
    const alphaHeaders = await login(alphaAdmin.username)
    const memberHeaders = await login(member.username)
    const ownerHeaders = await login(owner.username)

    const create = (headers: Awaited<ReturnType<typeof login>>, payload: Record<string, unknown>) => app.inject({
      method: 'POST', url: '/api/v1/admin/resources', headers,
      payload: { expectedVersion: 0, versionLabel: 'v1.0', content: '', ...payload },
    })
    const alphaArticle = await create(alphaHeaders, {
      centerId: alpha.id, slug: 'alpha-resource-guide', title: 'Alpha searchable guide', summary: 'Alpha summary',
      kind: 'ARTICLE', format: 'WEB', access: 'PUBLIC', availability: 'AVAILABLE', content: 'Alpha working content',
    })
    const alphaDocx = await create(ownerHeaders, {
      centerId: alpha.id, slug: 'alpha-resource-docx', title: 'Alpha member document', summary: 'Private document',
      kind: 'DOCX', format: 'DOCX', access: 'MEMBER', availability: 'UNAVAILABLE',
    })
    const betaExternal = await create(ownerHeaders, {
      centerId: beta.id, slug: 'beta-resource-external', title: 'Beta external link', summary: 'Beta summary',
      kind: 'EXTERNAL', format: 'EXTERNAL', access: 'PUBLIC', availability: 'AVAILABLE',
    })
    for (const response of [alphaArticle, alphaDocx, betaExternal]) expect(response.statusCode, response.body).toBe(201)
    const published = await app.inject({
      method: 'POST', url: `/api/v1/admin/resources/${alphaArticle.json().id}/publish`, headers: alphaHeaders,
      payload: { expectedVersion: alphaArticle.json().version },
    })
    expect(published.statusCode, published.body).toBe(201)
    const tiedUpdatedAt = new Date('2036-02-03T04:05:06.000Z')
    await prisma.resource.updateMany({ data: { updatedAt: tiedUpdatedAt } })

    expect((await app.inject({ method: 'GET', url: '/api/v1/admin/resources' })).statusCode).toBe(401)
    expect((await app.inject({
      method: 'GET', url: '/api/v1/admin/resources', headers: { cookie: memberHeaders.cookie },
    })).statusCode).toBe(403)

    const listQuerySpy = vi.spyOn(app.get(PrismaService).resource, 'findMany')
    const alphaList = await app.inject({
      method: 'GET', url: '/api/v1/admin/resources', headers: { cookie: alphaHeaders.cookie },
    })
    const listQuery = listQuerySpy.mock.calls.at(-1)?.[0]
    listQuerySpy.mockRestore()
    expect(listQuery).not.toHaveProperty('include')
    expect(listQuery).toEqual(expect.objectContaining({
      select: expect.objectContaining({
        workingVersion: {
          select: {
            revisionNumber: true, versionLabel: true, access: true,
            availability: true, attachmentId: true,
          },
        },
      }),
    }))
    expect((listQuery as { select: Record<string, unknown> }).select).not.toHaveProperty('offlineReason')
    expect(alphaList.statusCode, alphaList.body).toBe(200)
    expect(alphaList.json()).toMatchObject({ page: 1, pageSize: 20, total: 2 })
    expect(alphaList.json().items.map((item: { id: string }) => item.id).sort()).toEqual(
      [alphaArticle.json().id, alphaDocx.json().id].sort(),
    )
    const summary = alphaList.json().items.find((item: { id: string }) => item.id === alphaArticle.json().id)
    expect(summary).toMatchObject({
      id: alphaArticle.json().id, centerId: alpha.id, slug: 'alpha-resource-guide',
      title: 'Alpha searchable guide', summary: 'Alpha summary', kind: 'article', format: 'web',
      status: 'published', version: published.json().version, versionLabel: 'v1.0', access: 'public',
      availability: 'available', attachmentId: null, revisionNumber: 1,
      createdBy: { id: alphaAdmin.id, username: alphaAdmin.username, displayName: alphaAdmin.person.name },
      createdAt: expect.any(String), updatedAt: tiedUpdatedAt.toISOString(), publishedAt: expect.any(String), offlineAt: null,
    })
    for (const forbiddenField of ['content', 'offlineReason', 'category', 'downloads']) {
      expect(summary).not.toHaveProperty(forbiddenField)
    }

    const detailQuerySpy = vi.spyOn(app.get(PrismaService).resource, 'findUnique')
    const detail = await app.inject({
      method: 'GET', url: `/api/v1/admin/resources/${alphaArticle.json().id}`,
      headers: { cookie: alphaHeaders.cookie },
    })
    const detailQuery = detailQuerySpy.mock.calls.at(-1)?.[0]
    detailQuerySpy.mockRestore()
    expect(detailQuery).not.toHaveProperty('include')
    expect(detailQuery).toEqual(expect.objectContaining({
      select: expect.objectContaining({
        offlineReason: true,
        workingVersion: { select: expect.objectContaining({ content: true }) },
      }),
    }))
    expect((detailQuery as {
      select: { workingVersion: { select: Record<string, unknown> } }
    }).select.workingVersion.select).not.toHaveProperty('publicSnapshot')
    expect(detail.statusCode, detail.body).toBe(200)
    expect(detail.json()).toMatchObject({
      id: alphaArticle.json().id, content: 'Alpha working content', offlineAt: null, offlineReason: null,
      createdBy: { id: alphaAdmin.id, username: alphaAdmin.username, displayName: alphaAdmin.person.name },
      createdAt: expect.any(String), updatedAt: tiedUpdatedAt.toISOString(),
    })
    for (const forbiddenField of ['category', 'downloads']) expect(detail.json()).not.toHaveProperty(forbiddenField)
    expect(['public', 'member']).toContain(detail.json().access)

    const filtered = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/resources?centerId=${alpha.id}&q=searchable&status=published&kind=article&format=web&access=public&availability=available`,
      headers: { cookie: ownerHeaders.cookie },
    })
    expect(filtered.statusCode, filtered.body).toBe(200)
    expect(filtered.json().items.map((item: { id: string }) => item.id)).toEqual([alphaArticle.json().id])

    const firstPage = await app.inject({
      method: 'GET', url: '/api/v1/admin/resources?page=1&pageSize=2', headers: { cookie: ownerHeaders.cookie },
    })
    expect(firstPage.statusCode, firstPage.body).toBe(200)
    expect(firstPage.json()).toMatchObject({ page: 1, pageSize: 2, total: 3 })
    expect(firstPage.json().items.map((item: { id: string }) => item.id)).toEqual(
      [alphaArticle.json().id, alphaDocx.json().id, betaExternal.json().id].sort().slice(0, 2),
    )
    expect((await app.inject({
      method: 'GET', url: '/api/v1/admin/resources?page=999', headers: { cookie: ownerHeaders.cookie },
    })).json()).toMatchObject({ total: 3, items: [] })

    for (const denied of [
      await app.inject({
        method: 'GET', url: `/api/v1/admin/resources?centerId=${beta.id}`, headers: { cookie: alphaHeaders.cookie },
      }),
      await app.inject({
        method: 'GET', url: `/api/v1/admin/resources/${betaExternal.json().id}`, headers: { cookie: alphaHeaders.cookie },
      }),
    ]) {
      expect(denied.statusCode, denied.body).toBe(403)
      expect(denied.json().code).toBe('RESOURCE_CENTER_SCOPE_REQUIRED')
    }

    for (const query of [
      'page=0', 'pageSize=101', `q=${'x'.repeat(101)}`, 'status=review', 'kind=image', 'format=jpeg',
      'access=center', 'availability=pending', 'centerId=not-a-uuid',
    ]) {
      const response = await app.inject({
        method: 'GET', url: `/api/v1/admin/resources?${query}`, headers: { cookie: ownerHeaders.cookie },
      })
      expect(response.statusCode, `${query}: ${response.body}`).toBe(400)
    }
  })

  it('publishes typed OpenAPI schemas for admin resource list and detail', async () => {
    const document = (await app.inject({ method: 'GET', url: '/api/docs-json' })).json()
    expect(document.paths['/api/v1/admin/resources'].get.responses['200'].content['application/json'].schema)
      .toEqual({ $ref: '#/components/schemas/AdminResourceListResponseDto' })
    expect(document.paths['/api/v1/admin/resources/{id}'].get.responses['200'].content['application/json'].schema)
      .toEqual({ $ref: '#/components/schemas/AdminResourceResponseDto' })
    expect(document.components.schemas.AdminResourceSummaryResponseDto.required).toEqual(expect.arrayContaining([
      'id', 'centerId', 'slug', 'title', 'kind', 'format', 'status', 'version', 'createdBy', 'createdAt', 'updatedAt',
    ]))
    expect(document.components.schemas.AdminResourceSummaryResponseDto.properties.content).toBeUndefined()
    expect(document.components.schemas.AdminResourceListResponseDto.properties.items).toEqual({
      type: 'array', items: { $ref: '#/components/schemas/AdminResourceSummaryResponseDto' },
    })
    expect(document.paths['/api/v1/admin/resources'].get.parameters).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'page', schema: expect.objectContaining({ type: 'integer' }) }),
      expect.objectContaining({ name: 'pageSize', schema: expect.objectContaining({ type: 'integer', maximum: 100 }) }),
      expect.objectContaining({ name: 'access', schema: expect.objectContaining({ enum: ['public', 'member'] }) }),
    ]))
    for (const field of ['page', 'pageSize', 'total']) {
      expect(document.components.schemas.AdminResourceListResponseDto.properties[field].type).toBe('integer')
    }
  })
})

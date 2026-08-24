import 'reflect-metadata'
import { createHash } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.factory'
import { PrismaService } from '../src/prisma/prisma.service'
import { resetDatabase } from './helpers/database'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'
import { OBJECT_STORAGE_PORT, type ObjectStoragePort } from '../src/storage/object-storage.port'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for upload HTTP tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target the hsd_test database')
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin
process.env.NODE_ENV = 'test'
process.env.OBJECT_STORAGE_DRIVER = 'memory'
process.env.MEDIA_SCANNER_DRIVER = 'memory'

const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const jpeg = Buffer.from('ffd8ffe000104a4649460001', 'hex')
const sha256 = (value: Buffer) => createHash('sha256').update(value).digest('hex')
const nestedKeys = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.flatMap(nestedKeys)
  if (!value || typeof value !== 'object') return []
  return Object.entries(value).flatMap(([key, child]) => [key, ...nestedKeys(child)])
}
const forbiddenUploadKey = /(?:checksum|objectkey|storageuploadid|safeobjectkey|thumbnailobjectkey|upload|url|headers|token|secret|password|cookie)/i
const openApiSchemaPropertyKeys = (document: Record<string, unknown>, rootSchema: unknown): string[] => {
  const keys: string[] = []
  const seenRefs = new Set<string>()
  const asRecord = (value: unknown): Record<string, unknown> | null => (
    value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
  )
  const resolveRef = (ref: string): unknown => {
    let value: unknown = document
    for (const rawSegment of ref.slice(2).split('/')) {
      const record = asRecord(value)
      if (!record) return undefined
      const segment = rawSegment.replaceAll('~1', '/').replaceAll('~0', '~')
      value = record[segment]
    }
    return value
  }
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item)
      return
    }
    const schema = asRecord(value)
    if (!schema) return
    if (typeof schema.$ref === 'string') {
      if (seenRefs.has(schema.$ref)) return
      seenRefs.add(schema.$ref)
      visit(resolveRef(schema.$ref))
    }
    const properties = asRecord(schema.properties)
    if (properties) {
      for (const [key, child] of Object.entries(properties)) {
        keys.push(key)
        visit(child)
      }
    }
    visit(schema.items)
    visit(schema.additionalProperties)
    for (const keyword of ['allOf', 'oneOf', 'anyOf'] as const) visit(schema[keyword])
  }
  visit(rootSchema)
  return keys
}

describe('owned direct upload HTTP API', () => {
  const prisma = new PrismaClient()
  let app: NestFastifyApplication

  beforeAll(async () => {
    await prisma.$connect()
    app = await createApp()
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
  })

  beforeEach(async () => {
    delete process.env.OBJECT_STORAGE_UNAVAILABLE
    delete process.env.MEDIA_SCANNER_UNAVAILABLE
    delete process.env.UPLOAD_INTENT_TTL_SECONDS
    await resetDatabase(prisma)
  })

  afterAll(async () => {
    await app?.close()
    await prisma.$disconnect()
  })

  async function login(username: string) {
    const response = await app.inject({
      method: 'POST', url: '/api/v1/auth/login',
      payload: { account: username, password: 'safe-password' },
    })
    expect(response.statusCode).toBe(201)
    return {
      cookie: authCookies(response.headers['set-cookie']), origin: testOrigin,
      'x-csrf-token': response.json().csrfToken as string,
      'x-request-id': `uploads-${username}`,
    }
  }

  async function createIntent(headers: Awaited<ReturnType<typeof login>>, centerId: string, overrides: Record<string, unknown> = {}) {
    return app.inject({
      method: 'POST', url: '/api/v1/admin/uploads/intents', headers,
      payload: {
        expectedVersion: 0,
        centerId,
        fileName: 'banner.png',
        mimeType: 'image/png',
        byteSize: png.length,
        checksumSha256: sha256(png),
        kind: 'image',
        ...overrides,
      },
    })
  }

  async function complete(headers: Awaited<ReturnType<typeof login>>, upload: Record<string, unknown>, content = png) {
    return app.inject({
      method: 'POST', url: `/api/v1/admin/uploads/${upload.id}/complete`, headers,
      payload: {
        expectedVersion: upload.version,
        parts: [{ partNumber: 1, etag: 'test-etag' }],
        testContentBase64: content.toString('base64'),
      },
    })
  }

  it('requires both an authenticated admin session and matching CSRF proof for mutations', async () => {
    const center = await prisma.center.create({ data: { slug: 'upload-auth', name: '上传鉴权中心' } })
    const admin = await createLoginAccount(prisma, 'upload-auth-admin', {
      adminLevel: 'ADMIN', adminCenterId: center.id, studentId: '202608100101',
    })
    const headers = await login(admin.username)
    const payload = {
      expectedVersion: 0, centerId: center.id, fileName: 'banner.png', mimeType: 'image/png',
      byteSize: png.length, checksumSha256: sha256(png), kind: 'image',
    }

    const anonymous = await app.inject({ method: 'POST', url: '/api/v1/admin/uploads/intents', payload })
    expect(anonymous.statusCode).toBe(401)

    const missingCsrf = await app.inject({
      method: 'POST', url: '/api/v1/admin/uploads/intents',
      headers: { cookie: headers.cookie, origin: testOrigin }, payload,
    })
    expect(missingCsrf.statusCode).toBe(403)

    const created = await createIntent(headers, center.id)
    expect(created.statusCode).toBe(201)
    expect(created.json()).toMatchObject({ status: 'uploading', version: 1, kind: 'image' })
    expect(JSON.stringify(created.json())).not.toContain('objectKey')
  })

  it('rejects oversized images and videos before creating storage work', async () => {
    const center = await prisma.center.create({ data: { slug: 'upload-limits', name: '上传限制中心' } })
    const owner = await createLoginAccount(prisma, 'upload-limit-owner', { adminLevel: 'OWNER', studentId: '202608100102' })
    const headers = await login(owner.username)

    for (const input of [
      { fileName: 'large.png', mimeType: 'image/png', kind: 'image', byteSize: 10 * 1024 * 1024 + 1 },
      { fileName: 'large.mp4', mimeType: 'video/mp4', kind: 'video', byteSize: 200 * 1024 * 1024 + 1 },
    ]) {
      const response = await createIntent(headers, center.id, input)
      expect(response.statusCode).toBe(413)
      expect(response.json().code).toBe('UPLOAD_SIZE_LIMIT_EXCEEDED')
    }
  })

  it('fails closed on MIME magic mismatch and checksum mismatch', async () => {
    const center = await prisma.center.create({ data: { slug: 'upload-integrity', name: '上传完整性中心' } })
    const owner = await createLoginAccount(prisma, 'upload-integrity-owner', { adminLevel: 'OWNER', studentId: '202608100103' })
    const headers = await login(owner.username)

    const mimeIntent = await createIntent(headers, center.id)
    expect(mimeIntent.statusCode).toBe(201)
    const mimeMismatch = await complete(headers, mimeIntent.json(), jpeg)
    expect(mimeMismatch.statusCode).toBe(422)
    expect(mimeMismatch.json().code).toBe('UPLOAD_MIME_MISMATCH')

    const checksumIntent = await createIntent(headers, center.id)
    expect(checksumIntent.statusCode).toBe(201)
    const checksumMismatch = await complete(headers, checksumIntent.json(), Buffer.concat([png, Buffer.from('changed')]))
    expect(checksumMismatch.statusCode).toBe(422)
    expect(checksumMismatch.json().code).toBe('UPLOAD_CHECKSUM_MISMATCH')
  })

  it('pins the completion bridge to the declared length, checksum and kind-specific hard limit', async () => {
    const center = await prisma.center.create({ data: { slug: 'upload-pinned-completion', name: 'Pinned completion center' } })
    const owner = await createLoginAccount(prisma, 'upload-pinned-owner', { adminLevel: 'OWNER', studentId: '202608100110' })
    const headers = await login(owner.username)
    const intent = await createIntent(headers, center.id)
    expect(intent.statusCode).toBe(201)
    const storage = app.get<ObjectStoragePort>(OBJECT_STORAGE_PORT)
    const originalComplete = storage.completeMultipart.bind(storage)
    let completionInput: Record<string, unknown> | undefined
    const completeStorage = vi.spyOn(storage, 'completeMultipart').mockImplementation(async (input) => {
      completionInput = input as unknown as Record<string, unknown>
      return originalComplete(input)
    })

    try {
      const response = await complete(headers, intent.json())
      expect(response.statusCode).toBe(200)
      expect(completionInput).toMatchObject({
        expectedByteSize: png.length,
        expectedChecksumSha256: sha256(png),
        maximumByteSize: 10 * 1024 * 1024,
      })
    } finally {
      completeStorage.mockRestore()
    }
  })

  it('rejects completion of an expired intent and stale optimistic versions', async () => {
    const center = await prisma.center.create({ data: { slug: 'upload-expired', name: '上传过期中心' } })
    const owner = await createLoginAccount(prisma, 'upload-expired-owner', { adminLevel: 'OWNER', studentId: '202608100104' })
    const headers = await login(owner.username)
    process.env.UPLOAD_INTENT_TTL_SECONDS = '0'
    const expiredIntent = await createIntent(headers, center.id)
    expect(expiredIntent.statusCode).toBe(201)
    const expired = await complete(headers, expiredIntent.json())
    expect(expired.statusCode).toBe(410)
    expect(expired.json().code).toBe('UPLOAD_INTENT_EXPIRED')

    delete process.env.UPLOAD_INTENT_TTL_SECONDS
    const intent = await createIntent(headers, center.id)
    const stale = await app.inject({
      method: 'POST', url: `/api/v1/admin/uploads/${intent.json().id}/complete`, headers,
      payload: { expectedVersion: 99, parts: [{ partNumber: 1, etag: 'x' }], testContentBase64: png.toString('base64') },
    })
    expect(stale.statusCode).toBe(409)
    expect(stale.json().code).toBe('UPLOAD_VERSION_CONFLICT')
  })

  it('hides foreign and cross-center uploads from ordinary administrators', async () => {
    const alpha = await prisma.center.create({ data: { slug: 'upload-alpha', name: '上传甲中心' } })
    const beta = await prisma.center.create({ data: { slug: 'upload-beta', name: '上传乙中心' } })
    const alphaAdmin = await createLoginAccount(prisma, 'upload-alpha-admin', { adminLevel: 'ADMIN', adminCenterId: alpha.id, studentId: '202608100105' })
    const betaAdmin = await createLoginAccount(prisma, 'upload-beta-admin', { adminLevel: 'ADMIN', adminCenterId: beta.id, studentId: '202608100106' })
    const alphaHeaders = await login(alphaAdmin.username)
    const betaHeaders = await login(betaAdmin.username)
    const intent = await createIntent(alphaHeaders, alpha.id)
    expect(intent.statusCode).toBe(201)

    const foreignRead = await app.inject({ method: 'GET', url: `/api/v1/admin/uploads/${intent.json().id}`, headers: betaHeaders })
    expect(foreignRead.statusCode).toBe(404)
    const foreignComplete = await complete(betaHeaders, intent.json())
    expect(foreignComplete.statusCode).toBe(404)
    expect(await createIntent(alphaHeaders, beta.id)).toMatchObject({ statusCode: 403 })
  })

  it('fails closed when object storage or malware scanning is unavailable', async () => {
    const center = await prisma.center.create({ data: { slug: 'upload-outage', name: '上传故障中心' } })
    const owner = await createLoginAccount(prisma, 'upload-outage-owner', { adminLevel: 'OWNER', studentId: '202608100107' })
    const headers = await login(owner.username)

    process.env.OBJECT_STORAGE_UNAVAILABLE = 'true'
    const storageFailure = await createIntent(headers, center.id)
    expect(storageFailure.statusCode).toBe(503)
    expect(storageFailure.json().code).toBe('OBJECT_STORAGE_UNAVAILABLE')

    delete process.env.OBJECT_STORAGE_UNAVAILABLE
    const intent = await createIntent(headers, center.id)
    expect(intent.statusCode).toBe(201)
    process.env.MEDIA_SCANNER_UNAVAILABLE = 'true'
    const scanFailure = await complete(headers, intent.json())
    expect(scanFailure.statusCode).toBe(503)
    expect(scanFailure.json().code).toBe('MEDIA_SCANNER_UNAVAILABLE')
    const status = await app.inject({ method: 'GET', url: `/api/v1/admin/uploads/${intent.json().id}`, headers })
    expect(status.statusCode).toBe(200)
    expect(status.json()).toMatchObject({ status: 'failed' })
    expect(JSON.stringify(status.json())).not.toContain('objectKey')
  })

  it('allows only one concurrent completion and never lets a losing completion overwrite ready state', async () => {
    const center = await prisma.center.create({ data: { slug: 'upload-race', name: 'Upload race center' } })
    const owner = await createLoginAccount(prisma, 'upload-race-owner', { adminLevel: 'OWNER', studentId: '202608100109' })
    const headers = await login(owner.username)
    const intent = await createIntent(headers, center.id)
    expect(intent.statusCode).toBe(201)
    const completeStorage = vi.spyOn(app.get<ObjectStoragePort>(OBJECT_STORAGE_PORT), 'completeMultipart')

    try {
      const responses = await Promise.all([
        complete(headers, intent.json()),
        complete(headers, intent.json()),
      ])

      expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 409])
      expect(responses.find((response) => response.statusCode === 409)?.json().code).toBe('UPLOAD_VERSION_CONFLICT')
      expect(completeStorage).toHaveBeenCalledTimes(1)
      expect(await prisma.mediaAsset.count({ where: { uploadId: intent.json().id } })).toBe(1)
      expect(await prisma.auditEvent.count({ where: { action: 'upload.completed', targetId: intent.json().id } })).toBe(1)
      expect(await prisma.upload.findUniqueOrThrow({ where: { id: intent.json().id } })).toMatchObject({ status: 'READY', version: 2, failureCode: null })
    } finally {
      completeStorage.mockRestore()
    }
  })

  it('serves a scoped private preview as no-store bytes without leaking an object key in Location', async () => {
    const center = await prisma.center.create({ data: { slug: 'upload-preview', name: '上传预览中心' } })
    const owner = await createLoginAccount(prisma, 'upload-preview-owner', { adminLevel: 'OWNER', studentId: '202608100108' })
    const headers = await login(owner.username)
    const intent = await createIntent(headers, center.id)
    const ready = await complete(headers, intent.json())
    expect(ready.statusCode).toBe(200)

    const preview = await app.inject({ method: 'GET', url: `/api/v1/admin/uploads/${ready.json().id}/preview`, headers })
    expect(preview.statusCode).toBe(200)
    expect(preview.headers['cache-control']).toBe('no-store')
    expect(preview.headers.location).toBeUndefined()
    expect(preview.rawPayload).toEqual(png)
  })

  it('lists only owned center uploads for admins while owners receive safe global metadata without CSRF', async () => {
    const alpha = await prisma.center.create({ data: { slug: 'upload-read-alpha', name: '上传读取甲中心' } })
    const beta = await prisma.center.create({ data: { slug: 'upload-read-beta', name: '上传读取乙中心' } })
    const alphaAdmin = await createLoginAccount(prisma, 'upload-read-alpha-admin', {
      adminLevel: 'ADMIN', adminCenterId: alpha.id, studentId: '202608100120',
    })
    const alphaPeer = await createLoginAccount(prisma, 'upload-read-alpha-peer', {
      adminLevel: 'ADMIN', adminCenterId: alpha.id, studentId: '202608100121',
    })
    const betaAdmin = await createLoginAccount(prisma, 'upload-read-beta-admin', {
      adminLevel: 'ADMIN', adminCenterId: beta.id, studentId: '202608100122',
    })
    const member = await createLoginAccount(prisma, 'upload-read-member', {
      adminLevel: 'MEMBER', studentId: '202608100123',
    })
    const owner = await createLoginAccount(prisma, 'upload-read-owner', {
      adminLevel: 'OWNER', studentId: '202608100124',
    })
    const alphaHeaders = await login(alphaAdmin.username)
    const peerHeaders = await login(alphaPeer.username)
    const betaHeaders = await login(betaAdmin.username)
    const memberHeaders = await login(member.username)
    const ownerHeaders = await login(owner.username)

    const ownIntent = await createIntent(alphaHeaders, alpha.id, { fileName: 'alpha-owned-banner.png' })
    const peerIntent = await createIntent(peerHeaders, alpha.id, {
      fileName: 'alpha-peer-video.mp4', mimeType: 'video/mp4', kind: 'video',
    })
    const betaIntent = await createIntent(betaHeaders, beta.id, { fileName: 'beta-upload.png' })
    for (const response of [ownIntent, peerIntent, betaIntent]) expect(response.statusCode, response.body).toBe(201)
    expect(ownIntent.json().upload).toMatchObject({ url: expect.any(String), headers: expect.any(Object) })
    await prisma.upload.update({
      where: { id: ownIntent.json().id }, data: { status: 'FAILED', failureCode: 'TEST_SCAN_FAILURE', version: 2 },
    })
    const tiedCreatedAt = new Date('2037-03-04T05:06:07.000Z')
    await prisma.upload.updateMany({ data: { createdAt: tiedCreatedAt, updatedAt: tiedCreatedAt } })

    expect((await app.inject({ method: 'GET', url: '/api/v1/admin/uploads' })).statusCode).toBe(401)
    expect((await app.inject({
      method: 'GET', url: '/api/v1/admin/uploads', headers: { cookie: memberHeaders.cookie },
    })).statusCode).toBe(403)

    const listQuerySpy = vi.spyOn(app.get(PrismaService).upload, 'findMany')
    const adminList = await app.inject({
      method: 'GET', url: '/api/v1/admin/uploads', headers: { cookie: alphaHeaders.cookie },
    })
    const listQuery = listQuerySpy.mock.calls.at(-1)?.[0]
    listQuerySpy.mockRestore()
    expect(listQuery).not.toHaveProperty('include')
    expect(listQuery).toEqual(expect.objectContaining({ select: expect.any(Object) }))
    expect(nestedKeys((listQuery as { select: unknown }).select).filter((key) => forbiddenUploadKey.test(key))).toEqual([])
    expect(adminList.statusCode, adminList.body).toBe(200)
    expect(adminList.json()).toMatchObject({ page: 1, pageSize: 20, total: 1 })
    expect(adminList.json().items).toEqual([expect.objectContaining({
      id: ownIntent.json().id, centerId: alpha.id,
      createdBy: { id: alphaAdmin.id, username: alphaAdmin.username, displayName: alphaAdmin.person.name },
      fileName: 'alpha-owned-banner.png', mimeType: 'image/png', byteSize: png.length,
      kind: 'image', status: 'failed', version: 2, expiresAt: expect.any(String),
      failureCode: 'TEST_SCAN_FAILURE', completedAt: null,
      createdAt: tiedCreatedAt.toISOString(), updatedAt: tiedCreatedAt.toISOString(),
    })])

    const detailQuerySpy = vi.spyOn(app.get(PrismaService).upload, 'findUnique')
    const detail = await app.inject({
      method: 'GET', url: `/api/v1/admin/uploads/${ownIntent.json().id}`,
      headers: { cookie: alphaHeaders.cookie },
    })
    const detailQuery = detailQuerySpy.mock.calls.at(-1)?.[0]
    detailQuerySpy.mockRestore()
    expect(detailQuery).not.toHaveProperty('include')
    expect(detailQuery).toEqual(expect.objectContaining({ select: expect.any(Object) }))
    expect(nestedKeys((detailQuery as { select: unknown }).select).filter((key) => forbiddenUploadKey.test(key))).toEqual([])
    expect(detail.statusCode, detail.body).toBe(200)
    expect(detail.json()).toEqual(adminList.json().items[0])

    const ownerFiltered = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/uploads?centerId=${alpha.id}&q=owned&status=failed&kind=image`,
      headers: { cookie: ownerHeaders.cookie },
    })
    expect(ownerFiltered.statusCode, ownerFiltered.body).toBe(200)
    expect(ownerFiltered.json().items.map((item: { id: string }) => item.id)).toEqual([ownIntent.json().id])
    const ownerPage = await app.inject({
      method: 'GET', url: '/api/v1/admin/uploads?page=1&pageSize=2', headers: { cookie: ownerHeaders.cookie },
    })
    expect(ownerPage.statusCode, ownerPage.body).toBe(200)
    expect(ownerPage.json()).toMatchObject({ page: 1, pageSize: 2, total: 3 })
    expect(ownerPage.json().items.map((item: { id: string }) => item.id)).toEqual(
      [ownIntent.json().id, peerIntent.json().id, betaIntent.json().id].sort().slice(0, 2),
    )
    expect((await app.inject({
      method: 'GET', url: '/api/v1/admin/uploads?page=999', headers: { cookie: ownerHeaders.cookie },
    })).json()).toMatchObject({ total: 3, items: [] })

    for (const foreignId of [peerIntent.json().id, betaIntent.json().id]) {
      const denied = await app.inject({
        method: 'GET', url: `/api/v1/admin/uploads/${foreignId}`, headers: { cookie: alphaHeaders.cookie },
      })
      expect(denied.statusCode, denied.body).toBe(404)
    }
    const deniedCenterFilter = await app.inject({
      method: 'GET', url: `/api/v1/admin/uploads?centerId=${beta.id}`,
      headers: { cookie: alphaHeaders.cookie },
    })
    expect(deniedCenterFilter.statusCode, deniedCenterFilter.body).toBe(403)

    for (const projection of [adminList.json(), detail.json(), ownerPage.json()]) {
      expect(nestedKeys(projection).filter((key) => forbiddenUploadKey.test(key))).toEqual([])
    }

    for (const query of [
      'page=0', 'pageSize=101', `q=${'x'.repeat(101)}`, 'status=review', 'kind=archive', 'centerId=not-a-uuid',
    ]) {
      const response = await app.inject({
        method: 'GET', url: `/api/v1/admin/uploads?${query}`, headers: { cookie: ownerHeaders.cookie },
      })
      expect(response.statusCode, `${query}: ${response.body}`).toBe(400)
    }
  })

  it('publishes typed OpenAPI schemas for upload queue and safe detail projection', async () => {
    const document = (await app.inject({ method: 'GET', url: '/api/docs-json' })).json()
    expect(document.paths['/api/v1/admin/uploads'].get.responses['200'].content['application/json'].schema)
      .toEqual({ $ref: '#/components/schemas/UploadListResponseDto' })
    expect(document.paths['/api/v1/admin/uploads/{uploadId}'].get.responses['200'].content['application/json'].schema)
      .toEqual({ $ref: '#/components/schemas/UploadResponseDto' })
    expect(document.components.schemas.UploadResponseDto.required).toEqual(expect.arrayContaining([
      'id', 'centerId', 'createdBy', 'fileName', 'mimeType', 'byteSize', 'kind', 'status', 'version',
      'expiresAt', 'failureCode', 'completedAt', 'createdAt', 'updatedAt',
    ]))
    for (const field of ['checksumSha256', 'objectKey', 'storageUploadId', 'safeObjectKey', 'thumbnailObjectKey']) {
      expect(document.components.schemas.UploadResponseDto.properties[field]).toBeUndefined()
    }
    expect(document.components.schemas.UploadResponseDto.properties.upload).toBeUndefined()
    const uploadGetSchemas = [
      document.paths['/api/v1/admin/uploads'].get.responses['200'].content['application/json'].schema,
      document.paths['/api/v1/admin/uploads/{uploadId}'].get.responses['200'].content['application/json'].schema,
    ]
    for (const schema of uploadGetSchemas) {
      expect(openApiSchemaPropertyKeys(document, schema).filter((key) => forbiddenUploadKey.test(key))).toEqual([])
    }
    expect(document.paths['/api/v1/admin/uploads/intents'].post.responses['201'].content['application/json'].schema)
      .toEqual({ $ref: '#/components/schemas/UploadIntentResponseDto' })
    expect(document.components.schemas.UploadIntentResponseDto.required).toContain('upload')
    expect(document.components.schemas.UploadIntentResponseDto.properties.upload)
      .toEqual({ $ref: '#/components/schemas/UploadDestinationDto' })
    expect(document.components.schemas.UploadDestinationDto.required)
      .toEqual(expect.arrayContaining(['url', 'headers']))
    expect(document.components.schemas.UploadDestinationDto.properties.url).toEqual(expect.objectContaining({ type: 'string' }))
    expect(document.components.schemas.UploadDestinationDto.properties.headers).toEqual(expect.objectContaining({ type: 'object' }))
    expect(document.components.schemas.UploadListResponseDto.properties.items).toEqual({
      type: 'array', items: { $ref: '#/components/schemas/UploadResponseDto' },
    })
    expect(document.paths['/api/v1/admin/uploads'].get.parameters).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'page', schema: expect.objectContaining({ type: 'integer' }) }),
      expect.objectContaining({ name: 'pageSize', schema: expect.objectContaining({ type: 'integer', maximum: 100 }) }),
      expect.objectContaining({ name: 'status', schema: expect.objectContaining({
        enum: ['uploading', 'processing', 'ready', 'failed', 'expired'],
      }) }),
    ]))
    for (const field of ['page', 'pageSize', 'total']) {
      expect(document.components.schemas.UploadListResponseDto.properties[field].type).toBe('integer')
    }
  })
})

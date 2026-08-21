import 'reflect-metadata'
import { createHash } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.factory'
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
})

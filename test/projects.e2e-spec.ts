import 'reflect-metadata'
import { createHash } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.factory'
import { ProjectsService } from '../src/projects/projects.service'
import { resetDatabase } from './helpers/database'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for project HTTP tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target the hsd_test database')
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin
process.env.NODE_ENV = 'test'
process.env.OBJECT_STORAGE_DRIVER = 'memory'
process.env.MEDIA_SCANNER_DRIVER = 'memory'

const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const checksum = createHash('sha256').update(png).digest('hex')
let draftMemberSequence = 0

describe('projects HTTP API', () => {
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
    return {
      cookie: authCookies(response.headers['set-cookie']), origin: testOrigin,
      'x-csrf-token': response.json().csrfToken as string, 'x-request-id': `project-${username}`,
    }
  }

  async function createDraft(headers: Awaited<ReturnType<typeof login>>, centerId: string, slug: string) {
    draftMemberSequence += 1
    const member = await prisma.person.create({ data: { studentId: `project-member-${slug}-${draftMemberSequence}`, name: 'Project member', grade: '2026', className: 'Software 1', status: 'FORMAL_MEMBER' } })
    await prisma.centerMembership.create({ data: { centerId, personId: member.id, source: 'DIRECT_ENTRY' } })
    return app.inject({
      method: 'POST', url: '/api/v1/admin/projects', headers,
      payload: {
        expectedVersion: 0, centerId, slug, title: 'Project title', category: 'AI_APPLICATION', year: '2026',
        description: 'Public project description', achievement: 'Achievement', projectStage: 'Pilot',
        challenge: 'Challenge', solution: 'Solution', memberPersonIds: [member.id],
      },
    })
  }

  async function readyAttachment(headers: Awaited<ReturnType<typeof login>>, centerId: string, ownerId: string, role: 'cover' | 'detail', sortOrder = 0) {
    const intent = await app.inject({
      method: 'POST', url: '/api/v1/admin/uploads/intents', headers,
      payload: { expectedVersion: 0, centerId, fileName: `${role}-${sortOrder}.png`, mimeType: 'image/png', byteSize: png.length, checksumSha256: checksum, kind: 'image' },
    })
    expect(intent.statusCode).toBe(201)
    const complete = await app.inject({
      method: 'POST', url: `/api/v1/admin/uploads/${intent.json().id}/complete`, headers,
      payload: { expectedVersion: intent.json().version, parts: [{ partNumber: 1, etag: 'etag' }], testContentBase64: png.toString('base64') },
    })
    expect(complete.statusCode).toBe(200)
    const bound = await app.inject({
      method: 'POST', url: '/api/v1/admin/media/attachments', headers,
      payload: {
        uploadId: complete.json().id, expectedUploadVersion: complete.json().version,
        ownerType: 'project', ownerId, centerId, role, kind: 'image', title: role,
        caption: '', alt: `${role} alternative text`, aspect: 'wide', sortOrder,
      },
    })
    expect(bound.statusCode).toBe(201)
    return bound.json()
  }

  it('requires an authenticated scoped administrator and matching CSRF proof', async () => {
    const center = await prisma.center.create({ data: { slug: 'project-auth', name: 'Project auth center' } })
    const admin = await createLoginAccount(prisma, 'project-auth-admin', { adminLevel: 'ADMIN', adminCenterId: center.id, studentId: '202608110001' })
    const headers = await login(admin.username)
    const payload = { expectedVersion: 0, centerId: center.id, slug: 'secured-project', title: 'Secured project' }
    expect((await app.inject({ method: 'POST', url: '/api/v1/admin/projects', payload })).statusCode).toBe(401)
    expect((await app.inject({ method: 'POST', url: '/api/v1/admin/projects', headers: { cookie: headers.cookie, origin: testOrigin }, payload })).statusCode).toBe(403)
    expect((await createDraft(headers, center.id, 'secured-project')).statusCode).toBe(201)
  })

  it('rechecks the live administrator account inside the creation transaction after the guard has allowed the request', async () => {
    const center = await prisma.center.create({ data: { slug: 'project-live-authority', name: 'Project live authority' } })
    const admin = await createLoginAccount(prisma, 'project-live-authority-admin', { adminLevel: 'ADMIN', adminCenterId: center.id, studentId: '202608110006' })
    const headers = await login(admin.username)
    const service = app.get(ProjectsService)
    const create = service.create.bind(service)
    const spy = vi.spyOn(service, 'create').mockImplementationOnce(async (...args) => {
      await prisma.account.update({ where: { id: admin.id }, data: { status: 'DISABLED' } })
      return create(...args)
    })

    const response = await createDraft(headers, center.id, 'disabled-after-guard')
    spy.mockRestore()

    expect(response.statusCode).toBe(403)
    expect(await prisma.project.count()).toBe(0)
    expect(await prisma.auditEvent.count({ where: { action: 'project.draft.created' } })).toBe(0)
  })

  it('lists and reads only drafts within the administrator center scope', async () => {
    const alpha = await prisma.center.create({ data: { slug: 'project-read-alpha', name: 'Project read alpha' } })
    const beta = await prisma.center.create({ data: { slug: 'project-read-beta', name: 'Project read beta' } })
    const admin = await createLoginAccount(prisma, 'project-read-admin', { adminLevel: 'ADMIN', adminCenterId: alpha.id, studentId: '202608110099' })
    const owner = await createLoginAccount(prisma, 'project-read-owner', { adminLevel: 'OWNER', studentId: '202608110098' })
    const headers = await login(admin.username)
    const ownerHeaders = await login(owner.username)
    const alphaDraft = await createDraft(headers, alpha.id, 'alpha-readable-project')
    const betaDraft = await createDraft(ownerHeaders, beta.id, 'beta-hidden-project')

    const list = await app.inject({ method: 'GET', url: '/api/v1/admin/projects', headers })
    expect(list.statusCode).toBe(200)
    expect(list.json().items).toEqual([expect.objectContaining({ id: alphaDraft.json().id, slug: 'alpha-readable-project' })])
    expect((await app.inject({ method: 'GET', url: `/api/v1/admin/projects/${alphaDraft.json().id}`, headers })).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: `/api/v1/admin/projects/${betaDraft.json().id}`, headers })).statusCode).toBe(403)
  })

  it('enforces center scope, global slug uniqueness and slug immutability after first publish', async () => {
    const alpha = await prisma.center.create({ data: { slug: 'project-alpha', name: 'Project alpha' } })
    const beta = await prisma.center.create({ data: { slug: 'project-beta', name: 'Project beta' } })
    const alphaAdmin = await createLoginAccount(prisma, 'project-alpha-admin', { adminLevel: 'ADMIN', adminCenterId: alpha.id, studentId: '202608110002' })
    const owner = await createLoginAccount(prisma, 'project-owner', { adminLevel: 'OWNER', studentId: '202608110003' })
    const alphaHeaders = await login(alphaAdmin.username)
    const ownerHeaders = await login(owner.username)

    expect((await createDraft(alphaHeaders, beta.id, 'cross-center-project')).statusCode).toBe(403)
    const draft = await createDraft(alphaHeaders, alpha.id, 'unique-project')
    expect(draft.statusCode).toBe(201)
    expect((await createDraft(ownerHeaders, beta.id, 'unique-project')).statusCode).toBe(409)
    const cover = await readyAttachment(alphaHeaders, alpha.id, draft.json().id, 'cover')
    const updated = await app.inject({ method: 'PATCH', url: `/api/v1/admin/projects/${draft.json().id}`, headers: alphaHeaders, payload: { expectedVersion: draft.json().version, coverAttachmentId: cover.id } })
    const published = await app.inject({ method: 'POST', url: `/api/v1/admin/projects/${draft.json().id}/publish`, headers: alphaHeaders, payload: { expectedVersion: updated.json().version } })
    expect(published.statusCode, published.body).toBe(201)
    const renamed = await app.inject({ method: 'PATCH', url: `/api/v1/admin/projects/${draft.json().id}`, headers: alphaHeaders, payload: { expectedVersion: published.json().version, slug: 'renamed-after-publish' } })
    expect(renamed.statusCode).toBe(409)
    expect(renamed.json().code).toBe('PROJECT_SLUG_IMMUTABLE')
  })

  it('translates a concurrent project slug race into the stable slug conflict', async () => {
    const center = await prisma.center.create({ data: { slug: 'project-race', name: 'Project race' } })
    const owner = await createLoginAccount(prisma, 'project-race-owner', { adminLevel: 'OWNER', studentId: '202608110091' })
    const headers = await login(owner.username)

    const responses = await Promise.all([
      createDraft(headers, center.id, 'concurrent-project'),
      createDraft(headers, center.id, 'concurrent-project'),
    ])
    expect(responses.map((response) => response.statusCode).sort()).toEqual([201, 409])
    expect(responses.find((response) => response.statusCode === 409)?.json().code).toBe('PROJECT_SLUG_CONFLICT')
  })

  it('requires exactly one ready image cover, accepts optional complete details and rejects stale updates', async () => {
    const center = await prisma.center.create({ data: { slug: 'project-media', name: 'Project media' } })
    const owner = await createLoginAccount(prisma, 'project-media-owner', { adminLevel: 'OWNER', studentId: '202608110004' })
    const headers = await login(owner.username)
    const draft = await createDraft(headers, center.id, 'project-media-rules')
    expect(draft.statusCode).toBe(201)
    const withoutCover = await app.inject({ method: 'POST', url: `/api/v1/admin/projects/${draft.json().id}/publish`, headers, payload: { expectedVersion: draft.json().version } })
    expect(withoutCover.statusCode).toBe(422)
    expect(withoutCover.json().code).toBe('PROJECT_COVER_REQUIRED')

    const cover = await readyAttachment(headers, center.id, draft.json().id, 'cover')
    const detail = await readyAttachment(headers, center.id, draft.json().id, 'detail')
    const updated = await app.inject({
      method: 'PATCH', url: `/api/v1/admin/projects/${draft.json().id}`, headers,
      payload: { expectedVersion: draft.json().version, coverAttachmentId: cover.id, detailAttachmentIds: [detail.id] },
    })
    expect(updated.statusCode).toBe(200)
    const stale = await app.inject({ method: 'PATCH', url: `/api/v1/admin/projects/${draft.json().id}`, headers, payload: { expectedVersion: draft.json().version, title: 'Stale title' } })
    expect(stale.statusCode).toBe(409)
    expect(stale.json().code).toBe('PROJECT_VERSION_CONFLICT')
    expect((await app.inject({ method: 'POST', url: `/api/v1/admin/projects/${draft.json().id}/publish`, headers, payload: { expectedVersion: updated.json().version } })).statusCode).toBe(201)
  })

  it('accepts direct project member names and returns complete existing media in admin responses', async () => {
    const center = await prisma.center.create({ data: { slug: 'project-named-members', name: 'Project named members' } })
    const owner = await createLoginAccount(prisma, 'project-named-members-owner', { adminLevel: 'OWNER', studentId: '202608110006' })
    const headers = await login(owner.username)
    const draft = await app.inject({ method: 'POST', url: '/api/v1/admin/projects', headers, payload: {
      expectedVersion: 0, centerId: center.id, slug: 'named-members-project', title: 'Project title', category: 'AI_APPLICATION', year: '2026',
      description: 'Public project description', achievement: 'Achievement', projectStage: 'Pilot', challenge: 'Challenge', solution: 'Solution',
      memberNames: ['Alice', 'Bob'],
    } })
    expect(draft.statusCode, draft.body).toBe(201)
    expect(draft.json()).toMatchObject({ memberNames: ['Alice', 'Bob'], members: [{ name: 'Alice' }, { name: 'Bob' }] })
  })

  it('serves a privacy-safe immutable public snapshot and removes it when offline', async () => {
    const center = await prisma.center.create({ data: { slug: 'project-public', name: 'Project public' } })
    const owner = await createLoginAccount(prisma, 'project-public-owner', { adminLevel: 'OWNER', studentId: '202608110005' })
    const headers = await login(owner.username)
    const draft = await createDraft(headers, center.id, 'privacy-safe-project')
    const cover = await readyAttachment(headers, center.id, draft.json().id, 'cover')
    const updated = await app.inject({ method: 'PATCH', url: `/api/v1/admin/projects/${draft.json().id}`, headers, payload: { expectedVersion: draft.json().version, coverAttachmentId: cover.id } })
    const published = await app.inject({ method: 'POST', url: `/api/v1/admin/projects/${draft.json().id}/publish`, headers, payload: { expectedVersion: updated.json().version } })
    expect(published.statusCode).toBe(201)

    const first = await app.inject({ method: 'GET', url: '/api/v1/public/projects/privacy-safe-project' })
    expect(first.statusCode).toBe(200)
    expect(first.json()).toMatchObject({ slug: 'privacy-safe-project', title: 'Project title', available: true, cover: { url: expect.stringMatching(/^\/api\/v1\/public\/media\//) } })
    const publicText = JSON.stringify(first.json())
    expect(publicText).not.toMatch(/\b(id|centerId|account|audit|objectKey|attachmentId|draft|team|collaboratingCenterIds)\b/i)

    const edited = await app.inject({ method: 'PATCH', url: `/api/v1/admin/projects/${draft.json().id}`, headers, payload: { expectedVersion: published.json().version, title: 'Private draft title' } })
    expect(edited.statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/projects/privacy-safe-project' })).json()).toEqual(first.json())
    const offline = await app.inject({ method: 'POST', url: `/api/v1/admin/projects/${draft.json().id}/offline`, headers, payload: { expectedVersion: edited.json().version, reason: 'No longer available' } })
    expect(offline.statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/projects/privacy-safe-project' })).statusCode).toBe(404)
  })
})

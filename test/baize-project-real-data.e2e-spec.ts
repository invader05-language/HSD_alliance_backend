import 'reflect-metadata'
import { createHash } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'
import { resetDatabase } from './helpers/database'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for Baize project real-data tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target the hsd_test database')
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin
process.env.NODE_ENV = 'test'
process.env.OBJECT_STORAGE_DRIVER = 'memory'
process.env.MEDIA_SCANNER_DRIVER = 'memory'

const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const checksum = createHash('sha256').update(png).digest('hex')
const categories = ['CAMPUS_SERVICE', 'AI_APPLICATION', 'SMART_HARDWARE', 'INDUSTRY_DIGITALIZATION'] as const

describe('Baize real-data project contract', () => {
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
    return { cookie: authCookies(response.headers['set-cookie']), origin: testOrigin, 'x-csrf-token': response.json().csrfToken as string, 'x-request-id': `baize-${username}` }
  }

  async function formalMember(centerId: string, studentId: string, name: string) {
    const person = await prisma.person.create({ data: { studentId, name, grade: '2026', className: 'Software 1', contact: '13800000000', status: 'FORMAL_MEMBER' } })
    await prisma.centerMembership.create({ data: { centerId, personId: person.id, source: 'DIRECT_ENTRY' } })
    return person
  }

  function payload(centerId: string, slug: string, category: string, memberPersonIds: string[], displayOrder?: number) {
    return { expectedVersion: 0, centerId, slug, title: slug, category, year: '2026', description: 'Real project description', achievement: 'Real project outcome', projectStage: 'In continuous development', challenge: 'Real challenge', solution: 'Real solution', memberPersonIds, ...(displayOrder === undefined ? {} : { displayOrder }) }
  }

  async function cover(headers: Awaited<ReturnType<typeof login>>, centerId: string, projectId: string) {
    const intent = await app.inject({ method: 'POST', url: '/api/v1/admin/uploads/intents', headers, payload: { expectedVersion: 0, centerId, fileName: 'cover.png', mimeType: 'image/png', byteSize: png.length, checksumSha256: checksum, kind: 'image' } })
    expect(intent.statusCode).toBe(201)
    const complete = await app.inject({ method: 'POST', url: `/api/v1/admin/uploads/${intent.json().id}/complete`, headers, payload: { expectedVersion: intent.json().version, parts: [{ partNumber: 1, etag: 'baize-cover' }], testContentBase64: png.toString('base64') } })
    expect(complete.statusCode).toBe(200)
    const attachment = await app.inject({ method: 'POST', url: '/api/v1/admin/media/attachments', headers, payload: { uploadId: complete.json().id, expectedUploadVersion: complete.json().version, ownerType: 'project', ownerId: projectId, centerId, role: 'cover', kind: 'image', title: 'Cover', caption: '', alt: 'Project cover', aspect: 'wide', sortOrder: 0 } })
    expect(attachment.statusCode).toBe(201)
    return attachment.json()
  }

  it.each(categories)('creates %s projects from formal member IDs without technologies or manual counts', async (category) => {
    const center = await prisma.center.create({ data: { slug: `baize-${category.toLowerCase()}`, name: `Baize ${category}` } })
    const owner = await createLoginAccount(prisma, `baize-${category}-owner`, { adminLevel: 'OWNER', studentId: `20260815${categories.indexOf(category)}001` })
    const member = await formalMember(center.id, `20260815${categories.indexOf(category)}101`, 'Formal member')

    const response = await app.inject({ method: 'POST', url: '/api/v1/admin/projects', headers: await login(owner.username), payload: payload(center.id, `project-${category.toLowerCase().replaceAll('_', '-')}`, category, [member.id]) })

    expect(response.statusCode, response.body).toBe(201)
    expect(response.json()).toMatchObject({ category })
    expect(JSON.stringify(response.json())).not.toMatch(/technologies|memberCount/)
  })

  it('rejects project members who are not active formal members of the owning center', async () => {
    const center = await prisma.center.create({ data: { slug: 'baize-member-validation', name: 'Baize member validation' } })
    const owner = await createLoginAccount(prisma, 'baize-member-validation-owner', { adminLevel: 'OWNER', studentId: '202608159001' })
    const preparatory = await prisma.person.create({ data: { studentId: '202608159101', name: 'Preparatory member', grade: '2026', className: 'Software 1', status: 'PREPARATORY' } })

    const response = await app.inject({ method: 'POST', url: '/api/v1/admin/projects', headers: await login(owner.username), payload: payload(center.id, 'invalid-member-project', 'AI_APPLICATION', [preparatory.id]) })

    expect(response.statusCode).toBe(422)
    expect(response.json().code).toBe('PROJECT_MEMBER_FORMAL_REQUIRED')
  })

  it('publishes name-only derived-member snapshots and lists them by display order', async () => {
    const center = await prisma.center.create({ data: { slug: 'baize-public-contract', name: 'Baize public contract' } })
    const owner = await createLoginAccount(prisma, 'baize-public-contract-owner', { adminLevel: 'OWNER', studentId: '202608158001' })
    const headers = await login(owner.username)
    const members = await Promise.all([formalMember(center.id, '202608158101', 'First formal member'), formalMember(center.id, '202608158102', 'Second formal member')])
    const study = await app.inject({ method: 'POST', url: '/api/v1/admin/projects', headers, payload: payload(center.id, 'deepseek-study', 'AI_APPLICATION', members.map((member) => member.id), 2) })
    const patrol = await app.inject({ method: 'POST', url: '/api/v1/admin/projects', headers, payload: payload(center.id, 'zhi-xun-xian-feng', 'SMART_HARDWARE', [members[0].id], 1) })
    expect(study.statusCode, study.body).toBe(201)
    expect(patrol.statusCode, patrol.body).toBe(201)

    for (const draft of [study, patrol]) {
      const attachment = await cover(headers, center.id, draft.json().id)
      const updated = await app.inject({ method: 'PATCH', url: `/api/v1/admin/projects/${draft.json().id}`, headers, payload: { expectedVersion: draft.json().version, coverAttachmentId: attachment.id } })
      const published = await app.inject({ method: 'POST', url: `/api/v1/admin/projects/${draft.json().id}/publish`, headers, payload: { expectedVersion: updated.json().version } })
      expect(published.statusCode, published.body).toBe(201)
    }

    const detail = await app.inject({ method: 'GET', url: '/api/v1/public/projects/deepseek-study' })
    expect(detail.statusCode).toBe(200)
    expect(detail.json()).toMatchObject({ members: [{ name: 'First formal member' }, { name: 'Second formal member' }], memberCount: 2 })
    expect(JSON.stringify(detail.json())).not.toMatch(/20260815810[12]|Software 1|13800000000|[0-9a-f]{8}-[0-9a-f-]{27}/i)

    const list = await app.inject({ method: 'GET', url: '/api/v1/public/projects' })
    expect(list.json().items.map((item: { slug: string }) => item.slug)).toEqual(['zhi-xun-xian-feng', 'deepseek-study'])
  })
})

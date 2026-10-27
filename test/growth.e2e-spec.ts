import 'reflect-metadata'
import { Prisma, PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'
import { resetDatabase } from './helpers/database'
import { assertOpaqueRequestId } from './helpers/request-id'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for growth HTTP tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target the hsd_test database')
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin
process.env.NODE_ENV = 'test'

describe('growth records HTTP API', () => {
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

  async function login(username: string, requestId: string) {
    const response = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: username, password: 'safe-password' } })
    expect(response.statusCode).toBe(201)
    return {
      cookie: authCookies(response.headers['set-cookie']),
      origin: testOrigin,
      'x-csrf-token': response.json().csrfToken as string,
      'x-request-id': requestId,
    }
  }

  async function publicMember(username: string, studentId: string) {
    const center = await prisma.center.create({ data: { slug: `growth-${username}`, name: `Growth ${username}` } })
    const account = await createLoginAccount(prisma, username, { studentId })
    const person = await prisma.person.update({ where: { id: account.personId }, data: { status: 'FORMAL_MEMBER', publicProfileEnabled: true } })
    const membership = await prisma.centerMembership.create({ data: { personId: person.id, centerId: center.id, source: 'DIRECT_ENTRY' } })
    const projection = await prisma.publicMemberProjection.create({ data: { personId: person.id, centerId: center.id, membershipId: membership.id, publishedAt: new Date() } })
    return { account, projection }
  }

  it('requires a member session to list private growth records', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/members/me/growth-records',
    })

    expect(response.statusCode).toBe(401)
  })

  it('enforces the bounded title, category, and reflection lengths on create and update', async () => {
    const member = await publicMember('growth-length-limits', '202608150007')
    const headers = await login(member.account.username, 'growth-length-limits-request')
    const base = { expectedVersion: 0, title: 'Valid title', category: 'project', reflection: 'Valid reflection', occurredOn: '2026-08-10' }
    for (const override of [
      { title: 'x'.repeat(61) },
      { category: 'x'.repeat(31) },
      { reflection: 'x'.repeat(1001) },
    ]) {
      const response = await app.inject({ method: 'POST', url: '/api/v1/members/me/growth-records', headers, payload: { ...base, ...override } })
      expect(response.statusCode, response.body).toBe(400)
      expect(response.json().code).toBe('VALIDATION_FAILED')
    }
    const created = await app.inject({ method: 'POST', url: '/api/v1/members/me/growth-records', headers, payload: base })
    expect(created.statusCode, created.body).toBe(201)
    const id = created.json().id as string
    for (const override of [
      { title: 'x'.repeat(61) },
      { category: 'x'.repeat(31) },
      { reflection: 'x'.repeat(1001) },
    ]) {
      const response = await app.inject({ method: 'PATCH', url: `/api/v1/members/me/growth-records/${id}`, headers, payload: { ...base, expectedVersion: 1, ...override } })
      expect(response.statusCode, response.body).toBe(400)
      expect(response.json().code).toBe('VALIDATION_FAILED')
    }
    expect(await prisma.growthRecord.findUniqueOrThrow({ where: { id } })).toMatchObject({ version: 1, title: 'Valid title', category: 'project' })
  })

  it('keeps CRUD records self-only even from other members and owners, with CSRF, versions, correlation, audit, and no public projection', async () => {
    const member = await publicMember('growth-member', '202608150001')
    const outsider = await createLoginAccount(prisma, 'growth-outsider', { studentId: '202608150002' })
    const owner = await createLoginAccount(prisma, 'growth-owner', { adminLevel: 'OWNER', studentId: '202608150003' })
    const admin = await createLoginAccount(prisma, 'growth-admin', { adminLevel: 'ADMIN', studentId: '202608150004' })
    const memberHeaders = await login(member.account.username, 'growth-owner-request')
    const outsiderHeaders = await login(outsider.username, 'growth-outsider-request')
    const ownerHeaders = await login(owner.username, 'growth-admin-request')
    const adminHeaders = await login(admin.username, 'growth-center-admin-request')

    const noCsrf = await app.inject({
      method: 'POST', url: '/api/v1/members/me/growth-records', headers: { cookie: memberHeaders.cookie },
      payload: { expectedVersion: 0, title: 'Private milestone', category: 'project', reflection: 'private-growth-secret', occurredOn: '2026-08-10' },
    })
    expect(noCsrf.statusCode).toBe(403)

    const created = await app.inject({
      method: 'POST', url: '/api/v1/members/me/growth-records', headers: memberHeaders,
      payload: { expectedVersion: 0, title: 'Private milestone', category: 'project', reflection: 'private-growth-secret', occurredOn: '2026-08-10' },
    })
    expect(created.statusCode, created.body).toBe(201)
    expect(created.json()).toMatchObject({ title: 'Private milestone', category: 'project', reflection: 'private-growth-secret', occurredOn: '2026-08-10', version: 1 })
    const id = created.json().id as string
    expect((await app.inject({ method: 'GET', url: `/api/v1/members/me/growth-records/${id}` })).statusCode).toBe(401)

    const mine = await app.inject({ method: 'GET', url: '/api/v1/members/me/growth-records', headers: memberHeaders })
    expect(mine.statusCode, mine.body).toBe(200)
    expect(mine.json().items).toEqual([expect.objectContaining({ id, version: 1 })])
    expect((await app.inject({ method: 'GET', url: `/api/v1/members/me/growth-records/${id}`, headers: memberHeaders })).json()).toMatchObject({ id })

    expect((await app.inject({ method: 'GET', url: '/api/v1/members/me/growth-records', headers: outsiderHeaders })).json()).toEqual({ items: [] })
    expect((await app.inject({ method: 'GET', url: `/api/v1/members/me/growth-records/${id}`, headers: outsiderHeaders })).statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url: '/api/v1/members/me/growth-records', headers: ownerHeaders })).json()).toEqual({ items: [] })
    expect((await app.inject({ method: 'GET', url: `/api/v1/members/me/growth-records/${id}`, headers: ownerHeaders })).statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url: '/api/v1/members/me/growth-records', headers: adminHeaders })).json()).toEqual({ items: [] })
    expect((await app.inject({ method: 'GET', url: `/api/v1/members/me/growth-records/${id}`, headers: adminHeaders })).statusCode).toBe(404)
    expect((await app.inject({
      method: 'PATCH', url: `/api/v1/members/me/growth-records/${id}`, headers: outsiderHeaders,
      payload: { expectedVersion: 1, title: 'Stolen', category: 'admin', reflection: 'must fail', occurredOn: '2026-08-11' },
    })).statusCode).toBe(404)
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/members/me/growth-records/${id}`, headers: ownerHeaders, payload: { expectedVersion: 1 } })).statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url: `/api/v1/admin/growth-records/${id}`, headers: ownerHeaders })).statusCode).toBe(404)

    const publicResponse = await app.inject({ method: 'GET', url: `/api/v1/public/members/${member.projection.publicId}` })
    expect(publicResponse.statusCode, publicResponse.body).toBe(200)
    expect(publicResponse.body).not.toContain('private-growth-secret')
    expect(publicResponse.json()).not.toHaveProperty('growthRecords')
    const publicList = await app.inject({ method: 'GET', url: '/api/v1/public/members' })
    expect(publicList.body).not.toContain('private-growth-secret')
    expect(publicList.body).not.toContain('growthRecords')

    const staleUpdate = await app.inject({
      method: 'PATCH', url: `/api/v1/members/me/growth-records/${id}`, headers: memberHeaders,
      payload: { expectedVersion: 99, title: 'Updated milestone', category: 'learning', reflection: 'still-private', occurredOn: '2026-08-11' },
    })
    expect(staleUpdate.statusCode).toBe(409)

    const updated = await app.inject({
      method: 'PATCH', url: `/api/v1/members/me/growth-records/${id}`, headers: memberHeaders,
      payload: { expectedVersion: 1, title: 'Updated milestone', category: 'learning', reflection: 'still-private', occurredOn: '2026-08-11' },
    })
    expect(updated.statusCode, updated.body).toBe(200)
    expect(updated.json()).toMatchObject({ id, title: 'Updated milestone', category: 'learning', reflection: 'still-private', occurredOn: '2026-08-11', version: 2 })

    const staleDelete = await app.inject({ method: 'DELETE', url: `/api/v1/members/me/growth-records/${id}`, headers: memberHeaders, payload: { expectedVersion: 1 } })
    expect(staleDelete.statusCode).toBe(409)
    const deleted = await app.inject({ method: 'DELETE', url: `/api/v1/members/me/growth-records/${id}`, headers: memberHeaders, payload: { expectedVersion: 2 } })
    expect(deleted.statusCode, deleted.body).toBe(200)
    expect(deleted.json()).toEqual({ id, deleted: true, version: 3 })
    expect((await app.inject({ method: 'GET', url: `/api/v1/members/me/growth-records/${id}`, headers: memberHeaders })).statusCode).toBe(404)

    const audit = await prisma.auditEvent.findMany({ where: { targetType: 'GrowthRecord' }, orderBy: { createdAt: 'asc' } })
    expect(audit.map((event) => [event.action, event.requestId])).toEqual([
      ['growth-record.created', assertOpaqueRequestId(created)],
      ['growth-record.updated', assertOpaqueRequestId(updated)],
      ['growth-record.deleted', assertOpaqueRequestId(deleted)],
    ])
    const serializedAudit = JSON.stringify(audit.map((event) => ({ before: event.before, after: event.after })))
    expect(serializedAudit).not.toContain('private-growth-secret')
    expect(serializedAudit).not.toContain('still-private')
  })

  it('treats a locked foreign ID like a missing ID without waiting on the foreign row lock', async () => {
    const member = await createLoginAccount(prisma, 'growth-lock-owner', { studentId: '202608150005' })
    const outsider = await createLoginAccount(prisma, 'growth-lock-outsider', { studentId: '202608150006' })
    const outsiderHeaders = await login(outsider.username, 'growth-lock-outsider-request')
    const record = await prisma.growthRecord.create({ data: {
      personId: member.personId, title: 'Locked private record', category: 'private', reflection: 'locked-private-reflection', occurredOn: new Date('2026-08-10T00:00:00.000Z'),
    } })
    const missingId = '99999999-9999-4999-8999-999999999999'
    let releaseLock!: () => void
    let markLockReady!: () => void
    const lockReady = new Promise<void>((resolve) => { markLockReady = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const holdingTransaction = prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "growth_records" WHERE "id" = ${record.id}::uuid FOR UPDATE`)
      markLockReady()
      await release
    })
    await lockReady

    try {
      const payload = { expectedVersion: 1, title: 'Forbidden update', category: 'private', reflection: 'must-not-mutate', occurredOn: '2026-08-11' }
      const foreignResponse = app.inject({ method: 'PATCH', url: `/api/v1/members/me/growth-records/${record.id}`, headers: outsiderHeaders, payload })
      const foreignStatus = await Promise.race([
        foreignResponse.then((response) => response.statusCode),
        new Promise<'blocked'>((resolve) => setTimeout(() => resolve('blocked'), 300)),
      ])
      const missingResponse = await app.inject({ method: 'PATCH', url: `/api/v1/members/me/growth-records/${missingId}`, headers: outsiderHeaders, payload })

      expect([foreignStatus, missingResponse.statusCode]).toEqual([404, 404])
      expect(await prisma.growthRecord.findUnique({ where: { id: record.id } })).toMatchObject({ version: 1, reflection: 'locked-private-reflection' })
      expect(await prisma.auditEvent.count({ where: { targetType: 'GrowthRecord' } })).toBe(0)
    } finally {
      releaseLock()
      await holdingTransaction
    }
  })
})

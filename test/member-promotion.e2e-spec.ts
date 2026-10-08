import 'reflect-metadata'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'
import { resetDatabase } from './helpers/database'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'
import { assertOpaqueRequestId } from './helpers/request-id'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for member promotion HTTP tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target the hsd_test database')
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin

describe('preparatory-to-formal member promotion HTTP API', () => {
  const prisma = new PrismaClient()
  let app: NestFastifyApplication

  beforeAll(async () => {
    await prisma.$connect()
    app = await createApp()
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
  })

  beforeEach(async () => resetDatabase(prisma))

  afterAll(async () => {
    await app?.close()
    await prisma.$disconnect()
  })

  async function login(username: string) {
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
      'x-request-id': `promote-${username}`,
    }
  }

  it('promotes an imported preparatory identity atomically without replacing its account', async () => {
    const center = await prisma.center.create({ data: { slug: 'new-media', name: 'New Media' } })
    const owner = await createLoginAccount(prisma, 'promotion-owner', { adminLevel: 'OWNER', studentId: '2026005001' })
    const target = await createLoginAccount(prisma, '2026005002', { studentId: '2026005002', mustChangePassword: true })
    const accountBefore = await prisma.account.findUniqueOrThrow({ where: { id: target.id } })
    const headers = await login(owner.username)
    const url = `/api/v1/admin/members/${target.personId}/promote`
    const payload = { confirmed: true, expectedVersion: 1, centerId: center.id, duty: 'REGULAR' }

    const missingCsrf = await app.inject({
      method: 'POST',
      url,
      headers: { cookie: headers.cookie, origin: testOrigin, 'x-request-id': 'promotion-missing-csrf' },
      payload,
    })
    const response = await app.inject({ method: 'POST', url, headers, payload })

    expect(missingCsrf.statusCode).toBe(403)
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      id: target.personId,
      status: 'FORMAL_MEMBER',
      version: 2,
      membership: { duty: 'REGULAR', version: 1, center: { id: center.id, slug: 'new-media', name: 'New Media' } },
    })
    expect(await prisma.person.findUniqueOrThrow({ where: { id: target.personId } }))
      .toMatchObject({ status: 'FORMAL_MEMBER', version: 2 })
    expect(await prisma.centerMembership.findUniqueOrThrow({ where: { personId: target.personId } }))
      .toMatchObject({ centerId: center.id, duty: 'REGULAR', version: 1, endedAt: null })
    expect(await prisma.publicMemberProjection.findUnique({ where: { personId: target.personId } })).not.toBeNull()
    expect(await prisma.account.findUniqueOrThrow({ where: { id: target.id } })).toEqual(accountBefore)
    expect(await prisma.auditEvent.findFirstOrThrow({ where: { action: 'member.promoted-to-formal', targetId: target.personId } }))
      .toMatchObject({ actorAccountId: owner.id, requestId: assertOpaqueRequestId(response) })
  })

  it('rejects center ADMIN promotion attempts without partial writes', async () => {
    const media = await prisma.center.create({ data: { slug: 'new-media', name: 'New Media' } })
    const planning = await prisma.center.create({ data: { slug: 'tuowei-planning', name: 'Planning' } })
    const admin = await createLoginAccount(prisma, 'promotion-admin', {
      adminLevel: 'ADMIN', adminCenterId: media.id, studentId: '2026005101',
    })
    const ownTarget = await createLoginAccount(prisma, '2026005102', { studentId: '2026005102' })
    const crossTarget = await createLoginAccount(prisma, '2026005103', { studentId: '2026005103' })
    const staleTarget = await createLoginAccount(prisma, '2026005104', { studentId: '2026005104' })
    const headers = await login(admin.username)
    const promote = (personId: string, payload: Record<string, unknown>) => app.inject({
      method: 'POST', url: `/api/v1/admin/members/${personId}/promote`, headers, payload,
    })

    const own = await promote(ownTarget.personId, { confirmed: true, expectedVersion: 1, centerId: media.id, duty: 'REGULAR' })
    const cross = await promote(crossTarget.personId, { confirmed: true, expectedVersion: 1, centerId: planning.id, duty: 'REGULAR' })
    const stale = await promote(staleTarget.personId, { confirmed: true, expectedVersion: 1, centerId: media.id, duty: 'REGULAR' })

    expect(own.statusCode).toBe(403)
    expect(own.json()).toMatchObject({ code: 'OWNER_PERMISSION_REQUIRED' })
    expect(cross.statusCode).toBe(403)
    expect(cross.json()).toMatchObject({ code: 'OWNER_PERMISSION_REQUIRED' })
    expect(stale.statusCode).toBe(403)
    expect(stale.json()).toMatchObject({ code: 'OWNER_PERMISSION_REQUIRED' })
    expect(await prisma.centerMembership.findUnique({ where: { personId: ownTarget.personId } })).toBeNull()
    expect(await prisma.centerMembership.findUnique({ where: { personId: crossTarget.personId } })).toBeNull()
    expect(await prisma.centerMembership.findUnique({ where: { personId: staleTarget.personId } })).toBeNull()
    expect(await prisma.auditEvent.count({ where: { targetId: { in: [crossTarget.personId, staleTarget.personId] }, action: 'member.promoted-to-formal' } })).toBe(0)
  })

  it('lists authoritative active center IDs only within the live administrator scope', async () => {
    const media = await prisma.center.create({ data: { slug: 'new-media', name: 'New Media' } })
    const planning = await prisma.center.create({ data: { slug: 'tuowei-planning', name: 'Planning' } })
    await prisma.center.create({ data: { slug: 'inactive-center', name: 'Inactive', active: false } })
    const owner = await createLoginAccount(prisma, 'center-list-owner', { adminLevel: 'OWNER', studentId: '2026005201' })
    const admin = await createLoginAccount(prisma, 'center-list-admin', {
      adminLevel: 'ADMIN', adminCenterId: media.id, studentId: '2026005202',
    })

    const ownerResponse = await app.inject({
      method: 'GET', url: '/api/v1/admin/organization/centers', headers: await login(owner.username),
    })
    const adminResponse = await app.inject({
      method: 'GET', url: '/api/v1/admin/organization/centers', headers: await login(admin.username),
    })

    expect(ownerResponse.statusCode).toBe(200)
    expect(ownerResponse.json().items).toEqual([
      { id: media.id, slug: 'new-media', name: 'New Media', active: true, positions: [] },
      { id: planning.id, slug: 'tuowei-planning', name: 'Planning', active: true, positions: [] },
    ])
    expect(adminResponse.statusCode).toBe(200)
    expect(adminResponse.json().items).toEqual([
      { id: media.id, slug: 'new-media', name: 'New Media', active: true, positions: [] },
    ])
  })
})

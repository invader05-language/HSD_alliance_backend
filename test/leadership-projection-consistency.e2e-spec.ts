import 'reflect-metadata'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'
import { resetDatabase } from './helpers/database'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for leadership projection HTTP tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target the hsd_test database')
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin

describe('organization position authority projection consistency', () => {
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
    const response = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: username, password: 'safe-password' } })
    expect(response.statusCode).toBe(201)
    return { cookie: authCookies(response.headers['set-cookie']), origin: testOrigin, 'x-csrf-token': response.json().csrfToken as string }
  }

  it('keeps deprecated admin qualification commands from mutating live position projections', async () => {
    const center = await prisma.center.create({ data: { slug: 'projection-center', name: 'Projection Center' } })
    const owner = await createLoginAccount(prisma, 'projection-owner', { adminLevel: 'OWNER', studentId: '2026200501' })
    const candidate = await createLoginAccount(prisma, 'projection-candidate', { studentId: '2026200502' })
    const ownerHeaders = await login(owner.username)
    const headers = { ...ownerHeaders, 'x-request-id': 'projection-legacy-boundary' }

    const grant = await app.inject({ method: 'POST', url: `/api/v1/admin/accounts/${candidate.id}/grant`, headers, payload: { confirmed: true, expectedVersion: 1, adminCenterId: center.id } })
    const revoke = await app.inject({ method: 'POST', url: `/api/v1/admin/accounts/${candidate.id}/revoke`, headers, payload: { confirmed: true, expectedVersion: 1 } })

    expect(grant.statusCode).toBe(410)
    expect(revoke.statusCode).toBe(410)
    expect(grant.json()).toMatchObject({ code: 'LEGACY_ADMIN_QUALIFICATION_DEPRECATED' })
    expect(await prisma.account.findUniqueOrThrow({ where: { id: candidate.id } })).toMatchObject({ adminLevel: 'MEMBER', adminCenterId: null, version: 1 })
    expect(await prisma.auditEvent.count({ where: { requestId: 'projection-legacy-boundary' } })).toBe(0)
  })

  it('fails closed for a center administrator attempting cross-center personnel changes', async () => {
    const media = await prisma.center.create({ data: { slug: 'new-media', name: 'New Media' } })
    const planning = await prisma.center.create({ data: { slug: 'planning', name: 'Planning' } })
    const admin = await createLoginAccount(prisma, 'projection-admin', { adminLevel: 'ADMIN', adminCenterId: media.id, studentId: '2026200521' })
    const target = await createLoginAccount(prisma, 'projection-target', { studentId: '2026200522' })
    await prisma.person.update({ where: { id: admin.personId }, data: { status: 'FORMAL_MEMBER' } })
    await prisma.person.update({ where: { id: target.personId }, data: { status: 'FORMAL_MEMBER' } })
    await prisma.centerMembership.create({ data: { personId: admin.personId, centerId: media.id, source: 'DIRECT_ENTRY' } })
    await prisma.centerMembership.create({ data: { personId: target.personId, centerId: planning.id, source: 'DIRECT_ENTRY' } })
    const adminHeaders = await login(admin.username)

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/organization/positions/centers/${planning.id}/ministers/${target.personId}`,
      headers: { ...adminHeaders, 'x-request-id': 'projection-cross-center' },
      payload: { expectedAccountVersion: 1, expectedMembershipVersion: 1 },
    })

    expect(response.statusCode).toBe(403)
    expect(response.json()).toMatchObject({ code: 'OWNER_PERMISSION_REQUIRED' })
    expect(await prisma.auditEvent.count({ where: { requestId: 'projection-cross-center' } })).toBe(0)
  })
})

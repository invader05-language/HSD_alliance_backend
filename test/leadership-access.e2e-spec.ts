import 'reflect-metadata'
import { OrganizationPositionType, PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'
import { resetDatabase } from './helpers/database'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for leadership access HTTP tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target the hsd_test database')
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin

describe('legacy leadership boundary and organization positions', () => {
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
    }
  }

  async function createFormalMember(username: string, studentId: string, centerId: string, adminLevel: 'MEMBER' | 'ADMIN' | 'OWNER' = 'MEMBER') {
    const account = await createLoginAccount(prisma, username, { studentId, adminLevel, adminCenterId: adminLevel === 'ADMIN' ? centerId : undefined })
    await prisma.person.update({ where: { id: account.personId }, data: { status: 'FORMAL_MEMBER' } })
    await prisma.centerMembership.create({ data: { personId: account.personId, centerId, duty: adminLevel === 'OWNER' ? 'CORE' : 'REGULAR', source: 'DIRECT_ENTRY' } })
    if (adminLevel === 'OWNER') {
      await prisma.organizationPosition.create({ data: { personId: account.personId, type: OrganizationPositionType.ALLIANCE_OWNER, appointedByAccountId: account.id } })
    }
    return account
  }

  it('rejects legacy leadership writes with 410 and leaves all organization facts unchanged', async () => {
    const center = await prisma.center.create({ data: { slug: 'new-media', name: 'New Media' } })
    const owner = await createFormalMember('legacy-owner', '2026200201', center.id, 'OWNER')
    const candidate = await createFormalMember('legacy-candidate', '2026200202', center.id)
    const ownerHeaders = await login(owner.username)

    const headers = { ...ownerHeaders, 'x-request-id': 'legacy-leadership-boundary' }
    const assign = await app.inject({ method: 'POST', url: `/api/v1/admin/centers/${center.id}/leadership/${candidate.personId}/assign`, headers, payload: { confirmed: true, expectedAccountVersion: 1 } })
    const revoke = await app.inject({ method: 'POST', url: `/api/v1/admin/centers/${center.id}/leadership/${candidate.personId}/revoke`, headers, payload: { confirmed: true, expectedAccountVersion: 1 } })

    expect(assign.statusCode).toBe(410)
    expect(revoke.statusCode).toBe(410)
    expect(assign.json()).toMatchObject({ code: 'LEGACY_LEADERSHIP_DEPRECATED' })
    expect(revoke.json()).toMatchObject({ code: 'LEGACY_LEADERSHIP_DEPRECATED' })
    expect(await prisma.centerLeadership.count()).toBe(0)
    expect(await prisma.organizationPosition.count()).toBe(1)
    expect(await prisma.account.findUniqueOrThrow({ where: { id: candidate.id } })).toMatchObject({ adminLevel: 'MEMBER', adminCenterId: null, version: 1 })
  })

  it('does not allow a center ADMIN to use either legacy or organization personnel commands', async () => {
    const center = await prisma.center.create({ data: { slug: 'new-media', name: 'New Media' } })
    const admin = await createFormalMember('center-admin', '2026200211', center.id, 'ADMIN')
    const candidate = await createFormalMember('center-candidate', '2026200212', center.id)
    const adminHeaders = await login(admin.username)
    const headers = { ...adminHeaders, 'x-request-id': 'center-admin-personnel-boundary' }

    const legacy = await app.inject({ method: 'POST', url: `/api/v1/admin/centers/${center.id}/leadership/${candidate.personId}/assign`, headers, payload: { confirmed: true, expectedAccountVersion: 1 } })
    const modern = await app.inject({ method: 'POST', url: `/api/v1/admin/organization/positions/centers/${center.id}/ministers/${candidate.personId}`, headers, payload: { expectedAccountVersion: 1, expectedMembershipVersion: 1 } })

    expect(legacy.statusCode).toBe(403)
    expect(modern.statusCode).toBe(403)
    expect(modern.json()).toMatchObject({ code: 'OWNER_PERMISSION_REQUIRED' })
    expect(await prisma.centerLeadership.count()).toBe(0)
    expect(await prisma.organizationPosition.count()).toBe(0)
  })
})

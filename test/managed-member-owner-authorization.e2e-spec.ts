import 'reflect-metadata'
import { OrganizationPositionType, PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'
import { resetDatabase } from './helpers/database'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl || new URL(testDatabaseUrl).pathname !== '/hsd_test') {
  throw new Error('TEST_DATABASE_URL must target hsd_test')
}
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin

describe('managed-member personnel authorization HTTP API', () => {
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
      'x-request-id': `managed-member-authority-${username}`,
    }
  }

  it('reserves managed-member create, promotion, and profile mutations for OWNER while center ADMIN keeps scoped reads', async () => {
    const center = await prisma.center.create({ data: { slug: 'managed-member-authority', name: 'Managed Member Authority' } })
    const admin = await createLoginAccount(prisma, 'managed-member-center-admin', {
      adminLevel: 'ADMIN', adminCenterId: center.id, studentId: '2026081471',
    })
    const owner = await createLoginAccount(prisma, 'managed-member-owner', {
      adminLevel: 'OWNER', studentId: '2026081472',
    })
    const formalTarget = await createLoginAccount(prisma, 'managed-member-formal-target', { studentId: '2026081473' })
    const preparatoryTarget = await createLoginAccount(prisma, 'managed-member-preparatory-target', { studentId: '2026081474' })
    await prisma.person.update({ where: { id: formalTarget.personId }, data: { status: 'FORMAL_MEMBER' } })
    await prisma.centerMembership.create({ data: { personId: formalTarget.personId, centerId: center.id, source: 'DIRECT_ENTRY' } })

    const adminHeaders = await login(admin.username)
    const ownerHeaders = await login(owner.username)
    const provisionPayload = {
      name: 'Owner Provisioned Member', studentId: '2026081475', grade: '2026', className: 'Class A',
      identity: 'formal-member', centerId: center.id, duty: 'REGULAR',
    }
    const profilePayload = { expectedVersion: 1, name: 'Owner Edited Member' }
    const promotionPayload = { confirmed: true, expectedVersion: 1, centerId: center.id, duty: 'REGULAR' }

    const [adminMembers, adminCenters, deniedCreate, deniedProfile, deniedPromotion] = await Promise.all([
      app.inject({ method: 'GET', url: '/api/v1/admin/members', headers: { cookie: adminHeaders.cookie } }),
      app.inject({ method: 'GET', url: '/api/v1/admin/organization/centers', headers: { cookie: adminHeaders.cookie } }),
      app.inject({ method: 'POST', url: '/api/v1/admin/members', headers: adminHeaders, payload: provisionPayload }),
      app.inject({ method: 'PATCH', url: `/api/v1/admin/members/${formalTarget.personId}/profile`, headers: adminHeaders, payload: profilePayload }),
      app.inject({ method: 'POST', url: `/api/v1/admin/members/${preparatoryTarget.personId}/promote`, headers: adminHeaders, payload: promotionPayload }),
    ])

    expect(adminMembers.statusCode).toBe(200)
    expect(adminCenters.statusCode).toBe(200)
    expect([deniedCreate.statusCode, deniedProfile.statusCode, deniedPromotion.statusCode]).toEqual([403, 403, 403])
    expect(deniedCreate.json()).toMatchObject({ code: 'OWNER_PERMISSION_REQUIRED' })
    expect(deniedProfile.json()).toMatchObject({ code: 'OWNER_PERMISSION_REQUIRED' })
    expect(deniedPromotion.json()).toMatchObject({ code: 'OWNER_PERMISSION_REQUIRED' })
    expect(await prisma.person.findUnique({ where: { studentId: provisionPayload.studentId } })).toBeNull()
    expect(await prisma.person.findUniqueOrThrow({ where: { id: formalTarget.personId } })).toMatchObject({ name: '测试成员', version: 1 })
    expect(await prisma.person.findUniqueOrThrow({ where: { id: preparatoryTarget.personId } })).toMatchObject({ status: 'PREPARATORY', version: 1 })

    const [created, updated, promoted] = await Promise.all([
      app.inject({ method: 'POST', url: '/api/v1/admin/members', headers: ownerHeaders, payload: provisionPayload }),
      app.inject({ method: 'PATCH', url: `/api/v1/admin/members/${formalTarget.personId}/profile`, headers: ownerHeaders, payload: profilePayload }),
      app.inject({ method: 'POST', url: `/api/v1/admin/members/${preparatoryTarget.personId}/promote`, headers: ownerHeaders, payload: promotionPayload }),
    ])

    expect(created.statusCode).toBe(201)
    expect(updated.statusCode).toBe(200)
    expect(promoted.statusCode).toBe(200)
    expect(await prisma.person.findUniqueOrThrow({ where: { studentId: provisionPayload.studentId } })).toMatchObject({ status: 'FORMAL_MEMBER' })
    expect(await prisma.person.findUniqueOrThrow({ where: { id: formalTarget.personId } })).toMatchObject({ name: 'Owner Edited Member', version: 2 })
    expect(await prisma.person.findUniqueOrThrow({ where: { id: preparatoryTarget.personId } })).toMatchObject({ status: 'FORMAL_MEMBER', version: 2 })
  })

  it('returns centerless alliance-owner and project-lead positions in the authoritative managed-member response', async () => {
    const center = await prisma.center.create({ data: { slug: 'managed-member-position-projection', name: 'Managed Member Position Projection' } })
    const owner = await createLoginAccount(prisma, 'managed-member-projection-owner', {
      adminLevel: 'OWNER', studentId: '2026081481',
    })
    const target = await createLoginAccount(prisma, 'managed-member-projection-target', { studentId: '2026081482' })
    await prisma.person.update({ where: { id: target.personId }, data: { status: 'FORMAL_MEMBER' } })
    await prisma.centerMembership.create({ data: { personId: target.personId, centerId: center.id, duty: 'CORE', source: 'DIRECT_ENTRY' } })
    const project = await prisma.project.create({ data: { centerId: center.id, slug: 'managed-member-position-project', createdByAccountId: owner.id } })
    const [allianceOwner, projectLead] = await Promise.all([
      prisma.organizationPosition.create({ data: { personId: target.personId, type: OrganizationPositionType.ALLIANCE_OWNER, appointedByAccountId: owner.id } }),
      prisma.organizationPosition.create({ data: { personId: target.personId, type: OrganizationPositionType.PROJECT_LEAD, projectId: project.id, appointedByAccountId: owner.id } }),
    ])

    const response = await app.inject({ method: 'GET', url: '/api/v1/admin/members', headers: { cookie: (await login(owner.username)).cookie } })

    expect(response.statusCode).toBe(200)
    expect(response.json().items).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: target.personId,
        positions: expect.arrayContaining([
          expect.objectContaining({ id: allianceOwner.id, type: 'ALLIANCE_OWNER', centerId: null, version: 1 }),
          expect.objectContaining({ id: projectLead.id, type: 'PROJECT_LEAD', centerId: null, version: 1 }),
        ]),
      }),
    ]))
  })
})

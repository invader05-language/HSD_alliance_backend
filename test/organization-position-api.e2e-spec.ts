import 'reflect-metadata'
import { OrganizationPositionType, PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'
import { resetDatabase } from './helpers/database'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for organization-position HTTP tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target the hsd_test database')
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin

describe('OWNER-only organization position HTTP API', () => {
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
      'x-request-id': `organization-position-${username}`,
    }
  }

  async function scenario() {
    const center = await prisma.center.create({ data: { slug: 'position-media', name: 'Position Media' } })
    const owner = await createLoginAccount(prisma, 'position-owner', { adminLevel: 'OWNER', studentId: '2026081401' })
    await prisma.person.update({ where: { id: owner.personId }, data: { status: 'FORMAL_MEMBER' } })
    await prisma.centerMembership.create({ data: { personId: owner.personId, centerId: center.id, duty: 'CORE', source: 'DIRECT_ENTRY' } })
    await prisma.organizationPosition.create({
      data: { personId: owner.personId, type: OrganizationPositionType.ALLIANCE_OWNER, appointedByAccountId: owner.id },
    })
    const project = await prisma.project.create({ data: { centerId: center.id, slug: 'position-project', createdByAccountId: owner.id } })

    const admin = await createLoginAccount(prisma, 'position-admin', { adminLevel: 'ADMIN', adminCenterId: center.id, studentId: '2026081402' })
    const firstMinister = await createLoginAccount(prisma, 'position-minister-one', { studentId: '2026081403' })
    const secondMinister = await createLoginAccount(prisma, 'position-minister-two', { studentId: '2026081404' })
    for (const candidate of [firstMinister, secondMinister]) {
      await prisma.person.update({ where: { id: candidate.personId }, data: { status: 'FORMAL_MEMBER' } })
      await prisma.centerMembership.create({ data: { personId: candidate.personId, centerId: center.id, duty: 'CORE', source: 'DIRECT_ENTRY' } })
    }

    return {
      center,
      project,
      owner,
      admin,
      firstMinister,
      secondMinister,
      ownerHeaders: await login(owner.username),
      adminHeaders: await login(admin.username),
    }
  }

  const appoint = (headers: Record<string, string>, centerId: string, personId: string, accountVersion = 1, membershipVersion = 1) => app.inject({
    method: 'POST',
    url: `/api/v1/admin/organization/positions/centers/${centerId}/ministers/${personId}`,
    headers,
    payload: { expectedAccountVersion: accountVersion, expectedMembershipVersion: membershipVersion },
  })

  it('rejects a center ADMIN from appointing a minister', async () => {
    const { center, firstMinister, adminHeaders } = await scenario()

    const response = await appoint(adminHeaders, center.id, firstMinister.personId)

    expect(response.statusCode).toBe(403)
    expect(response.json()).toMatchObject({ code: 'OWNER_PERMISSION_REQUIRED' })
    expect(await prisma.organizationPosition.count({ where: { type: OrganizationPositionType.CENTER_MINISTER } })).toBe(0)
  })

  it('rejects a center ADMIN from every organization-position mutation', async () => {
    const { center, project, owner, firstMinister, secondMinister, adminHeaders } = await scenario()
    const commands = [
      [`/api/v1/admin/organization/positions/alliance-owners/${firstMinister.personId}`, { expectedAccountVersion: 1, expectedMembershipVersion: 1 }],
      [`/api/v1/admin/organization/positions/alliance-owners/${owner.personId}/revoke`, { expectedPositionVersion: 1 }],
      [`/api/v1/admin/organization/positions/centers/${center.id}/ministers/${firstMinister.personId}`, { expectedAccountVersion: 1, expectedMembershipVersion: 1 }],
      [`/api/v1/admin/organization/positions/centers/${center.id}/ministers/${firstMinister.personId}/revoke`, { expectedPositionVersion: 1 }],
      [`/api/v1/admin/organization/positions/centers/${center.id}/ministers/${firstMinister.personId}/handover/${secondMinister.personId}`, { expectedOutgoingPositionVersion: 1, expectedIncomingAccountVersion: 1, expectedIncomingMembershipVersion: 1 }],
      [`/api/v1/admin/organization/positions/core-members/${firstMinister.personId}`, { core: false, expectedMembershipVersion: 1 }],
      [`/api/v1/admin/organization/positions/projects/${project.id}/leads/${firstMinister.personId}`, { expectedAccountVersion: 1, expectedMembershipVersion: 1 }],
      [`/api/v1/admin/organization/positions/projects/${project.id}/leads/${firstMinister.personId}/revoke`, { expectedPositionVersion: 1 }],
    ] as const

    for (const [url, payload] of commands) {
      const response = await app.inject({ method: 'POST', url, headers: adminHeaders, payload })
      expect(response.statusCode).toBe(403)
      expect(response.json()).toMatchObject({ code: 'OWNER_PERMISSION_REQUIRED' })
    }
    expect(await prisma.organizationPosition.count()).toBe(1)
  })

  it('allows a live OWNER to appoint multiple ministers in one center', async () => {
    const { center, firstMinister, secondMinister, ownerHeaders } = await scenario()

    const first = await appoint(ownerHeaders, center.id, firstMinister.personId)
    const second = await appoint(ownerHeaders, center.id, secondMinister.personId)

    expect(first.statusCode).toBe(201)
    expect(second.statusCode).toBe(201)
    expect(await prisma.organizationPosition.findMany({
      where: { centerId: center.id, type: OrganizationPositionType.CENTER_MINISTER, revokedAt: null },
      select: { personId: true },
      orderBy: { personId: 'asc' },
    })).toEqual([
      { personId: firstMinister.personId },
      { personId: secondMinister.personId },
    ].sort((left, right) => left.personId.localeCompare(right.personId)))
  })

  it('allows a live OWNER to appoint and revoke a project-scoped lead', async () => {
    const { project, firstMinister, ownerHeaders } = await scenario()

    const appointed = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/organization/positions/projects/${project.id}/leads/${firstMinister.personId}`,
      headers: ownerHeaders,
      payload: { expectedAccountVersion: firstMinister.version, expectedMembershipVersion: 1 },
    })

    expect(appointed.statusCode).toBe(201)
    expect(appointed.json()).toMatchObject({
      personId: firstMinister.personId,
      type: 'PROJECT_LEAD',
      centerId: null,
      projectId: project.id,
    })
    expect(await prisma.organizationPosition.count({ where: { projectId: project.id, personId: firstMinister.personId, revokedAt: null } })).toBe(1)

    const revoked = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/organization/positions/projects/${project.id}/leads/${firstMinister.personId}/revoke`,
      headers: ownerHeaders,
      payload: { expectedPositionVersion: appointed.json().version },
    })

    expect(revoked.statusCode).toBe(200)
    expect(revoked.json()).toMatchObject({ personId: firstMinister.personId, projectId: project.id, type: 'PROJECT_LEAD' })
    expect(await prisma.organizationPosition.count({ where: { projectId: project.id, personId: firstMinister.personId, revokedAt: null } })).toBe(0)
  })

  it('deprecates the legacy leadership endpoint without changing organization positions', async () => {
    const { center, firstMinister, ownerHeaders } = await scenario()

    const assign = await app.inject({ method: 'POST', url: `/api/v1/admin/centers/${center.id}/leadership/${firstMinister.personId}/assign`, headers: ownerHeaders, payload: { confirmed: true, expectedAccountVersion: 1 } })
    const revoke = await app.inject({ method: 'POST', url: `/api/v1/admin/centers/${center.id}/leadership/${firstMinister.personId}/revoke`, headers: ownerHeaders, payload: { confirmed: true, expectedAccountVersion: 1 } })

    expect(assign.statusCode).toBe(410)
    expect(revoke.statusCode).toBe(410)
    expect(assign.json()).toMatchObject({ code: 'LEGACY_LEADERSHIP_DEPRECATED' })
    expect(revoke.json()).toMatchObject({ code: 'LEGACY_LEADERSHIP_DEPRECATED' })
    expect(await prisma.organizationPosition.count()).toBe(1)
    expect(await prisma.centerLeadership.count()).toBe(0)
  })

  it('returns current permission projection and center position collections from organization reads', async () => {
    const { center, firstMinister, owner, ownerHeaders } = await scenario()
    await prisma.organizationPosition.create({ data: { personId: firstMinister.personId, type: OrganizationPositionType.CENTER_MINISTER, centerId: center.id, appointedByAccountId: owner.id } })

    const response = await app.inject({ method: 'GET', url: '/api/v1/admin/organization/centers', headers: ownerHeaders })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      currentPermission: { accountId: owner.id, adminLevel: 'OWNER', adminCenterId: null },
      items: [expect.objectContaining({
        id: center.id,
        positions: [expect.objectContaining({
          personId: firstMinister.personId,
          type: 'CENTER_MINISTER',
          centerId: center.id,
          projectId: null,
        })],
      })],
    })
  })
})

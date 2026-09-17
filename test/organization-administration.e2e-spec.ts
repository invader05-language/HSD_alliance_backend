import 'reflect-metadata'
import { OrganizationPositionType, PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'
import { resetDatabase } from './helpers/database'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl || new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target hsd_test')
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin

describe('organization personnel HTTP API', () => {
  const prisma = new PrismaClient()
  let app: NestFastifyApplication
  beforeAll(async () => { await prisma.$connect(); app = await createApp(); await app.init(); await app.getHttpAdapter().getInstance().ready() })
  beforeEach(async () => resetDatabase(prisma))
  afterAll(async () => { await app?.close(); await prisma.$disconnect() })

  it('allows only an enabled account with active alliance-owner position to create memberships', async () => {
    const center = await prisma.center.create({ data: { slug: 'personnel-center', name: 'Personnel Center' } })
    const owner = await createLoginAccount(prisma, 'personnel-owner', { adminLevel: 'OWNER', studentId: '2026081461' })
    const admin = await createLoginAccount(prisma, 'personnel-admin', { adminLevel: 'ADMIN', adminCenterId: center.id, studentId: '2026081462' })
    const candidate = await createLoginAccount(prisma, 'personnel-candidate', { studentId: '2026081463' })
    await prisma.person.updateMany({ where: { id: { in: [owner.personId, candidate.personId] } }, data: { status: 'FORMAL_MEMBER' } })
    await prisma.centerMembership.create({ data: { personId: owner.personId, centerId: center.id, duty: 'CORE', source: 'DIRECT_ENTRY' } })
    await prisma.organizationPosition.create({ data: { personId: owner.personId, type: OrganizationPositionType.ALLIANCE_OWNER, appointedByAccountId: owner.id } })
    const login = async (username: string) => {
      const response = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: username, password: 'safe-password' } })
      return { cookie: authCookies(response.headers['set-cookie']), origin: testOrigin, 'x-csrf-token': response.json().csrfToken as string, 'x-request-id': `personnel-${username}` }
    }
    const payload = { personId: candidate.personId, centerId: center.id, duty: 'REGULAR', expectedPersonVersion: 1 }
    const denied = await app.inject({ method: 'POST', url: '/api/v1/admin/organization/memberships', headers: await login(admin.username), payload })
    const created = await app.inject({ method: 'POST', url: '/api/v1/admin/organization/memberships', headers: await login(owner.username), payload })

    expect(denied.statusCode).toBe(403)
    expect(created.statusCode).toBe(201)
    expect(created.json()).toMatchObject({ personId: candidate.personId, centerId: center.id, duty: 'REGULAR' })
  })

  it('rejects hidden center transfer fields while retaining authorized duty-only membership updates', async () => {
    const originalCenter = await prisma.center.create({ data: { slug: 'original-center', name: 'Original Center' } })
    const otherCenter = await prisma.center.create({ data: { slug: 'other-center', name: 'Other Center' } })
    const owner = await createLoginAccount(prisma, 'membership-update-owner', { adminLevel: 'OWNER', studentId: '2026081466' })
    const member = await createLoginAccount(prisma, 'membership-update-member', { studentId: '2026081467' })
    await prisma.person.updateMany({ where: { id: { in: [owner.personId, member.personId] } }, data: { status: 'FORMAL_MEMBER' } })
    await prisma.centerMembership.createMany({ data: [
      { personId: owner.personId, centerId: originalCenter.id, duty: 'CORE', source: 'DIRECT_ENTRY' },
      { personId: member.personId, centerId: originalCenter.id, duty: 'REGULAR', source: 'DIRECT_ENTRY' },
    ] })
    await prisma.organizationPosition.create({ data: { personId: owner.personId, type: OrganizationPositionType.ALLIANCE_OWNER, appointedByAccountId: owner.id } })
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: owner.username, password: 'safe-password' } })
    const headers = { cookie: authCookies(login.headers['set-cookie']), origin: testOrigin, 'x-csrf-token': login.json().csrfToken as string, 'x-request-id': 'membership-update' }

    const rejected = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/organization/memberships/${member.personId}`,
      headers,
      payload: { expectedVersion: 1, centerId: otherCenter.id },
    })

    expect(rejected.statusCode).toBe(400)
    expect(await prisma.centerMembership.findUniqueOrThrow({ where: { personId: member.personId } })).toMatchObject({ centerId: originalCenter.id, duty: 'REGULAR', version: 1 })

    const updated = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/organization/memberships/${member.personId}`,
      headers,
      payload: { expectedVersion: 1, duty: 'CORE' },
    })

    expect(updated.statusCode).toBe(200)
    expect(updated.json()).toMatchObject({ centerId: originalCenter.id, duty: 'CORE', version: 2 })
    expect(await prisma.person.findUniqueOrThrow({ where: { id: member.personId }, select: { publicProfileEnabled: true } }))
      .toMatchObject({ publicProfileEnabled: true })
  })

  it('transfers a formal member through the explicit owner-only command and records projection, audit, and notification facts', async () => {
    const originalCenter = await prisma.center.create({ data: { slug: 'transfer-original', name: 'Transfer Original' } })
    const targetCenter = await prisma.center.create({ data: { slug: 'transfer-target', name: 'Transfer Target' } })
    const owner = await createLoginAccount(prisma, 'transfer-owner', { adminLevel: 'OWNER', studentId: '2026081470' })
    const member = await createLoginAccount(prisma, 'transfer-member', { studentId: '2026081471' })
    await prisma.person.updateMany({ where: { id: { in: [owner.personId, member.personId] } }, data: { status: 'FORMAL_MEMBER' } })
    const membership = await prisma.centerMembership.create({ data: { personId: member.personId, centerId: originalCenter.id, duty: 'CORE', source: 'DIRECT_ENTRY' } })
    await prisma.centerMembership.create({ data: { personId: owner.personId, centerId: originalCenter.id, duty: 'CORE', source: 'DIRECT_ENTRY' } })
    await prisma.organizationPosition.create({ data: { personId: owner.personId, type: OrganizationPositionType.ALLIANCE_OWNER, appointedByAccountId: owner.id } })
    await prisma.publicMemberProjection.create({ data: { personId: member.personId, membershipId: membership.id, centerId: originalCenter.id, publishedAt: new Date() } })
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: owner.username, password: 'safe-password' } })
    const headers = { cookie: authCookies(login.headers['set-cookie']), origin: testOrigin, 'x-csrf-token': login.json().csrfToken as string, 'x-request-id': 'membership-transfer' }

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/organization/memberships/${member.personId}/transfer`,
      headers,
      payload: { targetCenterId: targetCenter.id, expectedMembershipVersion: membership.version, expectedPersonVersion: 1, reason: '组织安排调整', confirmed: true },
    })

    expect(response.statusCode).toBe(201)
    expect(response.json()).toMatchObject({ personId: member.personId, centerId: targetCenter.id, duty: 'CORE', version: 2 })
    expect(await prisma.centerMembership.findUniqueOrThrow({ where: { personId: member.personId } })).toMatchObject({ centerId: targetCenter.id, duty: 'CORE', source: 'ADJUSTMENT', version: 2 })
    expect(await prisma.publicMemberProjection.findUniqueOrThrow({ where: { personId: member.personId } })).toMatchObject({ centerId: targetCenter.id })
    expect(await prisma.auditEvent.findFirst({ where: { action: 'organization.membership.transferred', targetId: membership.id } })).not.toBeNull()
    expect(await prisma.memberNotification.count({ where: { recipientAccountId: member.id } })).toBe(1)
  })

  it('rejects a transfer with stale versions and leaves all membership facts unchanged', async () => {
    const originalCenter = await prisma.center.create({ data: { slug: 'stale-original', name: 'Stale Original' } })
    const targetCenter = await prisma.center.create({ data: { slug: 'stale-target', name: 'Stale Target' } })
    const owner = await createLoginAccount(prisma, 'stale-transfer-owner', { adminLevel: 'OWNER', studentId: '2026081472' })
    const member = await createLoginAccount(prisma, 'stale-transfer-member', { studentId: '2026081473' })
    await prisma.person.updateMany({ where: { id: { in: [owner.personId, member.personId] } }, data: { status: 'FORMAL_MEMBER' } })
    const membership = await prisma.centerMembership.create({ data: { personId: member.personId, centerId: originalCenter.id, source: 'DIRECT_ENTRY' } })
    await prisma.centerMembership.create({ data: { personId: owner.personId, centerId: originalCenter.id, duty: 'CORE', source: 'DIRECT_ENTRY' } })
    await prisma.organizationPosition.create({ data: { personId: owner.personId, type: OrganizationPositionType.ALLIANCE_OWNER, appointedByAccountId: owner.id } })
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: owner.username, password: 'safe-password' } })
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/organization/memberships/${member.personId}/transfer`,
      headers: { cookie: authCookies(login.headers['set-cookie']), origin: testOrigin, 'x-csrf-token': login.json().csrfToken as string, 'x-request-id': 'membership-transfer-stale' },
      payload: { targetCenterId: targetCenter.id, expectedMembershipVersion: membership.version + 1, expectedPersonVersion: 1, reason: '并发版本校验', confirmed: true },
    })

    expect(response.statusCode).toBe(409)
    expect(response.json()).toMatchObject({ code: 'MEMBERSHIP_VERSION_CONFLICT' })
    expect(await prisma.centerMembership.findUniqueOrThrow({ where: { personId: member.personId } })).toMatchObject({ centerId: originalCenter.id, version: 1 })
  })

  it('returns a deprecation error for authenticated OWNER legacy core-member writes without changing legacy facts', async () => {
    const center = await prisma.center.create({ data: { slug: 'legacy-core-center', name: 'Legacy Core Center' } })
    const owner = await createLoginAccount(prisma, 'legacy-core-owner', { adminLevel: 'OWNER', studentId: '2026081465' })
    const member = await createLoginAccount(prisma, 'legacy-core-member', { studentId: '2026081464' })
    await prisma.person.updateMany({ where: { id: { in: [owner.personId, member.personId] } }, data: { status: 'FORMAL_MEMBER' } })
    await prisma.centerMembership.createMany({ data: [
      { personId: owner.personId, centerId: center.id, duty: 'CORE', source: 'DIRECT_ENTRY' },
      { personId: member.personId, centerId: center.id, duty: 'CORE', source: 'DIRECT_ENTRY' },
    ] })
    await prisma.organizationPosition.create({ data: { personId: owner.personId, type: OrganizationPositionType.ALLIANCE_OWNER, appointedByAccountId: owner.id } })
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: owner.username, password: 'safe-password' } })
    const response = await app.inject({ method: 'POST', url: '/api/v1/admin/organization/core-members', headers: { cookie: authCookies(login.headers['set-cookie']), origin: testOrigin, 'x-csrf-token': login.json().csrfToken as string }, payload: { personId: member.personId, expectedMembershipVersion: 1, roleTitle: 'legacy', sortOrder: 1 } })
    expect(response.statusCode).toBe(410)
    expect(response.json()).toMatchObject({ code: 'LEGACY_CORE_MEMBER_DEPRECATED' })
    expect(await prisma.coreMemberRelation.count()).toBe(0)
    expect(await prisma.centerMembership.findUniqueOrThrow({ where: { personId: member.personId } })).toMatchObject({ duty: 'CORE', version: 1 })
  })
})

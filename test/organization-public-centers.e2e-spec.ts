import 'reflect-metadata'
import { OrganizationPositionType, PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'
import { resetDatabase } from './helpers/database'
import { testOrigin } from './helpers/auth'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for organization HTTP tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target the hsd_test database')
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin

describe('public organization center projections', () => {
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

  it('projects equal alliance owners, every center minister, and membership-duty core groups without duplicate people', async () => {
    const center = await prisma.center.create({ data: { slug: 'new-media', name: '新媒体中心' } })
    const visible = await prisma.person.create({
      data: {
        studentId: '2026004001',
        name: '公开核心成员',
        grade: '2026',
        className: '软件工程 1 班',
        status: 'FORMAL_MEMBER',
        publicProfileEnabled: true,
      },
    })
    const hidden = await prisma.person.create({
      data: {
        studentId: '2026004002',
        name: '未公开成员',
        grade: '2026',
        className: '软件工程 2 班',
        status: 'FORMAL_MEMBER',
        publicProfileEnabled: false,
      },
    })
    const regularCore = await prisma.person.create({
      data: {
        studentId: '2026004003',
        name: '常规职务核心成员',
        grade: '2026',
        className: '软件工程 3 班',
        status: 'FORMAL_MEMBER',
        publicProfileEnabled: true,
      },
    })
    const [visibleMembership, hiddenMembership, regularCoreMembership] = await Promise.all([
      prisma.centerMembership.create({
        data: { personId: visible.id, centerId: center.id, duty: 'CORE', source: 'DIRECT_ENTRY' },
      }),
      prisma.centerMembership.create({
        data: { personId: hidden.id, centerId: center.id, duty: 'REGULAR', source: 'DIRECT_ENTRY' },
      }),
      prisma.centerMembership.create({
        data: { personId: regularCore.id, centerId: center.id, duty: 'CORE', source: 'DIRECT_ENTRY' },
      }),
    ])
    const visiblePublicId = '10000000-0000-4000-8000-000000000002'
    const hiddenPublicId = '10000000-0000-4000-8000-000000000003'
    const regularCorePublicId = '10000000-0000-4000-8000-000000000001'
    const visiblePublicToken = 'c0000000000000000000000000000002'
    const hiddenPublicToken = 'c0000000000000000000000000000003'
    const regularCorePublicToken = 'c0000000000000000000000000000001'
    await prisma.publicMemberProjection.createMany({
      data: [
        { publicId: visiblePublicId, publicToken: visiblePublicToken, personId: visible.id, membershipId: visibleMembership.id, centerId: center.id, publishedAt: new Date('2026-08-09T00:00:00.000Z') },
        { publicId: hiddenPublicId, publicToken: hiddenPublicToken, personId: hidden.id, membershipId: hiddenMembership.id, centerId: center.id, publishedAt: new Date('2026-08-09T00:00:00.500Z') },
        { publicId: regularCorePublicId, publicToken: regularCorePublicToken, personId: regularCore.id, membershipId: regularCoreMembership.id, centerId: center.id, publishedAt: new Date('2026-08-09T00:00:01.000Z') },
      ],
    })
    const actor = await prisma.account.create({
      data: { personId: visible.id, username: 'public-projection-actor', passwordHash: 'test-only-hash' },
    })
    await prisma.account.create({
      data: { personId: regularCore.id, username: 'public-projection-second-owner', passwordHash: 'test-only-hash' },
    })
    const project = await prisma.project.create({ data: { centerId: center.id, slug: 'public-projection-project', createdByAccountId: actor.id } })
    await prisma.organizationPosition.createMany({ data: [
      { personId: visible.id, type: OrganizationPositionType.ALLIANCE_OWNER, appointedByAccountId: actor.id },
      { personId: regularCore.id, type: OrganizationPositionType.ALLIANCE_OWNER, appointedByAccountId: actor.id },
      { personId: visible.id, type: OrganizationPositionType.CENTER_MINISTER, centerId: center.id, appointedByAccountId: actor.id },
      { personId: regularCore.id, type: OrganizationPositionType.CENTER_MINISTER, centerId: center.id, appointedByAccountId: actor.id },
      { personId: regularCore.id, type: OrganizationPositionType.PROJECT_LEAD, projectId: project.id, appointedByAccountId: actor.id },
    ] })

    const list = await app.inject({ method: 'GET', url: '/api/v1/public/centers' })
    const detail = await app.inject({ method: 'GET', url: `/api/v1/public/centers/${center.slug}` })

    expect(list.statusCode).toBe(200)
    expect(list.json()).toMatchObject({
      allianceOwners: [
        { publicId: regularCorePublicToken, name: regularCore.name, positions: [{ type: 'ALLIANCE_OWNER' }, { type: 'CENTER_MINISTER' }, { type: 'PROJECT_LEAD' }] },
        { publicId: visiblePublicToken, name: visible.name, positions: [{ type: 'ALLIANCE_OWNER' }, { type: 'CENTER_MINISTER' }] },
      ],
      items: [{
        publicSlug: 'new-media',
        name: center.name,
        publicMemberCount: 3,
        publicCoreMemberCount: 2,
      }],
    })
    expect(detail.statusCode).toBe(200)
    expect(detail.json()).toMatchObject({
      publicSlug: 'new-media',
      name: center.name,
      ministers: [
        { publicId: visiblePublicToken, name: visible.name, positions: [{ type: 'ALLIANCE_OWNER' }, { type: 'CENTER_MINISTER' }] },
        { publicId: regularCorePublicToken, name: regularCore.name, positions: [{ type: 'ALLIANCE_OWNER' }, { type: 'CENTER_MINISTER' }, { type: 'PROJECT_LEAD' }] },
      ],
    })
    expect(detail.json().members.map((member: Record<string, unknown>) => ({
      publicId: member.publicId,
      name: member.name,
      duty: member.duty,
      center: member.center,
    }))).toEqual([
      { publicId: visiblePublicToken, name: visible.name, duty: 'CORE', center: { publicSlug: 'new-media', name: center.name } },
      { publicId: hiddenPublicToken, name: hidden.name, duty: 'REGULAR', center: { publicSlug: 'new-media', name: center.name } },
      { publicId: regularCorePublicToken, name: regularCore.name, duty: 'CORE', center: { publicSlug: 'new-media', name: center.name } },
    ])
    expect(detail.json().coreMembers.map((member: Record<string, unknown>) => member.publicId).sort())
      .toEqual([regularCorePublicToken, visiblePublicToken].sort())
    expect(detail.json().members.filter((member: { name: string }) => member.name === visible.name)).toHaveLength(1)
    expect(JSON.stringify(list.json())).not.toContain(center.id)
    expect(JSON.stringify(detail.json())).not.toContain(center.id)
    expect(JSON.stringify(detail.json())).not.toContain(visible.id)
    expect(JSON.stringify(detail.json())).not.toContain(regularCore.id)
    expect(JSON.stringify(detail.json())).not.toContain(hidden.id)
    expect(JSON.stringify(detail.json())).not.toContain('private-avatar-asset')
    expect(JSON.stringify(detail.json())).not.toContain('2026004001')
    expect(JSON.stringify(detail.json())).not.toContain('2026004002')
    expect(hiddenMembership.id).toEqual(expect.any(String))
  })
})

import 'reflect-metadata'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'
import { resetDatabase } from './helpers/database'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for registration HTTP tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target the hsd_test database')
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin
process.env.NODE_ENV = 'test'

describe('unlimited activity registrations HTTP API', () => {
  const prisma = new PrismaClient()
  let app: NestFastifyApplication
  beforeAll(async () => { await prisma.$connect(); app = await createApp(); await app.init(); await app.getHttpAdapter().getInstance().ready() })
  beforeEach(async () => resetDatabase(prisma))
  afterAll(async () => { await app?.close(); await prisma.$disconnect() })

  async function login(username: string) {
    const response = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: username, password: 'safe-password' } })
    expect(response.statusCode).toBe(201)
    return { cookie: authCookies(response.headers['set-cookie']), origin: testOrigin, 'x-csrf-token': response.json().csrfToken as string, 'x-request-id': `registration-${username}` }
  }

  async function seedOpenActivity(centerId: string, ownerAccountId: string) {
    const activity = await prisma.activity.create({ data: {
      centerId, slug: 'unlimited-activity', status: 'PUBLISHED', version: 4, registrationOpen: true,
      createdByAccountId: ownerAccountId, publishedAt: new Date(),
    } })
    const revision = await prisma.activityRevision.create({ data: {
      activityId: activity.id, revisionNumber: 1, title: 'Unlimited activity', type: 'workshop', date: '2026-09-12', time: '19:00-21:00',
      location: 'Lab', summary: 'Summary', content: 'Content', agenda: ['Welcome'], registrationEndAt: new Date('2040-09-11T23:59:59.000Z'),
      publicSnapshot: { slug: 'unlimited-activity', title: 'Unlimited activity' }, createdByAccountId: ownerAccountId,
    } })
    const template = await prisma.activityRegistrationTemplate.findUnique({ where: { key: 'global' }, select: { publishedRevisionId: true } })
    return prisma.activity.update({ where: { id: activity.id }, data: { workingRevisionId: revision.id, publishedRevisionId: revision.id, registrationTemplateRevisionId: template?.publishedRevisionId ?? undefined } })
  }

  async function seedPublishedActivity(centerId: string, ownerAccountId: string, slug: string, publishedAt: string) {
    const activity = await prisma.activity.create({ data: {
      centerId, slug, status: 'PUBLISHED', version: 4, registrationOpen: true,
      createdByAccountId: ownerAccountId, publishedAt: new Date(publishedAt),
    } })
    const revision = await prisma.activityRevision.create({ data: {
      activityId: activity.id, revisionNumber: 1, title: `Title ${slug}`, type: 'workshop', date: '2026-09-12', time: '19:00-21:00',
      location: 'Lab', summary: `Summary ${slug}`, content: `Content ${slug}`, agenda: ['Welcome'], registrationEndAt: new Date('2040-09-11T23:59:59.000Z'),
      publicSnapshot: {
        slug, title: `Title ${slug}`, type: 'workshop', date: '2026-09-12', time: '19:00-21:00', location: 'Lab',
        summary: `Summary ${slug}`, content: `Content ${slug}`, agenda: ['Welcome'], registrationEndAt: '2040-09-11T23:59:59.000Z',
        cover: null, details: [],
      },
      createdByAccountId: ownerAccountId,
    } })
    return prisma.activity.update({ where: { id: activity.id }, data: { workingRevisionId: revision.id, publishedRevisionId: revision.id } })
  }

  it('lists only the current member registrations with stable server pagination and public activity summaries', async () => {
    const center = await prisma.center.create({ data: { slug: 'registration-mine-list', name: 'Registration mine list' } })
    const owner = await createLoginAccount(prisma, 'registration-mine-owner', { adminLevel: 'OWNER', studentId: '202608110213' })
    const member = await createLoginAccount(prisma, 'registration-mine-member', { studentId: '202608110214' })
    const outsider = await createLoginAccount(prisma, 'registration-mine-outsider', { studentId: '202608110215' })
    const first = await seedPublishedActivity(center.id, owner.id, 'mine-list-first', '2026-08-20T10:00:00.000Z')
    const second = await seedPublishedActivity(center.id, owner.id, 'mine-list-second', '2026-08-21T10:00:00.000Z')
    const third = await seedPublishedActivity(center.id, owner.id, 'mine-list-third', '2026-08-22T10:00:00.000Z')

    const templateRevisionId = (await prisma.activityRegistrationTemplate.findUnique({ where: { key: 'global' }, select: { publishedRevisionId: true } }))!.publishedRevisionId!
    await prisma.activityRegistration.createMany({ data: [
      { activityId: first.id, accountId: member.id, templateRevisionId, memberNameSnapshot: '测试成员', studentIdSnapshot: '202608110214', status: 'REJECTED', createdAt: new Date('2026-08-23T10:00:00.000Z'), updatedAt: new Date('2026-08-23T10:00:00.000Z') },
      { activityId: second.id, accountId: member.id, templateRevisionId, memberNameSnapshot: '测试成员', studentIdSnapshot: '202608110214', status: 'ACCEPTED', createdAt: new Date('2026-08-24T10:00:00.000Z'), updatedAt: new Date('2026-08-24T10:00:00.000Z') },
      { activityId: third.id, accountId: member.id, templateRevisionId, memberNameSnapshot: '测试成员', studentIdSnapshot: '202608110214', status: 'REGISTERED', createdAt: new Date('2026-08-25T10:00:00.000Z'), updatedAt: new Date('2026-08-25T10:00:00.000Z') },
      { activityId: first.id, accountId: outsider.id, templateRevisionId, memberNameSnapshot: '测试成员', studentIdSnapshot: '202608110215', status: 'REGISTERED' },
    ] })

    const memberHeaders = await login(member.username)
    const firstPage = await app.inject({ method: 'GET', url: '/api/v1/members/me/activity-registrations?page=1&pageSize=2', headers: memberHeaders })
    expect(firstPage.statusCode, firstPage.body).toBe(200)
    expect(firstPage.json()).toMatchObject({
      page: 1, pageSize: 2, total: 3, totalPages: 2,
      items: [
        { activity: { slug: 'mine-list-third', title: 'Title mine-list-third' }, status: 'registered' },
        { activity: { slug: 'mine-list-second', title: 'Title mine-list-second' }, status: 'accepted' },
      ],
    })
    expect(firstPage.json().items[0]).toEqual(expect.objectContaining({
      id: expect.any(String), activityId: third.id, version: 1, createdAt: '2026-08-25T10:00:00.000Z',
      activity: expect.objectContaining({ type: 'workshop', date: '2026-09-12', time: '19:00-21:00', location: 'Lab', available: true }),
    }))
    expect(firstPage.json().items[0]).not.toHaveProperty('decisionReason')
    expect(JSON.stringify(firstPage.json())).not.toMatch(/centerId|createdByAccountId|internalNote|objectKey|accountId/i)

    const accepted = await app.inject({ method: 'GET', url: '/api/v1/members/me/activity-registrations?status=accepted', headers: memberHeaders })
    expect(accepted.statusCode, accepted.body).toBe(200)
    expect(accepted.json()).toMatchObject({ page: 1, pageSize: 20, total: 1, totalPages: 1, items: [{ activity: { slug: 'mine-list-second' }, status: 'accepted' }] })

    const outsiderList = await app.inject({ method: 'GET', url: '/api/v1/members/me/activity-registrations', headers: await login(outsider.username) })
    expect(outsiderList.statusCode, outsiderList.body).toBe(200)
    expect(outsiderList.json()).toMatchObject({ total: 1, totalPages: 1, items: [{ activity: { slug: 'mine-list-first' } }] })
    const ownerList = await app.inject({ method: 'GET', url: '/api/v1/members/me/activity-registrations', headers: await login(owner.username) })
    expect(ownerList.statusCode, ownerList.body).toBe(200)
    expect(ownerList.json()).toEqual({ page: 1, pageSize: 20, total: 0, totalPages: 0, items: [] })
  })

  it('requires a valid member activity registration list query', async () => {
    const member = await createLoginAccount(prisma, 'registration-mine-validation', { studentId: '202608110216' })
    const headers = await login(member.username)
    for (const query of ['page=0', 'pageSize=0', 'pageSize=101', 'status=unknown']) {
      const response = await app.inject({ method: 'GET', url: `/api/v1/members/me/activity-registrations?${query}`, headers })
      expect(response.statusCode, `${query}: ${response.body}`).toBe(400)
      expect(response.json().code).toBe('VALIDATION_FAILED')
    }
  })

  it('documents the member activity registration list contract', async () => {
    const document = (await app.inject({ method: 'GET', url: '/api/docs-json' })).json()
    const operation = document.paths['/api/v1/members/me/activity-registrations'].get
    expect(operation.responses['200'].content['application/json'].schema).toEqual({ $ref: '#/components/schemas/MemberActivityRegistrationListResponseDto' })
    expect(operation.parameters).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'page', in: 'query', schema: expect.objectContaining({ type: 'integer', minimum: 1 }) }),
      expect.objectContaining({ name: 'pageSize', in: 'query', schema: expect.objectContaining({ type: 'integer', maximum: 100 }) }),
      expect.objectContaining({ name: 'status', in: 'query' }),
    ]))
  })

  it('requires an authenticated member, rejects duplicates and has no capacity or wait-list branch', async () => {
    const center = await prisma.center.create({ data: { slug: 'registration-open', name: 'Registration open' } })
    const owner = await createLoginAccount(prisma, 'registration-owner', { adminLevel: 'OWNER', studentId: '202608110201' })
    const member = await createLoginAccount(prisma, 'registration-member', { studentId: '202608110202' })
    await seedOpenActivity(center.id, owner.id)
    const headers = await login(member.username)
    expect((await app.inject({ method: 'POST', url: '/api/v1/activities/unlimited-activity/registrations' })).statusCode).toBe(401)
    const first = await app.inject({ method: 'POST', url: '/api/v1/activities/unlimited-activity/registrations', headers, payload: { expectedVersion: 0 } })
    expect(first.statusCode).toBe(201)
    expect(first.json()).toMatchObject({ status: 'registered', version: 1 })
    expect(JSON.stringify(first.json())).not.toMatch(/capacity|waitlist|wait-list/i)
    const duplicate = await app.inject({ method: 'POST', url: '/api/v1/activities/unlimited-activity/registrations', headers, payload: { expectedVersion: 0 } })
    expect(duplicate.statusCode).toBe(409)
    expect(duplicate.json().code).toBe('ACTIVITY_REGISTRATION_DUPLICATE')
  })

  it('translates concurrent duplicate registration into the stable duplicate conflict', async () => {
    const center = await prisma.center.create({ data: { slug: 'registration-race', name: 'Registration race' } })
    const owner = await createLoginAccount(prisma, 'registration-race-owner', { adminLevel: 'OWNER', studentId: '202608110211' })
    const member = await createLoginAccount(prisma, 'registration-race-member', { studentId: '202608110212' })
    await seedOpenActivity(center.id, owner.id)
    const headers = await login(member.username)

    const responses = await Promise.all([
      app.inject({ method: 'POST', url: '/api/v1/activities/unlimited-activity/registrations', headers, payload: { expectedVersion: 0 } }),
      app.inject({ method: 'POST', url: '/api/v1/activities/unlimited-activity/registrations', headers, payload: { expectedVersion: 0 } }),
    ])
    expect(responses.map((response) => response.statusCode).sort()).toEqual([201, 409])
    expect(responses.find((response) => response.statusCode === 409)?.json().code).toBe('ACTIVITY_REGISTRATION_DUPLICATE')
  })

  it('lets only the registering member cancel with an optimistic version and audits the mutation', async () => {
    const center = await prisma.center.create({ data: { slug: 'registration-cancel', name: 'Registration cancel' } })
    const owner = await createLoginAccount(prisma, 'registration-cancel-owner', { adminLevel: 'OWNER', studentId: '202608110203' })
    const member = await createLoginAccount(prisma, 'registration-cancel-member', { studentId: '202608110204' })
    const stranger = await createLoginAccount(prisma, 'registration-stranger', { studentId: '202608110205' })
    await seedOpenActivity(center.id, owner.id)
    const memberHeaders = await login(member.username)
    const strangerHeaders = await login(stranger.username)
    const registration = await app.inject({ method: 'POST', url: '/api/v1/activities/unlimited-activity/registrations', headers: memberHeaders, payload: { expectedVersion: 0 } })
    expect((await app.inject({ method: 'POST', url: `/api/v1/registrations/${registration.json().id}/cancel`, headers: strangerHeaders, payload: { expectedVersion: registration.json().version } })).statusCode).toBe(404)
    const cancelled = await app.inject({ method: 'POST', url: `/api/v1/registrations/${registration.json().id}/cancel`, headers: memberHeaders, payload: { expectedVersion: registration.json().version } })
    expect(cancelled.statusCode).toBe(200)
    expect(cancelled.json().status).toBe('cancelled')
    expect(await prisma.auditEvent.count({ where: { action: 'activity.registration.cancelled', targetId: registration.json().id } })).toBe(1)
  })

  it('scopes administrator decisions, rejects decisions after cancellation and exposes exactly four statuses', async () => {
    const alpha = await prisma.center.create({ data: { slug: 'registration-alpha', name: 'Registration alpha' } })
    const beta = await prisma.center.create({ data: { slug: 'registration-beta', name: 'Registration beta' } })
    const owner = await createLoginAccount(prisma, 'registration-decision-owner', { adminLevel: 'OWNER', studentId: '202608110206' })
    const alphaAdmin = await createLoginAccount(prisma, 'registration-alpha-admin', { adminLevel: 'ADMIN', adminCenterId: alpha.id, studentId: '202608110207' })
    const betaAdmin = await createLoginAccount(prisma, 'registration-beta-admin', { adminLevel: 'ADMIN', adminCenterId: beta.id, studentId: '202608110208' })
    const firstMember = await createLoginAccount(prisma, 'registration-first', { studentId: '202608110209' })
    const secondMember = await createLoginAccount(prisma, 'registration-second', { studentId: '202608110210' })
    const activity = await seedOpenActivity(alpha.id, owner.id)
    const firstHeaders = await login(firstMember.username)
    const secondHeaders = await login(secondMember.username)
    const alphaHeaders = await login(alphaAdmin.username)
    const betaHeaders = await login(betaAdmin.username)
    const first = await app.inject({ method: 'POST', url: '/api/v1/activities/unlimited-activity/registrations', headers: firstHeaders, payload: { expectedVersion: 0 } })
    const crossCenter = await app.inject({ method: 'POST', url: `/api/v1/admin/registrations/${first.json().id}/decision`, headers: betaHeaders, payload: { expectedVersion: first.json().version, status: 'accepted', reason: 'Wrong center' } })
    expect(crossCenter.statusCode).toBe(403)
    const accepted = await app.inject({ method: 'POST', url: `/api/v1/admin/registrations/${first.json().id}/decision`, headers: alphaHeaders, payload: { expectedVersion: first.json().version, status: 'accepted', reason: 'Approved' } })
    expect(accepted.statusCode).toBe(200)
    expect(accepted.json().status).toBe('accepted')
    const second = await app.inject({ method: 'POST', url: '/api/v1/activities/unlimited-activity/registrations', headers: secondHeaders, payload: { expectedVersion: 0 } })
    const cancelled = await app.inject({ method: 'POST', url: `/api/v1/registrations/${second.json().id}/cancel`, headers: secondHeaders, payload: { expectedVersion: second.json().version } })
    const cancelledDecision = await app.inject({ method: 'POST', url: `/api/v1/admin/registrations/${second.json().id}/decision`, headers: alphaHeaders, payload: { expectedVersion: cancelled.json().version, status: 'rejected', reason: 'Too late' } })
    expect(cancelledDecision.statusCode).toBe(409)
    expect(cancelledDecision.json().code).toBe('ACTIVITY_REGISTRATION_CANCELLED')
    expect(new Set((await prisma.activityRegistration.findMany({ where: { activityId: activity.id }, select: { status: true } })).map((item) => item.status))).toEqual(new Set(['ACCEPTED', 'CANCELLED']))
  })
})

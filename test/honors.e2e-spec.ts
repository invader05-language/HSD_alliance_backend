import 'reflect-metadata'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.factory'
import { HonorsService } from '../src/honors/honors.service'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'
import { resetDatabase } from './helpers/database'
import { assertOpaqueRequestId } from './helpers/request-id'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for honor HTTP tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target the hsd_test database')
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin
process.env.NODE_ENV = 'test'

describe('honors HTTP API', () => {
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

  async function login(username: string, requestId = `honor-${username}`) {
    const response = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: username, password: 'safe-password' } })
    expect(response.statusCode, response.body).toBe(201)
    return { cookie: authCookies(response.headers['set-cookie']), origin: testOrigin, 'x-csrf-token': response.json().csrfToken as string, 'x-request-id': requestId }
  }

  async function formalMember(username: string, centerId: string, studentId: string) {
    const account = await createLoginAccount(prisma, username, { studentId })
    const person = await prisma.person.update({ where: { id: account.personId }, data: { status: 'FORMAL_MEMBER', publicProfileEnabled: true } })
    const membership = await prisma.centerMembership.create({ data: { personId: person.id, centerId, source: 'DIRECT_ENTRY' } })
    const projection = await prisma.publicMemberProjection.create({ data: { personId: person.id, centerId, membershipId: membership.id, publishedAt: new Date() } })
    return { account, person, projection }
  }

  it('publishes only approved and currently consented honors without identifiers, proof, drafts, or ranking', async () => {
    const center = await prisma.center.create({ data: { slug: 'honor-alpha', name: 'Honor alpha' } })
    const member = await formalMember('honor-member', center.id, '202608140001')
    const admin = await createLoginAccount(prisma, 'honor-admin', { adminLevel: 'ADMIN', adminCenterId: center.id, studentId: '202608140002' })
    const memberHeaders = await login(member.account.username, 'honor-submit-1')
    const adminHeaders = await login(admin.username, 'honor-approve-1')

    const submitted = await app.inject({ method: 'POST', url: '/api/v1/members/me/honors', headers: memberHeaders, payload: {
      expectedVersion: 0, title: 'Provincial Innovation Award', type: 'competition', description: 'Built an accessible campus service.',
      awardedAt: '2026-07-20', proofReference: 'private://certificate/secret', publicConsent: true,
    } })
    expect(submitted.statusCode, submitted.body).toBe(201)
    expect(submitted.json()).toMatchObject({ status: 'pending', version: 1, publicConsent: true })
    expect(submitted.json().publicId).toMatch(/^hon_/)
    const mine = await app.inject({ method: 'GET', url: '/api/v1/members/me/honors', headers: memberHeaders })
    expect(mine.statusCode, mine.body).toBe(200)
    expect(mine.json().items).toEqual([expect.objectContaining({ id: submitted.json().id, version: 1, status: 'pending' })])

    const beforeApproval = await app.inject({ method: 'GET', url: `/api/v1/public/members/${member.projection.publicId}` })
    expect(beforeApproval.statusCode).toBe(200)
    expect(beforeApproval.json().honors).toEqual([])

    const approved = await app.inject({ method: 'POST', url: `/api/v1/admin/honors/${submitted.json().id}/approve`, headers: adminHeaders, payload: { expectedVersion: 1 } })
    expect(approved.statusCode, approved.body).toBe(200)
    expect(approved.json()).toMatchObject({ status: 'approved', version: 2 })

    const published = await app.inject({ method: 'GET', url: `/api/v1/public/members/${member.projection.publicId}` })
    expect(published.json().honors).toEqual([{
      id: expect.stringMatching(/^hon_/), title: 'Provincial Innovation Award', type: 'competition',
      description: 'Built an accessible campus service.', awardedAt: '2026-07-20',
      awardedDatePrecision: 'day', awardedDateLabel: '2026年7月20日', featured: false,
    }])
    expect(JSON.stringify(published.json().honors)).not.toMatch(/proof|personId|centerId|accountId|version|status|consent|rank|order|[0-9a-f]{8}-[0-9a-f-]{27}/i)

    const revoked = await app.inject({ method: 'PATCH', url: `/api/v1/members/me/honors/${submitted.json().id}/consent`, headers: memberHeaders, payload: { expectedVersion: 2, publicConsent: false } })
    expect(revoked.statusCode, revoked.body).toBe(200)
    expect((await app.inject({ method: 'GET', url: `/api/v1/public/members/${member.projection.publicId}` })).json().honors).toEqual([])

    const audit = await prisma.auditEvent.findMany({ where: { targetType: 'Honor' }, orderBy: { createdAt: 'asc' } })
    expect(audit.map((event) => [event.action, event.requestId])).toEqual([
      ['honor.submitted', assertOpaqueRequestId(submitted)], ['honor.approved', assertOpaqueRequestId(approved)], ['honor.consent.updated', assertOpaqueRequestId(revoked)],
    ])
  })

  it('enforces session, CSRF, ownership, center scope, and optimistic versions', async () => {
    const alpha = await prisma.center.create({ data: { slug: 'honor-scope-alpha', name: 'Honor scope alpha' } })
    const beta = await prisma.center.create({ data: { slug: 'honor-scope-beta', name: 'Honor scope beta' } })
    const member = await formalMember('honor-scoped-member', alpha.id, '202608140003')
    const outsider = await formalMember('honor-outsider', beta.id, '202608140004')
    const betaAdmin = await createLoginAccount(prisma, 'honor-beta-admin', { adminLevel: 'ADMIN', adminCenterId: beta.id, studentId: '202608140005' })
    const memberHeaders = await login(member.account.username)
    const outsiderHeaders = await login(outsider.account.username)
    const betaHeaders = await login(betaAdmin.username)

    expect((await app.inject({ method: 'POST', url: '/api/v1/members/me/honors', payload: {} })).statusCode).toBe(401)
    expect((await app.inject({ method: 'POST', url: '/api/v1/members/me/honors', headers: { cookie: memberHeaders.cookie }, payload: {} })).statusCode).toBe(403)
    const created = await app.inject({ method: 'POST', url: '/api/v1/members/me/honors', headers: memberHeaders, payload: { expectedVersion: 0, title: 'Scoped Award', type: 'service', description: '', awardedAt: '2026-08-01', proofReference: '', publicConsent: true } })
    expect(created.statusCode, created.body).toBe(201)
    expect((await app.inject({ method: 'PATCH', url: `/api/v1/members/me/honors/${created.json().id}/consent`, headers: outsiderHeaders, payload: { expectedVersion: 1, publicConsent: false } })).statusCode).toBe(404)
    expect((await app.inject({ method: 'POST', url: `/api/v1/admin/honors/${created.json().id}/approve`, headers: memberHeaders, payload: { expectedVersion: 1 } })).statusCode).toBe(403)
    expect((await app.inject({ method: 'POST', url: `/api/v1/admin/honors/${created.json().id}/approve`, headers: betaHeaders, payload: { expectedVersion: 1 } })).statusCode).toBe(403)
    const stale = await app.inject({ method: 'PATCH', url: `/api/v1/members/me/honors/${created.json().id}/consent`, headers: memberHeaders, payload: { expectedVersion: 99, publicConsent: false } })
    expect(stale.statusCode).toBe(409)
  })

  it.each([
    ['is demoted after guards resolve', { adminLevel: 'MEMBER' as const, adminCenterId: null }],
    ['is moved to another center after guards resolve', { adminLevel: 'ADMIN' as const, adminCenterId: '__BETA__' }],
    ['is disabled after guards resolve', { status: 'DISABLED' as const }],
  ])('does not approve an honor when the administrator %s', async (_label, change) => {
    const alpha = await prisma.center.create({ data: { slug: `honor-live-alpha-${Math.random()}`, name: `Honor live alpha ${Math.random()}` } })
    const beta = await prisma.center.create({ data: { slug: `honor-live-beta-${Math.random()}`, name: `Honor live beta ${Math.random()}` } })
    const member = await formalMember(`honor-live-member-${Math.random()}`, alpha.id, `2026${Math.floor(Math.random() * 1e8).toString().padStart(8, '0')}`)
    const admin = await createLoginAccount(prisma, `honor-live-admin-${Math.random()}`, { adminLevel: 'ADMIN', adminCenterId: alpha.id, studentId: `2026${Math.floor(Math.random() * 1e8).toString().padStart(8, '0')}` })
    const headers = await login(admin.username, `honor-live-${Math.random()}`)
    const honor = await prisma.honor.create({ data: {
      publicId: `hon_live_${Math.random().toString(36).slice(2)}`, personId: member.person.id, centerId: alpha.id,
      title: 'Live authority honor', type: 'service', description: '', awardedAt: new Date('2026-08-01T00:00:00.000Z'), proofReference: '',
    } })
    const service = app.get(HonorsService)
    const approve = service.approve.bind(service)
    const resolvedChange = 'adminCenterId' in change && change.adminCenterId === '__BETA__' ? { ...change, adminCenterId: beta.id } : change
    const spy = vi.spyOn(service, 'approve').mockImplementationOnce(async (...args) => {
      await prisma.account.update({ where: { id: admin.id }, data: resolvedChange })
      return approve(...args)
    })

    const response = await app.inject({ method: 'POST', url: `/api/v1/admin/honors/${honor.id}/approve`, headers, payload: { expectedVersion: 1 } })
    spy.mockRestore()

    expect(response.statusCode, response.body).toBe(403)
    expect(await prisma.honor.findUniqueOrThrow({ where: { id: honor.id } })).toMatchObject({ status: 'PENDING', version: 1, reviewedByAccountId: null, reviewedAt: null })
    expect(await prisma.auditEvent.count({ where: { action: 'honor.approved', targetId: honor.id } })).toBe(0)
  })

  it('does not submit an honor after membership retirement wins the person lock', async () => {
    const center = await prisma.center.create({ data: { slug: `honor-retire-race-${Math.random()}`, name: `Honor retire race ${Math.random()}` } })
    const member = await formalMember(`honor-retire-member-${Math.random()}`, center.id, `2026${Math.floor(Math.random() * 1e8).toString().padStart(8, '0')}`)
    const headers = await login(member.account.username, `honor-retire-${Math.random()}`)
    let locked!: () => void
    let release!: () => void
    const lockedPromise = new Promise<void>((resolve) => { locked = resolve })
    const releasePromise = new Promise<void>((resolve) => { release = resolve })
    const retiring = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM people WHERE id = ${member.person.id}::uuid FOR UPDATE`
      await tx.centerMembership.update({ where: { personId: member.person.id }, data: { endedAt: new Date(), version: { increment: 1 } } })
      locked()
      await releasePromise
    })
    await lockedPromise
    const submitting = app.inject({ method: 'POST', url: '/api/v1/members/me/honors', headers, payload: {
      expectedVersion: 0, title: 'Retired race honor', type: 'service', description: '', awardedAt: '2026-08-01', proofReference: '', publicConsent: false,
    } })
    release()
    await retiring
    const response = await submitting

    expect(response.statusCode, response.body).toBe(403)
    expect(response.json().code).toBe('HONOR_MEMBER_REQUIRED')
    expect(await prisma.honor.count({ where: { personId: member.person.id } })).toBe(0)
    expect(await prisma.auditEvent.count({ where: { action: 'honor.submitted', actorAccountId: member.account.id } })).toBe(0)
  })

  it('uses the transferred center when transfer wins the person lock', async () => {
    const alpha = await prisma.center.create({ data: { slug: `honor-transfer-alpha-${Math.random()}`, name: `Honor transfer alpha ${Math.random()}` } })
    const beta = await prisma.center.create({ data: { slug: `honor-transfer-beta-${Math.random()}`, name: `Honor transfer beta ${Math.random()}` } })
    const member = await formalMember(`honor-transfer-member-${Math.random()}`, alpha.id, `2026${Math.floor(Math.random() * 1e8).toString().padStart(8, '0')}`)
    const headers = await login(member.account.username, `honor-transfer-${Math.random()}`)
    let locked!: () => void
    let release!: () => void
    const lockedPromise = new Promise<void>((resolve) => { locked = resolve })
    const releasePromise = new Promise<void>((resolve) => { release = resolve })
    const transferring = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM people WHERE id = ${member.person.id}::uuid FOR UPDATE`
      await tx.centerMembership.update({ where: { personId: member.person.id }, data: { centerId: beta.id, version: { increment: 1 } } })
      locked()
      await releasePromise
    })
    await lockedPromise
    const submitting = app.inject({ method: 'POST', url: '/api/v1/members/me/honors', headers, payload: {
      expectedVersion: 0, title: 'Transferred race honor', type: 'service', description: '', awardedAt: '2026-08-01', proofReference: '', publicConsent: false,
    } })
    release()
    await transferring
    const response = await submitting

    expect(response.statusCode, response.body).toBe(201)
    expect(response.json()).toMatchObject({ centerId: beta.id, status: 'pending', version: 1 })
    expect(await prisma.honor.count({ where: { personId: member.person.id, centerId: alpha.id } })).toBe(0)
    expect(await prisma.auditEvent.count({ where: { action: 'honor.submitted', actorAccountId: member.account.id } })).toBe(1)
  })

  it.each([
    [{ title: 'Valid', type: 'service', awardedAt: '2026-08-01T12:00:00.000Z' }, 'full ISO datetime'],
    [{ title: 'Valid', type: 'service', awardedAt: '2026-02-31' }, 'impossible calendar date'],
    [{ title: '   ', type: 'service', awardedAt: '2026-08-01' }, 'blank title'],
    [{ title: 'Valid', type: '   ', awardedAt: '2026-08-01' }, 'blank type'],
  ])('rejects %s with a stable validation error', async (override) => {
    const center = await prisma.center.create({ data: { slug: `honor-validation-${Math.random()}`, name: `Honor validation ${Math.random()}` } })
    const member = await formalMember(`honor-validation-${Math.random()}`, center.id, `2026${Math.floor(Math.random() * 1e8).toString().padStart(8, '0')}`)
    const headers = await login(member.account.username)
    const response = await app.inject({ method: 'POST', url: '/api/v1/members/me/honors', headers, payload: {
      expectedVersion: 0, title: 'Valid', type: 'service', description: '', awardedAt: '2026-08-01', proofReference: '', publicConsent: false, ...override,
    } })
    expect(response.statusCode).toBe(400)
    expect(response.json()).toMatchObject({ code: 'VALIDATION_FAILED', requestId: expect.any(String) })
    expect(await prisma.honor.count()).toBe(0)
  })

  it('enforces the bounded honor title, type, description, and proof reference lengths', async () => {
    const center = await prisma.center.create({ data: { slug: `honor-length-${Math.random()}`, name: 'Honor length limits' } })
    const member = await formalMember(`honor-length-${Math.random()}`, center.id, `2026${Math.floor(Math.random() * 1e8).toString().padStart(8, '0')}`)
    const headers = await login(member.account.username)
    const base = { expectedVersion: 0, title: 'Valid title', type: 'service', description: 'Valid description', awardedAt: '2026-08-01', proofReference: 'Valid proof', publicConsent: false }
    for (const override of [
      { title: 'x'.repeat(81) },
      { type: 'x'.repeat(41) },
      { description: 'x'.repeat(1001) },
      { proofReference: 'x'.repeat(1001) },
    ]) {
      const response = await app.inject({ method: 'POST', url: '/api/v1/members/me/honors', headers, payload: { ...base, ...override } })
      expect(response.statusCode, response.body).toBe(400)
      expect(response.json().code).toBe('VALIDATION_FAILED')
    }
    expect(await prisma.honor.count()).toBe(0)
  })
})

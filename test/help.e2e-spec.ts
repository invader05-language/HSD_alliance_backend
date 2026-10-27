import 'reflect-metadata'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.factory'
import { AuditService } from '../src/audit/audit.service'
import { resetDatabase } from './helpers/database'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'
import { assertOpaqueRequestId } from './helpers/request-id'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for Help HTTP tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target the hsd_test database')
process.env.NODE_ENV = 'test'
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin

describe('help HTTP API', () => {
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
    return { cookie: authCookies(response.headers['set-cookie']), origin: testOrigin, 'x-csrf-token': response.json().csrfToken as string, 'x-request-id': `help-${username}` }
  }

  const draft = { slug: 'account-login', title: 'Account login', summary: 'How to access a member account.', body: 'Ask the talent center to verify your identity.', expectedVersion: 0 }

  it('exposes an anonymous public Help collection containing published revisions only', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/public/help' })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ items: [] })
  })

  it('keeps drafts and unpublished revisions private while publishing immutable selected revisions', async () => {
    const owner = await createLoginAccount(prisma, 'help-owner', { adminLevel: 'OWNER', studentId: '2026005901' })
    const headers = await login(owner.username)
    const created = await app.inject({ method: 'POST', url: '/api/v1/admin/help', headers, payload: draft })
    expect(created.statusCode).toBe(201)
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/help/account-login' })).statusCode).toBe(404)

    const firstPublished = await app.inject({ method: 'POST', url: `/api/v1/admin/help/${created.json().id}/publish`, headers, payload: { expectedVersion: created.json().version, confirmed: true } })
    expect(firstPublished.statusCode).toBe(201)
    const firstPublic = await app.inject({ method: 'GET', url: '/api/v1/public/help/account-login' })
    expect(firstPublic.statusCode).toBe(200)
    expect(firstPublic.json()).toEqual({ slug: draft.slug, title: draft.title, summary: draft.summary, body: draft.body, publishedAt: expect.any(String) })
    const publicJson = JSON.stringify(firstPublic.json())
    expect(publicJson).not.toContain(created.json().id)
    expect(publicJson).not.toContain(owner.id)
    expect(publicJson).not.toMatch(/revision|version|author|audit|internal|createdBy|working/i)

    const edited = await app.inject({ method: 'PATCH', url: `/api/v1/admin/help/${created.json().id}/draft`, headers, payload: { expectedVersion: firstPublished.json().version, title: 'Updated private draft', summary: 'Not public yet.', body: 'Unpublished instructions.' } })
    expect(edited.statusCode).toBe(200)
    expect(edited.json()).toMatchObject({ status: 'draft', workingRevision: { revisionNumber: 2, title: 'Updated private draft' } })
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/help/account-login' })).json().title).toBe(draft.title)

    const stale = await app.inject({ method: 'POST', url: `/api/v1/admin/help/${created.json().id}/publish`, headers, payload: { expectedVersion: firstPublished.json().version, confirmed: true } })
    expect(stale.statusCode).toBe(409)
    expect(stale.json().code).toBe('HELP_VERSION_CONFLICT')
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/help/account-login' })).json().title).toBe(draft.title)

    const secondPublished = await app.inject({ method: 'POST', url: `/api/v1/admin/help/${created.json().id}/publish`, headers, payload: { expectedVersion: edited.json().version, confirmed: true } })
    expect(secondPublished.statusCode).toBe(201)
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/help/account-login' })).json()).toMatchObject({ title: 'Updated private draft', body: 'Unpublished instructions.' })
    expect(await prisma.helpRevision.count({ where: { documentId: created.json().id } })).toBe(2)
  })

  it('rejects missing session, CSRF, ordinary members, and administrators without global portal capability', async () => {
    const center = await prisma.center.create({ data: { slug: 'help-center-scope', name: 'Help center scope' } })
    const member = await createLoginAccount(prisma, 'help-member', { studentId: '2026005902' })
    const admin = await createLoginAccount(prisma, 'help-center-admin', { adminLevel: 'ADMIN', adminCenterId: center.id, studentId: '2026005903' })
    const owner = await createLoginAccount(prisma, 'help-csrf-owner', { adminLevel: 'OWNER', studentId: '2026005904' })
    const memberHeaders = await login(member.username)
    const adminHeaders = await login(admin.username)
    const ownerHeaders = await login(owner.username)

    expect((await app.inject({ method: 'POST', url: '/api/v1/admin/help', payload: draft })).statusCode).toBe(401)
    expect((await app.inject({ method: 'POST', url: '/api/v1/admin/help', headers: { cookie: ownerHeaders.cookie, origin: ownerHeaders.origin }, payload: draft })).statusCode).toBe(403)
    for (const headers of [memberHeaders, adminHeaders]) {
      const response = await app.inject({ method: 'POST', url: '/api/v1/admin/help', headers, payload: draft })
      expect(response.statusCode).toBe(403)
    }
    expect(await prisma.helpDocument.count()).toBe(0)
  })

  it('lists only published Help snapshots and never exposes an unpublished slug', async () => {
    const owner = await createLoginAccount(prisma, 'help-list-owner', { adminLevel: 'OWNER', studentId: '2026005905' })
    const headers = await login(owner.username)
    const published = await app.inject({ method: 'POST', url: '/api/v1/admin/help', headers, payload: draft })
    const hidden = await app.inject({ method: 'POST', url: '/api/v1/admin/help', headers, payload: { ...draft, slug: 'hidden-help', title: 'Hidden draft' } })
    await app.inject({ method: 'POST', url: `/api/v1/admin/help/${published.json().id}/publish`, headers, payload: { expectedVersion: published.json().version, confirmed: true } })

    const list = await app.inject({ method: 'GET', url: '/api/v1/public/help' })
    expect(list.statusCode).toBe(200)
    expect(list.json()).toEqual({ items: [{ slug: draft.slug, title: draft.title, summary: draft.summary, body: draft.body, publishedAt: expect.any(String) }] })
    expect(JSON.stringify(list.json())).not.toContain(hidden.json().id)
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/help/hidden-help' })).statusCode).toBe(404)
  })

  it('rejects whitespace-only Help content before it can become a public revision', async () => {
    const owner = await createLoginAccount(prisma, 'help-validation-owner', { adminLevel: 'OWNER', studentId: '2026005906' })
    const headers = await login(owner.username)
    const response = await app.inject({ method: 'POST', url: '/api/v1/admin/help', headers, payload: { ...draft, title: '   ' } })
    expect(response.statusCode).toBe(400)
    expect(response.json().code).toBe('VALIDATION_FAILED')
    expect(await prisma.helpDocument.count()).toBe(0)
  })

  it('keeps the last public revision unchanged when confirmation is false or audit recording fails', async () => {
    const owner = await createLoginAccount(prisma, 'help-rollback-owner', { adminLevel: 'OWNER', studentId: '2026005907' })
    const headers = await login(owner.username)
    const created = await app.inject({ method: 'POST', url: '/api/v1/admin/help', headers, payload: draft })
    const first = await app.inject({ method: 'POST', url: `/api/v1/admin/help/${created.json().id}/publish`, headers, payload: { expectedVersion: created.json().version, confirmed: true } })
    const edited = await app.inject({ method: 'PATCH', url: `/api/v1/admin/help/${created.json().id}/draft`, headers, payload: { expectedVersion: first.json().version, title: 'Rollback draft' } })
    const before = await prisma.helpDocument.findUniqueOrThrow({ where: { id: created.json().id } })
    const publicBefore = (await app.inject({ method: 'GET', url: '/api/v1/public/help/account-login' })).json()
    const auditBefore = await prisma.auditEvent.count({ where: { targetType: 'HelpDocument', targetId: created.json().id } })

    const unconfirmed = await app.inject({ method: 'POST', url: `/api/v1/admin/help/${created.json().id}/publish`, headers, payload: { expectedVersion: edited.json().version, confirmed: false } })
    expect(unconfirmed.statusCode).toBe(422)
    expect(await prisma.helpDocument.findUniqueOrThrow({ where: { id: created.json().id } })).toMatchObject({ publishedRevisionId: before.publishedRevisionId, version: before.version })
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/help/account-login' })).json()).toEqual(publicBefore)
    expect(await prisma.auditEvent.count({ where: { targetType: 'HelpDocument', targetId: created.json().id } })).toBe(auditBefore)

    const audit = app.get(AuditService)
    const record = vi.spyOn(audit, 'record').mockRejectedValueOnce(new Error('AUDIT_UNAVAILABLE'))
    let failed
    try {
      failed = await app.inject({ method: 'POST', url: `/api/v1/admin/help/${created.json().id}/publish`, headers, payload: { expectedVersion: edited.json().version, confirmed: true } })
    } finally {
      record.mockRestore()
    }
    expect(failed.statusCode).toBe(500)
    expect(await prisma.helpDocument.findUniqueOrThrow({ where: { id: created.json().id } })).toMatchObject({ publishedRevisionId: before.publishedRevisionId, version: before.version })
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/help/account-login' })).json()).toEqual(publicBefore)
    expect(await prisma.auditEvent.count({ where: { targetType: 'HelpDocument', targetId: created.json().id } })).toBe(auditBefore)
  })

  it('audits create, update, and publish mutations with their request ID', async () => {
    const owner = await createLoginAccount(prisma, 'help-audit-owner', { adminLevel: 'OWNER', studentId: '2026005908' })
    const headers = await login(owner.username)
    const created = await app.inject({ method: 'POST', url: '/api/v1/admin/help', headers, payload: draft })
    const edited = await app.inject({ method: 'PATCH', url: `/api/v1/admin/help/${created.json().id}/draft`, headers, payload: { expectedVersion: created.json().version, title: 'Audited draft' } })
    const published = await app.inject({ method: 'POST', url: `/api/v1/admin/help/${created.json().id}/publish`, headers, payload: { expectedVersion: edited.json().version, confirmed: true } })
    const events = await prisma.auditEvent.findMany({ where: { targetType: 'HelpDocument', targetId: created.json().id }, orderBy: { createdAt: 'asc' } })
    expect(events.map((event) => [event.action, event.requestId])).toEqual([
      ['help.draft.created', assertOpaqueRequestId(created)],
      ['help.draft.updated', assertOpaqueRequestId(edited)],
      ['help.published', assertOpaqueRequestId(published)],
    ])
  })
})

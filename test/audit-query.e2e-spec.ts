import 'reflect-metadata'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.factory'
import { PrismaService } from '../src/prisma/prisma.service'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'
import { resetDatabase } from './helpers/database'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl || new URL(testDatabaseUrl).pathname !== '/hsd_test') {
  throw new Error('TEST_DATABASE_URL must target hsd_test')
}
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin

type JsonScalar = string | number | boolean | null
type SafeSnapshot = Record<string, JsonScalar | JsonScalar[]>

function expectExactSafeSnapshot(actual: unknown, expected: SafeSnapshot | null): void {
  expect(actual).toEqual(expected)
  if (expected === null) return
  expect(actual).not.toBeNull()
  expect(Array.isArray(actual)).toBe(false)
  const record = actual as Record<string, unknown>
  expect(Object.keys(record).sort()).toEqual(Object.keys(expected).sort())
  for (const [key, value] of Object.entries(record)) {
    const values = Array.isArray(value) ? value : [value]
    for (const [index, scalar] of values.entries()) {
      expect(
        scalar === null || ['string', 'number', 'boolean'].includes(typeof scalar),
        `${key}[${index}] must be a JSON scalar`,
      ).toBe(true)
    }
  }
}

function expectNoForbiddenAuditData(
  value: unknown,
  forbiddenKeys: ReadonlySet<string>,
  forbiddenValues: ReadonlySet<unknown>,
  path = '$',
): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => expectNoForbiddenAuditData(item, forbiddenKeys, forbiddenValues, `${path}[${index}]`))
    return
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      expect(forbiddenKeys.has(key), `${path}.${key} must not be returned`).toBe(false)
      expectNoForbiddenAuditData(item, forbiddenKeys, forbiddenValues, `${path}.${key}`)
    }
    return
  }
  expect(forbiddenValues.has(value), `${path} contains a forbidden audit value`).toBe(false)
}

describe('safe audit event query', () => {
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
    return { cookie: authCookies(response.headers['set-cookie']) }
  }

  async function ownerHeaders(username = `audit-owner-${Date.now()}`) {
    const owner = await createLoginAccount(prisma, username, { adminLevel: 'OWNER' })
    return { owner, headers: await login(owner.username) }
  }

  it('returns the owner audit page without requiring CSRF', async () => {
    const owner = await createLoginAccount(prisma, 'audit-owner', { adminLevel: 'OWNER' })
    const event = await prisma.auditEvent.create({
      data: {
        actorType: 'ACCOUNT',
        actorAccountId: owner.id,
        action: 'account.enabled',
        targetType: 'account',
        targetId: owner.id,
        before: { status: 'DISABLED' },
        after: { status: 'ENABLED' },
        requestId: 'must-not-leak',
      },
    })

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/audit-events',
      headers: await login(owner.username),
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({
      page: 1,
      pageSize: 20,
      total: 1,
      items: [{
        id: event.id,
        actor: {
          type: 'account',
          accountId: owner.id,
          username: owner.username,
          displayName: owner.person.name,
        },
        action: 'account.enabled',
        target: { type: 'account', id: owner.id },
        before: { status: 'DISABLED' },
        after: { status: 'ENABLED' },
        reason: null,
        createdAt: event.createdAt.toISOString(),
      }],
    })
  })

  it('denies anonymous and non-owner sessions and rechecks a downgraded live owner', async () => {
    const center = await prisma.center.create({ data: { slug: 'audit-center', name: 'Audit Center' } })
    const owner = await createLoginAccount(prisma, 'audit-live-owner', { adminLevel: 'OWNER' })
    const admin = await createLoginAccount(prisma, 'audit-admin', { adminLevel: 'ADMIN', adminCenterId: center.id })
    const unscopedAdmin = await createLoginAccount(prisma, 'audit-unscoped-admin', { adminLevel: 'ADMIN' })
    const member = await createLoginAccount(prisma, 'audit-member')
    const restrictedOwner = await createLoginAccount(prisma, 'audit-restricted-owner', {
      adminLevel: 'OWNER', mustChangePassword: true,
    })
    const ownerCookie = await login(owner.username)

    expect((await app.inject({ method: 'GET', url: '/api/v1/admin/audit-events' })).statusCode).toBe(401)
    for (const actor of [admin, unscopedAdmin, member]) {
      expect((await app.inject({ method: 'GET', url: '/api/v1/admin/audit-events', headers: await login(actor.username) })).statusCode).toBe(403)
    }
    expect((await app.inject({
      method: 'GET', url: '/api/v1/admin/audit-events', headers: await login(restrictedOwner.username),
    })).statusCode).toBe(403)

    await prisma.account.update({ where: { id: owner.id }, data: { adminLevel: 'MEMBER' } })
    const downgraded = await app.inject({ method: 'GET', url: '/api/v1/admin/audit-events', headers: ownerCookie })
    expect(downgraded.statusCode).toBe(403)
  })

  it('rejects conflicting filters, invalid page bounds, and invalid time windows', async () => {
    const { headers } = await ownerHeaders('audit-validation-owner')
    const cases: Array<[string, number, string]> = [
      ['?action=account.enabled&actionPrefix=account.', 422, 'AUDIT_FILTER_CONFLICT'],
      ['?page=0', 400, 'VALIDATION_FAILED'],
      ['?pageSize=0', 400, 'VALIDATION_FAILED'],
      ['?pageSize=101', 400, 'VALIDATION_FAILED'],
      ['?from=2026-01-01', 400, 'VALIDATION_FAILED'],
      ['?from=2026-13-01T00%3A00%3A00.000Z', 400, 'VALIDATION_FAILED'],
      ['?from=2026-02-01T00%3A00%3A00.000Z&to=2026-01-01T00%3A00%3A00.000Z', 422, 'AUDIT_TIME_RANGE_INVALID'],
      ['?from=2025-01-01T00%3A00%3A00.000Z&to=2025-07-01T00%3A00%3A00.001Z', 422, 'AUDIT_TIME_RANGE_TOO_LARGE'],
    ]
    for (const [query, status, code] of cases) {
      const response = await app.inject({ method: 'GET', url: `/api/v1/admin/audit-events${query}`, headers })
      expect(response.statusCode, query).toBe(status)
      expect(response.json(), query).toMatchObject({ code })
    }
  })

  it('applies every exact filter and excludes rows outside the default 30-day window', async () => {
    const { owner, headers } = await ownerHeaders('audit-filter-owner')
    const other = await createLoginAccount(prisma, 'audit-filter-other')
    const now = new Date()
    const matching = await prisma.auditEvent.create({
      data: {
        actorType: 'ACCOUNT', actorAccountId: owner.id, action: 'content.published',
        targetType: 'ContentDocument', targetId: 'content-one', requestId: 'filter-match',
        createdAt: new Date(now.getTime() - 60_000),
      },
    })
    await prisma.auditEvent.createMany({ data: [
      {
        actorType: 'ACCOUNT', actorAccountId: other.id, action: 'content.offline',
        targetType: 'Resource', targetId: 'content-two', requestId: 'other',
        createdAt: new Date(now.getTime() - 120_000),
      },
      {
        actorType: 'ACCOUNT', actorAccountId: owner.id, action: 'content.published',
        targetType: 'ContentDocument', targetId: 'content-one', requestId: 'too-old',
        createdAt: new Date(now.getTime() - 31 * 24 * 60 * 60 * 1_000),
      },
    ] })

    const cases = [
      `action=${encodeURIComponent('content.published')}`,
      `actionPrefix=${encodeURIComponent('content.pub')}`,
      'targetType=ContentDocument',
      'targetId=content-one',
      `actorAccountId=${owner.id}`,
    ]
    for (const query of cases) {
      const response = await app.inject({ method: 'GET', url: `/api/v1/admin/audit-events?${query}`, headers })
      expect(response.statusCode, query).toBe(200)
      expect(response.json().items.map((item: { id: string }) => item.id), query).toEqual([matching.id])
    }
  })

  it('uses inclusive explicit bounds, descending stable pagination, and empty pages', async () => {
    const { headers } = await ownerHeaders('audit-pagination-owner')
    const createdAt = new Date('2026-08-01T12:00:00.000Z')
    const ids = [
      '10000000-0000-4000-8000-000000000001',
      '10000000-0000-4000-8000-000000000002',
      '10000000-0000-4000-8000-000000000003',
    ]
    await prisma.auditEvent.createMany({ data: ids.map((id) => ({
      id, actorType: 'SYSTEM', action: 'qa.event', targetType: 'qa_fixture',
      targetId: id, requestId: `pagination-${id}`, createdAt,
    })) })
    const bounds = `from=${encodeURIComponent(createdAt.toISOString())}&to=${encodeURIComponent(createdAt.toISOString())}`
    const first = await app.inject({ method: 'GET', url: `/api/v1/admin/audit-events?${bounds}&pageSize=2`, headers })
    const second = await app.inject({ method: 'GET', url: `/api/v1/admin/audit-events?${bounds}&pageSize=2&page=2`, headers })
    const empty = await app.inject({ method: 'GET', url: `/api/v1/admin/audit-events?${bounds}&pageSize=2&page=3`, headers })

    expect(first.json()).toMatchObject({ page: 1, pageSize: 2, total: 3 })
    expect(first.json().items.map((item: { id: string }) => item.id)).toEqual([ids[2], ids[1]])
    expect(second.json().items.map((item: { id: string }) => item.id)).toEqual([ids[0]])
    expect(empty.json()).toMatchObject({ page: 3, pageSize: 2, total: 3, items: [] })
  })

  it('bulk maps account, orphan, and system actors without exposing hostile JSON', async () => {
    const { owner, headers } = await ownerHeaders('audit-privacy-owner')
    const orphanId = '20000000-0000-4000-8000-000000000001'
    const createdAt = new Date()
    const hostile = {
      status: 'ENABLED', version: 7, adminLevel: 'OWNER', adminCenterId: null,
      contact: 'secret-contact', bio: 'secret-bio', biography: 'secret-biography',
      applicant: 'secret-applicant', profile: 'secret-profile', requestId: 'secret-request',
      ip: '127.0.0.1', ipHash: 'secret-ip-hash', userAgent: 'secret-agent', session: 'secret-session',
      token: 'secret-token', passwordHash: 'secret-password', checksum: 'secret-checksum',
      objectKey: 'secret-object', storageKey: 'secret-storage', presignedHeaders: ['secret-header'],
      nested: { status: 'nested-secret' }, scalarArray: ['allowed-shape-but-key-denied', 1, null],
      objectArray: [{ status: 'nested-secret' }],
    }
    const rows = await Promise.all([
      prisma.auditEvent.create({ data: {
        actorType: 'ACCOUNT', actorAccountId: owner.id, action: 'account.updated', targetType: 'account',
        targetId: owner.id, before: hostile, after: { ...hostile, status: 'DISABLED' }, reason: 'authorized reason',
        requestId: 'column-secret', createdAt,
      } }),
      prisma.auditEvent.create({ data: {
        actorType: 'ACCOUNT', actorAccountId: orphanId, action: 'account.orphaned', targetType: 'Person',
        targetId: orphanId, before: hostile, after: ['not-an-object'], requestId: 'orphan-secret', createdAt,
      } }),
      prisma.auditEvent.create({ data: {
        actorType: 'SYSTEM', action: 'system.event', targetType: 'qa_fixture', targetId: 'system',
        before: hostile, requestId: 'system-secret', createdAt,
      } }),
    ])
    const appPrisma = app.get(PrismaService)
    const actorLookup = vi.spyOn(appPrisma.account, 'findMany')

    const response = await app.inject({ method: 'GET', url: '/api/v1/admin/audit-events', headers })

    expect(response.statusCode).toBe(200)
    const byId = new Map(response.json().items.map((item: { id: string }) => [item.id, item]))
    expect(byId.get(rows[0].id)).toEqual({
      id: rows[0].id,
      actor: { type: 'account', accountId: owner.id, username: owner.username, displayName: owner.person.name },
      action: 'account.updated',
      target: { type: 'account', id: owner.id },
      before: { status: 'ENABLED', version: 7, adminLevel: 'OWNER', adminCenterId: null },
      after: { status: 'DISABLED', version: 7, adminLevel: 'OWNER', adminCenterId: null },
      reason: 'authorized reason',
      createdAt: rows[0].createdAt.toISOString(),
    })
    expect(byId.get(rows[1].id)).toEqual({
      id: rows[1].id,
      actor: { type: 'account', accountId: orphanId, username: null, displayName: 'Unknown account' },
      action: 'account.orphaned',
      target: { type: 'Person', id: orphanId },
      before: {}, after: {},
      reason: null,
      createdAt: rows[1].createdAt.toISOString(),
    })
    expect(byId.get(rows[2].id)).toEqual({
      id: rows[2].id,
      actor: { type: 'system', accountId: null, username: null, displayName: 'System' },
      action: 'system.event',
      target: { type: 'qa_fixture', id: 'system' },
      before: {}, after: null,
      reason: null,
      createdAt: rows[2].createdAt.toISOString(),
    })
    expectExactSafeSnapshot((byId.get(rows[0].id) as { before: unknown }).before, {
      status: 'ENABLED', version: 7, adminLevel: 'OWNER', adminCenterId: null,
    })
    expectExactSafeSnapshot((byId.get(rows[0].id) as { after: unknown }).after, {
      status: 'DISABLED', version: 7, adminLevel: 'OWNER', adminCenterId: null,
    })
    expectExactSafeSnapshot((byId.get(rows[1].id) as { before: unknown }).before, {})
    expectExactSafeSnapshot((byId.get(rows[1].id) as { after: unknown }).after, {})
    expectExactSafeSnapshot((byId.get(rows[2].id) as { before: unknown }).before, {})
    expectExactSafeSnapshot((byId.get(rows[2].id) as { after: unknown }).after, null)
    expect(actorLookup).toHaveBeenCalledTimes(1)
    expectNoForbiddenAuditData(
      response.json(),
      new Set([
        'contact', 'bio', 'biography', 'applicant', 'profile', 'requestId', 'ip', 'ipHash', 'userAgent',
        'session', 'token', 'passwordHash', 'checksum', 'objectKey', 'storageKey', 'presignedHeaders',
        'nested', 'scalarArray', 'objectArray',
      ]),
      new Set([
        'secret-contact', 'secret-bio', 'secret-biography', 'secret-applicant', 'secret-profile',
        'secret-request', '127.0.0.1', 'secret-ip-hash', 'secret-agent', 'secret-session', 'secret-token',
        'secret-password', 'secret-checksum', 'secret-object', 'secret-storage', 'secret-header',
        'nested-secret', 'allowed-shape-but-key-denied', 'column-secret', 'orphan-secret', 'system-secret',
      ]),
    )
    actorLookup.mockRestore()
  })

  it('keeps allowed scalar arrays but drops nested and object-array values', async () => {
    const { headers } = await ownerHeaders('audit-array-owner')
    await prisma.auditEvent.create({ data: {
      actorType: 'SYSTEM', action: 'recruitment.batch.updated', targetType: 'RecruitmentBatch', targetId: 'batch-id',
      before: {
        openCenterIds: ['center-1', null, 2, true],
        responsibleAccountIds: [{ id: 'must-drop' }],
        name: { nested: 'must-drop' },
        version: 2,
      },
      requestId: 'array-shape',
    } })

    const response = await app.inject({ method: 'GET', url: '/api/v1/admin/audit-events', headers })

    expectExactSafeSnapshot(response.json().items[0].before, {
      openCenterIds: ['center-1', null, 2, true], version: 2,
    })
    expectExactSafeSnapshot(response.json().items[0].after, null)
    expectNoForbiddenAuditData(
      response.json().items[0].before,
      new Set(['responsibleAccountIds', 'name']),
      new Set(['must-drop']),
    )
  })
})

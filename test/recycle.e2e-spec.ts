import 'reflect-metadata'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.factory'
import { AuditService } from '../src/audit/audit.service'
import { RecycleService } from '../src/recycle/recycle.service'
import { resetDatabase } from './helpers/database'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for Recycle HTTP tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target the hsd_test database')
process.env.NODE_ENV = 'test'
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin

describe('recycle HTTP API', () => {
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

  async function login(username: string, requestId = `recycle-${username}`) {
    const response = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: username, password: 'safe-password' } })
    expect(response.statusCode).toBe(201)
    return { cookie: authCookies(response.headers['set-cookie']), origin: testOrigin, 'x-csrf-token': response.json().csrfToken as string, 'x-request-id': requestId }
  }

  async function seedHonor(centerId: string, suffix: string) {
    const account = await createLoginAccount(prisma, `recycle-member-${suffix}`, { studentId: `20260815${suffix.padStart(4, '0')}` })
    await prisma.person.update({ where: { id: account.personId }, data: { status: 'FORMAL_MEMBER' } })
    await prisma.centerMembership.create({ data: { personId: account.personId, centerId, source: 'DIRECT_ENTRY' } })
    return prisma.honor.create({ data: {
      publicId: `hon_recycle_${suffix}`, personId: account.personId, centerId, title: `Recoverable honor ${suffix}`,
      type: 'service', description: 'Safe lifecycle fixture', awardedAt: new Date('2026-08-01T00:00:00.000Z'), proofReference: '',
    } })
  }

  it('rejects anonymous recycle-bin listing with authentication instead of exposing a missing route', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/admin/recycle-bin' })
    expect(response.statusCode).toBe(401)
  })

  it('rejects ordinary members and lists only the administrator center while owners see every center', async () => {
    const alpha = await prisma.center.create({ data: { slug: 'recycle-alpha', name: 'Recycle alpha' } })
    const beta = await prisma.center.create({ data: { slug: 'recycle-beta', name: 'Recycle beta' } })
    const alphaHonor = await seedHonor(alpha.id, '1001')
    const betaHonor = await seedHonor(beta.id, '1002')
    const member = await createLoginAccount(prisma, 'recycle-ordinary', { studentId: '202608159001' })
    const alphaAdmin = await createLoginAccount(prisma, 'recycle-alpha-admin', { adminLevel: 'ADMIN', adminCenterId: alpha.id, studentId: '202608159002' })
    const owner = await createLoginAccount(prisma, 'recycle-owner-list', { adminLevel: 'OWNER', studentId: '202608159003' })
    const alphaHeaders = await login(alphaAdmin.username)
    const ownerHeaders = await login(owner.username)

    for (const honor of [alphaHonor, betaHonor]) {
      const headers = honor.centerId === alpha.id ? alphaHeaders : ownerHeaders
      const deleted = await app.inject({ method: 'POST', url: `/api/v1/admin/recycle-bin/honors/${honor.publicId}`, headers, payload: { expectedVersion: 1 } })
      expect(deleted.statusCode, deleted.body).toBe(201)
    }

    expect((await app.inject({ method: 'GET', url: '/api/v1/admin/recycle-bin', headers: await login(member.username) })).statusCode).toBe(403)
    const scoped = await app.inject({ method: 'GET', url: '/api/v1/admin/recycle-bin', headers: alphaHeaders })
    expect(scoped.statusCode, scoped.body).toBe(200)
    expect(scoped.json().items.map((item: { id: string }) => item.id)).toEqual([alphaHonor.publicId])
    expect(JSON.stringify(scoped.json())).not.toContain(alphaHonor.id)
    expect(JSON.stringify(scoped.json())).not.toMatch(/personId|audit|proofReference/i)

    const global = await app.inject({ method: 'GET', url: '/api/v1/admin/recycle-bin', headers: ownerHeaders })
    expect(global.json().items.map((item: { id: string }) => item.id).sort()).toEqual([alphaHonor.publicId, betaHonor.publicId].sort())

    const crossCenter = await app.inject({ method: 'POST', url: `/api/v1/admin/recycle-bin/honors/${betaHonor.publicId}/restore`, headers: alphaHeaders, payload: { expectedVersion: 2 } })
    expect(crossCenter.statusCode).toBe(403)
  })

  it('soft deletes and restores within retention only when the original center relationship remains valid', async () => {
    const center = await prisma.center.create({ data: { slug: 'recycle-lifecycle', name: 'Recycle lifecycle' } })
    const admin = await createLoginAccount(prisma, 'recycle-lifecycle-admin', { adminLevel: 'ADMIN', adminCenterId: center.id, studentId: '202608159004' })
    const headers = await login(admin.username, 'recycle-lifecycle-1')
    const restorable = await seedHonor(center.id, '1003')
    const invalid = await seedHonor(center.id, '1004')
    const expired = await seedHonor(center.id, '1005')

    for (const honor of [restorable, invalid, expired]) {
      expect((await app.inject({ method: 'POST', url: `/api/v1/admin/recycle-bin/honors/${honor.publicId}`, headers, payload: { expectedVersion: 1 } })).statusCode).toBe(201)
    }
    const deletedMine = await prisma.honor.findUniqueOrThrow({ where: { id: restorable.id } })
    expect(deletedMine).toMatchObject({ version: 2, deletedAt: expect.any(Date), deletedByAccountId: admin.id })

    const restored = await app.inject({ method: 'POST', url: `/api/v1/admin/recycle-bin/honors/${restorable.publicId}/restore`, headers, payload: { expectedVersion: 2 } })
    expect(restored.statusCode, restored.body).toBe(200)
    expect(restored.json()).toMatchObject({ id: restorable.publicId, version: 3 })
    expect(await prisma.honor.findUniqueOrThrow({ where: { id: restorable.id } })).toMatchObject({ deletedAt: null, deletedByAccountId: null, version: 3 })

    await prisma.centerMembership.update({ where: { personId: invalid.personId }, data: { endedAt: new Date() } })
    const eligibility = await app.inject({ method: 'GET', url: '/api/v1/admin/recycle-bin', headers })
    expect(eligibility.json().items.find((item: { id: string }) => item.id === invalid.publicId)).toMatchObject({ restoreEligible: false })
    const invalidRestore = await app.inject({ method: 'POST', url: `/api/v1/admin/recycle-bin/honors/${invalid.publicId}/restore`, headers, payload: { expectedVersion: 2 } })
    expect(invalidRestore.statusCode).toBe(409)
    expect(invalidRestore.json().code).toBe('RECYCLE_ASSOCIATION_INVALID')

    await prisma.$executeRaw`UPDATE "honors" SET "deleted_at" = NOW() - INTERVAL '31 days' WHERE "id" = ${expired.id}::uuid`
    const expiredRestore = await app.inject({ method: 'POST', url: `/api/v1/admin/recycle-bin/honors/${expired.publicId}/restore`, headers, payload: { expectedVersion: 2 } })
    expect(expiredRestore.statusCode).toBe(409)
    expect(expiredRestore.json().code).toBe('RECYCLE_RETENTION_EXPIRED')
  })

  it('returns nullable deletion dates after restore instead of invalid empty timestamps', async () => {
    const center = await prisma.center.create({ data: { slug: 'recycle-nullable', name: 'Recycle nullable' } })
    const admin = await createLoginAccount(prisma, 'recycle-nullable-admin', { adminLevel: 'ADMIN', adminCenterId: center.id, studentId: '202608159011' })
    const honor = await seedHonor(center.id, '1009')
    const headers = await login(admin.username)
    await app.inject({ method: 'POST', url: `/api/v1/admin/recycle-bin/honors/${honor.publicId}`, headers, payload: { expectedVersion: 1 } })
    const restored = await app.inject({ method: 'POST', url: `/api/v1/admin/recycle-bin/honors/${honor.publicId}/restore`, headers, payload: { expectedVersion: 2 } })
    expect(restored.statusCode, restored.body).toBe(200)
    expect(restored.json()).toMatchObject({ id: honor.publicId, deletedAt: null, retentionEndsAt: null, restoreEligible: false, version: 3 })
  })

  it('keeps the honor deleted when membership retirement wins a deterministic restore race', async () => {
    const center = await prisma.center.create({ data: { slug: 'recycle-retire-race', name: 'Recycle retire race' } })
    const admin = await createLoginAccount(prisma, 'recycle-retire-race-admin', { adminLevel: 'ADMIN', adminCenterId: center.id, studentId: '202608159014' })
    const honor = await seedHonor(center.id, '1013')
    const headers = await login(admin.username)
    await app.inject({ method: 'POST', url: `/api/v1/admin/recycle-bin/honors/${honor.publicId}`, headers, payload: { expectedVersion: 1 } })

    const service = app.get(RecycleService) as RecycleService & { lockTargetPersonThenHonor: (...args: any[]) => Promise<void> }
    const original = service.lockTargetPersonThenHonor.bind(service)
    let entered!: () => void
    let release!: () => void
    const enteredPromise = new Promise<void>((resolve) => { entered = resolve })
    const releasePromise = new Promise<void>((resolve) => { release = resolve })
    const hook = vi.spyOn(service, 'lockTargetPersonThenHonor' as never).mockImplementationOnce(async (...args: any[]) => {
      entered()
      await releasePromise
      return original(...args)
    })
    const restoring = app.inject({ method: 'POST', url: `/api/v1/admin/recycle-bin/honors/${honor.publicId}/restore`, headers, payload: { expectedVersion: 2 } })
    await enteredPromise
    await prisma.centerMembership.update({ where: { personId: honor.personId }, data: { endedAt: new Date(), version: { increment: 1 } } })
    release()
    const response = await restoring.finally(() => hook.mockRestore())
    expect(response.statusCode).toBe(409)
    expect(response.json().code).toBe('RECYCLE_ASSOCIATION_INVALID')
    expect(await prisma.honor.findUniqueOrThrow({ where: { id: honor.id } })).toMatchObject({ deletedAt: expect.any(Date), version: 2 })
  })

  it('revalidates live actor authorization inside every mutation transaction after guards resolve', async () => {
    const alpha = await prisma.center.create({ data: { slug: 'recycle-live-alpha', name: 'Recycle live alpha' } })
    const beta = await prisma.center.create({ data: { slug: 'recycle-live-beta', name: 'Recycle live beta' } })
    const service = app.get(RecycleService)

    const owner = await createLoginAccount(prisma, 'recycle-live-owner', { adminLevel: 'OWNER', studentId: '202608159012' })
    const purgeHonor = await seedHonor(alpha.id, '1010')
    const ownerHeaders = await login(owner.username, 'recycle-live-owner-request')
    await app.inject({ method: 'POST', url: `/api/v1/admin/recycle-bin/honors/${purgeHonor.publicId}`, headers: ownerHeaders, payload: { expectedVersion: 1 } })
    const hardDelete = service.hardDelete.bind(service)
    const purgeSpy = vi.spyOn(service, 'hardDelete').mockImplementationOnce(async (...args) => {
      await prisma.account.update({ where: { id: owner.id }, data: { adminLevel: 'MEMBER' } })
      return hardDelete(...args)
    })
    const downgraded = await app.inject({ method: 'DELETE', url: `/api/v1/admin/recycle-bin/honors/${purgeHonor.publicId}`, headers: ownerHeaders, payload: { expectedVersion: 2, confirmed: true } })
    purgeSpy.mockRestore()
    expect(downgraded.statusCode).toBe(403)
    expect(await prisma.honor.findUnique({ where: { id: purgeHonor.id } })).not.toBeNull()
    expect(await prisma.auditEvent.count({ where: { action: 'recycle.honor.hard_deleted', targetId: purgeHonor.id } })).toBe(0)

    await prisma.account.update({ where: { id: owner.id }, data: { adminLevel: 'OWNER' } })
    const disabledHonor = await seedHonor(alpha.id, '1013')
    await app.inject({ method: 'POST', url: `/api/v1/admin/recycle-bin/honors/${disabledHonor.publicId}`, headers: ownerHeaders, payload: { expectedVersion: 1 } })
    const disabledPurgeSpy = vi.spyOn(service, 'hardDelete').mockImplementationOnce(async (...args) => {
      await prisma.account.update({ where: { id: owner.id }, data: { status: 'DISABLED' } })
      return hardDelete(...args)
    })
    const disabled = await app.inject({ method: 'DELETE', url: `/api/v1/admin/recycle-bin/honors/${disabledHonor.publicId}`, headers: ownerHeaders, payload: { expectedVersion: 2, confirmed: true } })
    disabledPurgeSpy.mockRestore()
    expect(disabled.statusCode).toBe(403)
    expect(await prisma.honor.findUnique({ where: { id: disabledHonor.id } })).not.toBeNull()
    expect(await prisma.auditEvent.count({ where: { action: 'recycle.honor.hard_deleted', targetId: disabledHonor.id } })).toBe(0)

    const admin = await createLoginAccount(prisma, 'recycle-live-admin', { adminLevel: 'ADMIN', adminCenterId: alpha.id, studentId: '202608159013' })
    const deleteHonor = await seedHonor(alpha.id, '1011')
    const adminHeaders = await login(admin.username)
    const softDelete = service.softDelete.bind(service)
    const deleteSpy = vi.spyOn(service, 'softDelete').mockImplementationOnce(async (...args) => {
      await prisma.account.update({ where: { id: admin.id }, data: { adminLevel: 'MEMBER', adminCenterId: null } })
      return softDelete(...args)
    })
    const revoked = await app.inject({ method: 'POST', url: `/api/v1/admin/recycle-bin/honors/${deleteHonor.publicId}`, headers: adminHeaders, payload: { expectedVersion: 1 } })
    deleteSpy.mockRestore()
    expect(revoked.statusCode).toBe(403)
    expect(await prisma.honor.findUniqueOrThrow({ where: { id: deleteHonor.id } })).toMatchObject({ deletedAt: null, version: 1 })

    await prisma.account.update({ where: { id: admin.id }, data: { adminLevel: 'ADMIN', adminCenterId: alpha.id } })
    const restoreHonor = await seedHonor(alpha.id, '1012')
    await app.inject({ method: 'POST', url: `/api/v1/admin/recycle-bin/honors/${restoreHonor.publicId}`, headers: adminHeaders, payload: { expectedVersion: 1 } })
    const restore = service.restore.bind(service)
    const restoreSpy = vi.spyOn(service, 'restore').mockImplementationOnce(async (...args) => {
      await prisma.account.update({ where: { id: admin.id }, data: { adminCenterId: beta.id } })
      return restore(...args)
    })
    const moved = await app.inject({ method: 'POST', url: `/api/v1/admin/recycle-bin/honors/${restoreHonor.publicId}/restore`, headers: adminHeaders, payload: { expectedVersion: 2 } })
    restoreSpy.mockRestore()
    expect(moved.statusCode).toBe(403)
    expect(await prisma.honor.findUniqueOrThrow({ where: { id: restoreHonor.id } })).toMatchObject({ deletedAt: expect.any(Date), version: 2 })
  })

  it('removes an approved consented honor from its public projection while recycled and restores it only for an in-scope administrator', async () => {
    const center = await prisma.center.create({ data: { slug: 'recycle-public', name: 'Recycle public' } })
    const member = await createLoginAccount(prisma, 'recycle-public-member', { studentId: '202608159008' })
    await prisma.person.update({ where: { id: member.personId }, data: { status: 'FORMAL_MEMBER', publicProfileEnabled: true } })
    const membership = await prisma.centerMembership.create({ data: { personId: member.personId, centerId: center.id, source: 'DIRECT_ENTRY' } })
    const projection = await prisma.publicMemberProjection.create({ data: { personId: member.personId, centerId: center.id, membershipId: membership.id, publishedAt: new Date() } })
    const honor = await prisma.honor.create({ data: { publicId: 'hon_recycle_public', personId: member.personId, centerId: center.id, title: 'Visible honor', type: 'service', description: 'Public lifecycle', awardedAt: new Date('2026-08-01T00:00:00.000Z'), proofReference: '', publicConsent: true, status: 'APPROVED' } })
    const admin = await createLoginAccount(prisma, 'recycle-public-admin', { adminLevel: 'ADMIN', adminCenterId: center.id, studentId: '202608159009' })
    const headers = await login(admin.username)

    expect((await app.inject({ method: 'GET', url: `/api/v1/public/members/${projection.publicId}` })).json().honors).toHaveLength(1)
    await app.inject({ method: 'POST', url: `/api/v1/admin/recycle-bin/honors/${honor.publicId}`, headers, payload: { expectedVersion: 1 } })
    expect((await app.inject({ method: 'GET', url: `/api/v1/public/members/${projection.publicId}` })).json().honors).toEqual([])
    await app.inject({ method: 'POST', url: `/api/v1/admin/recycle-bin/honors/${honor.publicId}/restore`, headers, payload: { expectedVersion: 2 } })
    expect((await app.inject({ method: 'GET', url: `/api/v1/public/members/${projection.publicId}` })).json().honors).toEqual([expect.objectContaining({ id: honor.publicId, title: 'Visible honor' })])
  })

  it('requires owner confirmation for physical deletion and audits the actual deletion atomically', async () => {
    const center = await prisma.center.create({ data: { slug: 'recycle-purge', name: 'Recycle purge' } })
    const admin = await createLoginAccount(prisma, 'recycle-purge-admin', { adminLevel: 'ADMIN', adminCenterId: center.id, studentId: '202608159005' })
    const owner = await createLoginAccount(prisma, 'recycle-purge-owner', { adminLevel: 'OWNER', studentId: '202608159006' })
    const honor = await seedHonor(center.id, '1006')
    const adminHeaders = await login(admin.username)
    const ownerHeaders = await login(owner.username, 'recycle-purge-confirmed')
    await app.inject({ method: 'POST', url: `/api/v1/admin/recycle-bin/honors/${honor.publicId}`, headers: adminHeaders, payload: { expectedVersion: 1 } })

    expect((await app.inject({ method: 'DELETE', url: `/api/v1/admin/recycle-bin/honors/${honor.publicId}`, headers: adminHeaders, payload: { expectedVersion: 2, confirmed: true } })).statusCode).toBe(403)
    const unconfirmed = await app.inject({ method: 'DELETE', url: `/api/v1/admin/recycle-bin/honors/${honor.publicId}`, headers: ownerHeaders, payload: { expectedVersion: 2, confirmed: false } })
    expect(unconfirmed.statusCode).toBe(422)
    expect(await prisma.honor.findUnique({ where: { id: honor.id } })).not.toBeNull()

    const purged = await app.inject({ method: 'DELETE', url: `/api/v1/admin/recycle-bin/honors/${honor.publicId}`, headers: ownerHeaders, payload: { expectedVersion: 2, confirmed: true } })
    expect(purged.statusCode, purged.body).toBe(200)
    expect(purged.json()).toEqual({ deleted: true, id: honor.publicId })
    expect(await prisma.honor.findUnique({ where: { id: honor.id } })).toBeNull()
    expect(await prisma.auditEvent.findFirst({ where: { action: 'recycle.honor.hard_deleted', targetId: honor.id } })).toMatchObject({ requestId: 'recycle-purge-confirmed', actorAccountId: owner.id })
  })

  it('rolls physical deletion back when its mandatory audit event cannot be written', async () => {
    const center = await prisma.center.create({ data: { slug: 'recycle-audit-rollback', name: 'Recycle audit rollback' } })
    const owner = await createLoginAccount(prisma, 'recycle-audit-rollback-owner', { adminLevel: 'OWNER', studentId: '202608159010' })
    const honor = await seedHonor(center.id, '1008')
    const headers = await login(owner.username)
    await app.inject({ method: 'POST', url: `/api/v1/admin/recycle-bin/honors/${honor.publicId}`, headers, payload: { expectedVersion: 1 } })
    const record = vi.spyOn(app.get(AuditService), 'record').mockRejectedValueOnce(new Error('AUDIT_UNAVAILABLE'))
    let response
    try { response = await app.inject({ method: 'DELETE', url: `/api/v1/admin/recycle-bin/honors/${honor.publicId}`, headers, payload: { expectedVersion: 2, confirmed: true } }) }
    finally { record.mockRestore() }
    expect(response.statusCode).toBe(500)
    expect(await prisma.honor.findUnique({ where: { id: honor.id } })).not.toBeNull()
  })

  it('enforces CSRF, request ID audit propagation, and optimistic versions without mutating stale records', async () => {
    const center = await prisma.center.create({ data: { slug: 'recycle-security', name: 'Recycle security' } })
    const admin = await createLoginAccount(prisma, 'recycle-security-admin', { adminLevel: 'ADMIN', adminCenterId: center.id, studentId: '202608159007' })
    const honor = await seedHonor(center.id, '1007')
    const headers = await login(admin.username, 'recycle-security-request')

    expect((await app.inject({ method: 'POST', url: `/api/v1/admin/recycle-bin/honors/${honor.publicId}`, headers: { cookie: headers.cookie, origin: headers.origin, 'x-request-id': headers['x-request-id'] }, payload: { expectedVersion: 1 } })).statusCode).toBe(403)
    const stale = await app.inject({ method: 'POST', url: `/api/v1/admin/recycle-bin/honors/${honor.publicId}`, headers, payload: { expectedVersion: 99 } })
    expect(stale.statusCode).toBe(409)
    expect(await prisma.honor.findUniqueOrThrow({ where: { id: honor.id } })).toMatchObject({ version: 1, deletedAt: null })

    const deleted = await app.inject({ method: 'POST', url: `/api/v1/admin/recycle-bin/honors/${honor.publicId}`, headers, payload: { expectedVersion: 1 } })
    expect(deleted.statusCode).toBe(201)
    expect(await prisma.auditEvent.findFirst({ where: { action: 'recycle.honor.soft_deleted', targetId: honor.id } })).toMatchObject({ requestId: 'recycle-security-request' })
    expect((await app.inject({ method: 'POST', url: `/api/v1/admin/recycle-bin/honors/${honor.publicId}/restore`, headers, payload: { expectedVersion: 1 } })).statusCode).toBe(409)
  })
})

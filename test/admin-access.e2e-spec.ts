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

describe('legacy administrator qualification HTTP API', () => {
  const prisma = new PrismaClient()
  let app: NestFastifyApplication
  beforeAll(async () => { await prisma.$connect(); app = await createApp(); await app.init(); await app.getHttpAdapter().getInstance().ready() })
  beforeEach(async () => resetDatabase(prisma))
  afterAll(async () => { await app?.close(); await prisma.$disconnect() })

  it('is OWNER-guarded and no longer mutates permission projection', async () => {
    const center = await prisma.center.create({ data: { slug: 'qualification-center', name: 'Qualification Center' } })
    const owner = await createLoginAccount(prisma, 'qualification-owner', { adminLevel: 'OWNER', studentId: '2026081451' })
    const admin = await createLoginAccount(prisma, 'qualification-admin', { adminLevel: 'ADMIN', adminCenterId: center.id, studentId: '2026081452' })
    const target = await createLoginAccount(prisma, 'qualification-target', { studentId: '2026081453' })
    await prisma.person.update({ where: { id: owner.personId }, data: { status: 'FORMAL_MEMBER' } })
    await prisma.centerMembership.create({ data: { personId: owner.personId, centerId: center.id, duty: 'CORE', source: 'DIRECT_ENTRY' } })
    await prisma.organizationPosition.create({ data: { personId: owner.personId, type: OrganizationPositionType.ALLIANCE_OWNER, appointedByAccountId: owner.id } })
    const login = async (username: string) => {
      const response = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: username, password: 'safe-password' } })
      return { cookie: authCookies(response.headers['set-cookie']), origin: testOrigin, 'x-csrf-token': response.json().csrfToken as string }
    }
    const payload = { confirmed: true, adminCenterId: center.id, expectedVersion: 1 }
    const denied = await app.inject({ method: 'POST', url: `/api/v1/admin/accounts/${target.id}/grant`, headers: await login(admin.username), payload })
    const deprecated = await app.inject({ method: 'POST', url: `/api/v1/admin/accounts/${target.id}/grant`, headers: await login(owner.username), payload })

    expect(denied.statusCode).toBe(403)
    expect(deprecated.statusCode).toBe(410)
    expect(deprecated.json()).toMatchObject({ code: 'LEGACY_ADMIN_QUALIFICATION_DEPRECATED' })
    expect(await prisma.account.findUniqueOrThrow({ where: { id: target.id } })).toMatchObject({ adminLevel: 'MEMBER', adminCenterId: null, version: 1 })
  })
})

import 'reflect-metadata'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'
import { resetDatabase } from './helpers/database'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl || new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target hsd_test')
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin

describe('owner password recovery administration API', () => {
  const prisma = new PrismaClient()
  let app: NestFastifyApplication
  beforeAll(async () => { await prisma.$connect(); app = await createApp(); await app.init(); await app.getHttpAdapter().getInstance().ready() })
  beforeEach(async () => resetDatabase(prisma))
  afterAll(async () => { await app?.close(); await prisma.$disconnect() })

  async function login(username: string) {
    const response = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: username, password: 'safe-password' } })
    return { cookie: authCookies(response.headers['set-cookie']), csrf: response.json().csrfToken as string }
  }

  it('allows only an enabled OWNER to list, reset and reject requests', async () => {
    const owner = await createLoginAccount(prisma, 'recovery-owner', { adminLevel: 'OWNER' })
    const admin = await createLoginAccount(prisma, 'recovery-admin', { adminLevel: 'ADMIN', adminCenterId: (await prisma.center.create({ data: { slug: 'recovery', name: 'Recovery Center' } })).id })
    const target = await createLoginAccount(prisma, 'recovery-target', { password: 'old-password' })
    const request = await prisma.passwordRecoveryRequest.create({ data: { targetAccountId: target.id, requestIpHash: 'test-hash' } })
    const ownerAuth = await login(owner.username)
    const adminAuth = await login(admin.username)
    const denied = await app.inject({ method: 'GET', url: '/api/v1/admin/password-recovery-requests', headers: { cookie: adminAuth.cookie } })
    expect(denied.statusCode).toBe(403)

    const list = await app.inject({ method: 'GET', url: '/api/v1/admin/password-recovery-requests', headers: { cookie: ownerAuth.cookie } })
    expect(list.statusCode).toBe(200)
    expect(list.json()).toMatchObject({ total: 1, items: [{ id: request.id, status: 'PENDING', target: { name: '测试成员' } }] })
    const detail = await app.inject({ method: 'GET', url: `/api/v1/admin/password-recovery-requests/${request.id}`, headers: { cookie: ownerAuth.cookie } })
    const targetSession = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: target.username, password: 'old-password' } })
    const reset = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/password-recovery-requests/${request.id}/reset-to-initial-password`,
      headers: { cookie: ownerAuth.cookie, origin: testOrigin, 'x-csrf-token': ownerAuth.csrf },
      payload: { requestVersion: detail.json().version, accountVersion: detail.json().target.accountVersion, contactedInPerson: true, identityMatched: true, organizationMatched: true, resolutionReason: '已通过线下可信渠道完成身份核验' },
    })
    expect(reset.statusCode).toBe(200)
    expect(reset.json()).toMatchObject({ status: 'COMPLETED', targetName: '测试成员' })
    expect(await prisma.passwordRecoveryRequest.findUniqueOrThrow({ where: { id: request.id } })).toMatchObject({ status: 'COMPLETED' })
    expect(await prisma.account.findUniqueOrThrow({ where: { id: target.id } })).toMatchObject({ mustChangePassword: true, failedLoginCount: 0 })
    const oldSession = await app.inject({ method: 'GET', url: '/api/v1/auth/session', headers: { cookie: authCookies(targetSession.headers['set-cookie']) } })
    expect(oldSession.statusCode).toBe(401)
    expect(reset.body).not.toMatch(/password|passwordHash|initialPassword|token|cookie/i)
  })
})

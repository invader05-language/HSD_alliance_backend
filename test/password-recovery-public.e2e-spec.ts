import 'reflect-metadata'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'
import { resetDatabase } from './helpers/database'
import { createLoginAccount, testOrigin } from './helpers/auth'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl || new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target hsd_test')
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin

describe('public password recovery request API', () => {
  const prisma = new PrismaClient()
  let app: NestFastifyApplication
  beforeAll(async () => { await prisma.$connect(); app = await createApp(); await app.init(); await app.getHttpAdapter().getInstance().ready() })
  beforeEach(async () => resetDatabase(prisma))
  afterAll(async () => { await app?.close(); await prisma.$disconnect() })

  it('returns the same accepted response for existing, missing and disabled accounts', async () => {
    const target = await createLoginAccount(prisma, 'recovery-existing', { studentId: '2026001001' })
    const disabled = await createLoginAccount(prisma, 'recovery-disabled', { studentId: '2026001002' })
    await prisma.account.update({ where: { id: disabled.id }, data: { status: 'DISABLED' } })

    const existing = await app.inject({ method: 'POST', url: '/api/v1/auth/password-recovery-requests', payload: { account: target.username } })
    const missing = await app.inject({ method: 'POST', url: '/api/v1/auth/password-recovery-requests', payload: { account: 'recovery-missing' } })
    const blocked = await app.inject({ method: 'POST', url: '/api/v1/auth/password-recovery-requests', payload: { account: disabled.username } })

    expect(existing.statusCode).toBe(202)
    expect(missing.statusCode).toBe(202)
    expect(blocked.statusCode).toBe(202)
    expect(existing.json()).toEqual(missing.json())
    expect(missing.json()).toEqual(blocked.json())
    expect(await prisma.passwordRecoveryRequest.count()).toBe(1)
  })

  it('deduplicates an enabled account and applies an independent per-IP limit', async () => {
    const target = await createLoginAccount(prisma, 'recovery-dedupe')
    const first = await app.inject({ method: 'POST', url: '/api/v1/auth/password-recovery-requests', payload: { account: `  ${target.username} ` } })
    const second = await app.inject({ method: 'POST', url: '/api/v1/auth/password-recovery-requests', payload: { account: target.username } })
    expect(first.statusCode).toBe(202)
    expect(second.statusCode).toBe(202)
    expect(await prisma.passwordRecoveryRequest.count({ where: { targetAccountId: target.id, status: 'PENDING' } })).toBe(1)
    expect((await prisma.passwordRecoveryRequest.findFirstOrThrow()).version).toBe(2)

    for (let index = 0; index < 4; index += 1) {
      await app.inject({ method: 'POST', url: '/api/v1/auth/password-recovery-requests', payload: { account: `missing-${index}` } })
    }
    const limited = await app.inject({ method: 'POST', url: '/api/v1/auth/password-recovery-requests', payload: { account: 'missing-final' } })
    expect(limited.statusCode).toBe(429)
    expect(limited.json()).toMatchObject({ code: 'PASSWORD_RECOVERY_RATE_LIMITED' })
  })

  it('uses the client IP resolved by the trusted reverse proxy for rate limiting', async () => {
    for (let index = 0; index < 5; index += 1) {
      const response = await app.inject({ method: 'POST', url: '/api/v1/auth/password-recovery-requests', headers: { 'x-forwarded-for': '198.51.100.20' }, payload: { account: `missing-a-${index}` } })
      expect(response.statusCode).toBe(202)
    }
    const second = await app.inject({ method: 'POST', url: '/api/v1/auth/password-recovery-requests', headers: { 'x-forwarded-for': '198.51.100.21' }, payload: { account: 'missing-b' } })
    expect(second.statusCode).toBe(202)
  })
})

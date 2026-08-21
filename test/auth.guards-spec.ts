import 'reflect-metadata'
import { PrismaClient } from '@prisma/client'
import { Reflector } from '@nestjs/core'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { AuthService } from '../src/auth/auth.service'
import { PasswordService } from '../src/auth/password.service'
import { SessionService } from '../src/auth/session.service'
import { AdminGuard } from '../src/auth/guards/admin.guard'
import { OwnerGuard } from '../src/auth/guards/owner.guard'
import { SessionGuard } from '../src/auth/guards/session.guard'
import { AuditService } from '../src/audit/audit.service'
import { PrismaService } from '../src/prisma/prisma.service'
import { createLoginAccount } from './helpers/auth'
import { resetDatabase } from './helpers/database'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for auth guard tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target the hsd_test database')
process.env.DATABASE_URL = testDatabaseUrl

const executionContext = (request: Record<string, unknown>, handler = () => undefined) => ({
  switchToHttp: () => ({ getRequest: () => request }),
  getHandler: () => handler,
  getClass: () => class GuardFixture {},
}) as never

describe('authentication guards', () => {
  const prisma = new PrismaClient()
  const sessions = new SessionService(prisma as PrismaService)
  const auth = new AuthService(prisma as PrismaService, new PasswordService(), sessions, new AuditService())

  beforeAll(async () => prisma.$connect())
  beforeEach(async () => resetDatabase(prisma))
  afterAll(async () => prisma.$disconnect())

  it('rejects restricted sessions by default while exposing only a safe account projection', async () => {
    await createLoginAccount(prisma, 'guard-member', { password: 'hsd1314', mustChangePassword: true })
    const created = await auth.login('guard-member', 'hsd1314', { now: new Date(), requestId: 'guard-test' })
    const request: Record<string, any> = { cookies: { hsd_session: created.sessionToken } }

    await expect(new SessionGuard(sessions, new Reflector()).canActivate(executionContext(request))).rejects
      .toMatchObject({ code: 'PASSWORD_CHANGE_REQUIRED', status: 403 })
    expect(request.authSession.account.person).toMatchObject({ name: expect.any(String) })
    expect(JSON.stringify(request.authSession.account)).not.toContain(created.sessionToken)
  })

  it('allows owner and administrator actors but rejects members from admin-only routes', async () => {
    const reflector = new Reflector()
    const guard = new AdminGuard(reflector)
    const handler = () => undefined
    Reflect.defineMetadata('auth:admin-required', true, handler)

    for (const account of [{ adminLevel: 'OWNER', adminCenterId: null }, { adminLevel: 'ADMIN', adminCenterId: 'center-1' }] as const) {
      const context = executionContext({ authSession: { account } }, handler)
      expect(guard.canActivate(context)).toBe(true)
    }
    expect(() => guard.canActivate(executionContext({ authSession: { account: { adminLevel: 'MEMBER' } } }, handler)))
      .toThrow(expect.objectContaining({ code: 'FORBIDDEN', status: 403 }))
  })

  it('enforces the owner, center-scoped administrator, and member access matrix', () => {
    const reflector = new Reflector()
    const adminGuard = new AdminGuard(reflector)
    const ownerGuard = new OwnerGuard(reflector)
    const adminHandler = () => undefined
    const ownerHandler = () => undefined
    Reflect.defineMetadata('auth:admin-required', true, adminHandler)
    Reflect.defineMetadata('auth:owner-required', true, ownerHandler)

    const owner = { authSession: { account: { adminLevel: 'OWNER', adminCenterId: null } } }
    const scopedAdmin = { authSession: { account: { adminLevel: 'ADMIN', adminCenterId: 'center-1' } } }
    const unscopedAdmin = { authSession: { account: { adminLevel: 'ADMIN', adminCenterId: null } } }
    const member = { authSession: { account: { adminLevel: 'MEMBER', adminCenterId: null } } }

    expect(adminGuard.canActivate(executionContext(owner, adminHandler))).toBe(true)
    expect(adminGuard.canActivate(executionContext(scopedAdmin, adminHandler))).toBe(true)
    expect(() => adminGuard.canActivate(executionContext(unscopedAdmin, adminHandler)))
      .toThrow(expect.objectContaining({ code: 'ADMIN_CENTER_SCOPE_REQUIRED', status: 403 }))
    expect(() => adminGuard.canActivate(executionContext(member, adminHandler)))
      .toThrow(expect.objectContaining({ code: 'FORBIDDEN', status: 403 }))
    expect(ownerGuard.canActivate(executionContext(owner, ownerHandler))).toBe(true)
    for (const request of [scopedAdmin, member]) {
      expect(() => ownerGuard.canActivate(executionContext(request, ownerHandler)))
        .toThrow(expect.objectContaining({ code: 'OWNER_PERMISSION_REQUIRED', status: 403 }))
    }
  })

  it.each(['OWNER', 'ADMIN', 'MEMBER'] as const)(
    'forces a newly provisioned %s session to change its initial password before a normal mutation',
    async (adminLevel) => {
      const account = await createLoginAccount(prisma, `restricted-${adminLevel.toLowerCase()}`, {
        password: 'hsd1314',
        mustChangePassword: true,
        adminLevel,
      })
      const created = await auth.login(account.username, 'hsd1314', { now: new Date(), requestId: 'guard-test' })
      const request: Record<string, any> = { cookies: { hsd_session: created.sessionToken } }

      await expect(new SessionGuard(sessions, new Reflector()).canActivate(executionContext(request))).rejects
        .toMatchObject({ code: 'PASSWORD_CHANGE_REQUIRED', status: 403 })
    },
  )
})

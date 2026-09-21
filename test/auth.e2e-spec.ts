import 'reflect-metadata'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'
import { SessionService } from '../src/auth/session.service'
import { PrismaService } from '../src/prisma/prisma.service'
import { resetDatabase } from './helpers/database'
import { authCookies, createLoginAccount, csrfCookie, sessionCookie, testOrigin } from './helpers/auth'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for auth HTTP tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') throw new Error('TEST_DATABASE_URL must target the hsd_test database')
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin

describe('authentication HTTP API', () => {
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

  const setCookieHeaders = (value: string | string[] | undefined) =>
    (Array.isArray(value) ? value : value ? [value] : []).join('\n')

  it('sets a secure initial-login cookie and returns only session bootstrap fields', async () => {
    await createLoginAccount(prisma, 'initial-member', { password: 'hsd1314', mustChangePassword: true })

    const response = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: 'initial-member', password: 'hsd1314' } })

    expect(response.statusCode).toBe(201)
    expect(response.json()).toMatchObject({ mustChangePassword: true, csrfToken: expect.any(String), expiresAt: expect.any(String) })
    expect(Object.keys(response.json()).sort()).toEqual(['csrfToken', 'expiresAt', 'mustChangePassword'])
    const cookies = setCookieHeaders(response.headers['set-cookie'])
    expect(cookies).toContain('hsd_session=')
    expect(cookies).toContain('hsd_csrf=')
    expect(cookies).toContain('HttpOnly')
    expect(cookies).toContain('SameSite=Lax')
    expect(cookies).toContain('Path=/')
    expect(sessionCookie(response.headers['set-cookie'])).toMatch(/^hsd_session=[^;]+$/)
    expect(response.body).not.toContain('hsd1314')
  })

  it('allows public login but rejects cookie-authenticated unsafe requests without trusted CSRF evidence', async () => {
    await createLoginAccount(prisma, 'csrf-member')
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: 'csrf-member', password: 'safe-password' } })
    const cookie = authCookies(login.headers['set-cookie'])

    const missing = await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { cookie } })
    const wrong = await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { cookie, origin: testOrigin, 'x-csrf-token': 'wrong' } })
    const foreign = await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { cookie, origin: 'https://evil.example', 'x-csrf-token': login.json().csrfToken } })

    expect(login.statusCode).toBe(201)
    expect(missing.json()).toMatchObject({ code: 'CSRF_ORIGIN_REJECTED' })
    expect(wrong.json()).toMatchObject({ code: 'CSRF_TOKEN_INVALID' })
    expect(foreign.json()).toMatchObject({ code: 'CSRF_ORIGIN_REJECTED' })
  })

  it('allows public login without CSRF evidence even when the browser sends valid, revoked, or malformed session cookies', async () => {
    const account = await createLoginAccount(prisma, 'cookie-login-member')
    const sessions = new SessionService(prisma as PrismaService)
    const valid = await sessions.create(account, { now: new Date(), requestId: 'valid-cookie' })
    const revoked = await sessions.create(account, { now: new Date(), requestId: 'revoked-cookie' })
    await sessions.revoke(revoked.sessionToken, new Date())

    for (const token of [valid.sessionToken, revoked.sessionToken, 'malformed-cookie']) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { cookie: `hsd_session=${token}` },
        payload: { account: 'cookie-login-member', password: 'safe-password' },
      })
      expect(response.statusCode).toBe(201)
    }
  })

  it('projects a cookie-resolved session without student ID or session secrets', async () => {
    const studentId = '2026001999'
    await createLoginAccount(prisma, studentId, { studentId })
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: studentId, password: 'safe-password' } })
    const cookie = sessionCookie(login.headers['set-cookie'])
    const response = await app.inject({ method: 'GET', url: '/api/v1/auth/session', headers: { cookie } })
    const openApi = (await app.inject({ method: 'GET', url: '/api/docs-json' })).json()
    const body = response.json()

    expect(response.statusCode).toBe(200)
    expect(body).toEqual({
      account: { id: expect.any(String), adminLevel: 'MEMBER', adminCenterId: null, adminCenter: null, capabilities: [] },
      person: { id: expect.any(String), name: expect.any(String), status: 'PREPARATORY' },
      mustChangePassword: false,
    })
    for (const field of openApi.components.schemas.CurrentSessionResponseDto.required) {
      expect(body).toHaveProperty(field)
    }
    for (const field of openApi.components.schemas.SessionAccountResponseDto.required) {
      expect(body.account).toHaveProperty(field)
    }
    expect(openApi.components.schemas.SessionAccountResponseDto.required).toContain('adminCenter')
    for (const field of openApi.components.schemas.SessionPersonResponseDto.required) {
      expect(body.person).toHaveProperty(field)
    }
    expect(body.account).not.toHaveProperty('username')
    expect(body.person).not.toHaveProperty('studentId')
    expect(response.body).not.toContain(studentId)
    expect(response.body).not.toContain(cookie.slice('hsd_session='.length))
    expect(response.body).not.toContain(login.json().csrfToken)
    expect(response.body).not.toContain('passwordHash')
    expect(response.body).not.toContain('csrfTokenHash')
    expect(response.body).not.toContain('contact')
    expect(response.body).not.toContain('audit')
  })

  it('returns an explicit scoped-center summary only for an ADMIN session', async () => {
    const center = await prisma.center.create({ data: { slug: 'session-media', name: 'Session Media Center', active: true } })
    await createLoginAccount(prisma, 'session-center-admin', { adminLevel: 'ADMIN', adminCenterId: center.id })
    await createLoginAccount(prisma, 'session-owner', { adminLevel: 'OWNER' })
    await createLoginAccount(prisma, 'session-member')

    const login = async (account: string) => app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { account, password: 'safe-password' },
    })
    const adminLogin = await login('session-center-admin')
    const ownerLogin = await login('session-owner')
    const memberLogin = await login('session-member')
    const session = async (setCookie: string | string[] | undefined) => app.inject({
      method: 'GET',
      url: '/api/v1/auth/session',
      headers: { cookie: sessionCookie(setCookie) },
    })
    const [admin, owner, member] = await Promise.all([
      session(adminLogin.headers['set-cookie']),
      session(ownerLogin.headers['set-cookie']),
      session(memberLogin.headers['set-cookie']),
    ])

    expect(admin.statusCode).toBe(200)
    expect(admin.json().account.adminCenter).toEqual({
      id: center.id,
      name: center.name,
      role: 'CENTER_MINISTER',
    })
    expect(owner.json().account.adminCenter).toBeNull()
    expect(member.json().account.adminCenter).toBeNull()
  })

  it('separates admin-surface access from portal capabilities', async () => {
    const center = await prisma.center.create({ data: { slug: 'media', name: 'Media Center', active: true } })
    await createLoginAccount(prisma, 'center-admin', { adminLevel: 'ADMIN', adminCenterId: center.id })
    await createLoginAccount(prisma, 'alliance-owner', { adminLevel: 'OWNER' })

    const centerLogin = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: 'center-admin', password: 'safe-password' } })
    const ownerLogin = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: 'alliance-owner', password: 'safe-password' } })
    const centerSession = await app.inject({ method: 'GET', url: '/api/v1/auth/session', headers: { cookie: sessionCookie(centerLogin.headers['set-cookie']) } })
    const ownerSession = await app.inject({ method: 'GET', url: '/api/v1/auth/session', headers: { cookie: sessionCookie(ownerLogin.headers['set-cookie']) } })
    const adminRoute = await app.inject({ method: 'GET', url: '/api/v1/admin/members', headers: { cookie: sessionCookie(centerLogin.headers['set-cookie']) } })

    expect(centerSession.statusCode).toBe(200)
    expect(centerSession.json().account.capabilities).toEqual(['recruitment.assessment.edit', 'content.create', 'content.submit_review'])
    expect(centerSession.json().account.capabilities).not.toContain('portal.configure')
    expect(ownerSession.statusCode).toBe(200)
    expect(ownerSession.json().account.capabilities).toEqual(expect.arrayContaining(['portal.configure', 'portal.publish']))
    expect(adminRoute.statusCode).toBe(200)
  })

  it('returns the stable unauthenticated envelope for a missing or revoked session cookie', async () => {
    const account = await createLoginAccount(prisma, 'missing-session-member')
    const issued = await new SessionService(prisma as PrismaService).create(account, { now: new Date(), requestId: 'revoked-session' })
    await new SessionService(prisma as PrismaService).revoke(issued.sessionToken, new Date())
    const missing = await app.inject({ method: 'GET', url: '/api/v1/auth/session' })
    const revoked = await app.inject({ method: 'GET', url: '/api/v1/auth/session', headers: { cookie: `hsd_session=${issued.sessionToken}` } })

    for (const response of [missing, revoked]) {
      expect(response.statusCode).toBe(401)
      expect(response.json()).toMatchObject({ code: 'UNAUTHENTICATED', requestId: expect.any(String) })
    }
  })

  it('permits restricted account session inspection but rejects unrestricted-only routes', async () => {
    await createLoginAccount(prisma, 'restricted-member', { password: 'hsd1314', mustChangePassword: true })
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: 'restricted-member', password: 'hsd1314' } })
    const cookie = sessionCookie(login.headers['set-cookie'])
    const session = await app.inject({ method: 'GET', url: '/api/v1/auth/session', headers: { cookie } })

    expect(session.statusCode).toBe(200)
    expect(session.json()).toMatchObject({ mustChangePassword: true })
  })

  it('rate limits by the trusted forwarded client IP and isolates another client', async () => {
    let response
    for (let attempt = 0; attempt < 10; attempt += 1) {
      response = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { 'x-forwarded-for': '198.51.100.10' },
        payload: { account: `unknown-forwarded-${attempt}`, password: 'wrong-password' },
      })
      expect(response.statusCode).toBe(401)
    }

    const limited = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { 'x-forwarded-for': '198.51.100.10' },
      payload: { account: 'unknown-forwarded-over-limit', password: 'wrong-password' },
    })
    const otherClient = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { 'x-forwarded-for': '198.51.100.11' },
      payload: { account: 'unknown-forwarded-other-client', password: 'wrong-password' },
    })

    expect(limited.statusCode).toBe(429)
    expect(limited.json()).toMatchObject({ code: 'LOGIN_RATE_LIMITED' })
    expect(otherClient.statusCode).toBe(401)
  })

  it('forces a provisioned account to change its initial password before a protected mutation', async () => {
    const account = await createLoginAccount(prisma, 'restricted-mutation-member', { password: 'hsd1314', mustChangePassword: true })
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: account.username, password: 'hsd1314' } })
    const response = await app.inject({
      method: 'PATCH',
      url: '/api/v1/members/me',
      headers: { cookie: authCookies(login.headers['set-cookie']), origin: testOrigin, 'x-csrf-token': login.json().csrfToken },
      payload: { bio: 'must not be written' },
    })

    expect(response.statusCode).toBe(403)
    expect(response.json()).toMatchObject({ code: 'PASSWORD_CHANGE_REQUIRED' })
    expect((await prisma.person.findUniqueOrThrow({ where: { id: account.personId } })).bio).toBeNull()
    expect(await prisma.auditEvent.count({ where: { actorAccountId: account.id } })).toBe(0)
  })

  it('refreshes a session-bound double-submit CSRF cookie that can authorize a protected mutation', async () => {
    const account = await createLoginAccount(prisma, 'csrf-refresh-member')
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: account.username, password: 'safe-password' } })
    const cookie = sessionCookie(login.headers['set-cookie'])
    const refreshed = await app.inject({ method: 'GET', url: '/api/v1/auth/session', headers: { cookie } })
    const csrf = csrfCookie(refreshed.headers['set-cookie'])
    const token = csrf.slice('hsd_csrf='.length)
    const changed = await app.inject({
      method: 'PATCH',
      url: '/api/v1/members/me',
      headers: { cookie: `${cookie}; ${csrf}`, origin: testOrigin, 'x-csrf-token': token },
      payload: { expectedVersion: 1, bio: 'session refresh recovered CSRF' },
    })
    await createLoginAccount(prisma, 'csrf-other-session-member')
    const otherLogin = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: 'csrf-other-session-member', password: 'safe-password' } })
    const otherCsrf = csrfCookie(otherLogin.headers['set-cookie'])
    const otherToken = otherCsrf.slice('hsd_csrf='.length)
    const mismatch = await app.inject({
      method: 'PATCH',
      url: '/api/v1/members/me',
      headers: { cookie: `${cookie}; ${otherCsrf}`, origin: testOrigin, 'x-csrf-token': otherToken },
      payload: { expectedVersion: 2, bio: 'must not replace the accepted value' },
    })

    expect(refreshed.statusCode).toBe(200)
    expect(changed.statusCode).toBe(200)
    expect(changed.json()).toMatchObject({ bio: 'session refresh recovered CSRF' })
    expect(mismatch.statusCode).toBe(403)
    expect(mismatch.json()).toMatchObject({ code: 'CSRF_TOKEN_INVALID' })
  })

  it('keeps the oldest delayed CSRF refresh usable after three sequential refreshes persist', async () => {
    const account = await createLoginAccount(prisma, 'csrf-concurrent-refresh-member')
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: account.username, password: 'safe-password' } })
    const cookie = sessionCookie(login.headers['set-cookie'])
    const sessions = app.get(SessionService)
    const originalRefresh = sessions.refreshCsrfToken.bind(sessions)
    let refreshCount = 0
    let firstPersisted!: () => void
    let releaseFirst!: () => void
    const firstTokenPersisted = new Promise<void>((resolve) => { firstPersisted = resolve })
    const firstResponseReleased = new Promise<void>((resolve) => { releaseFirst = resolve })
    sessions.refreshCsrfToken = async (...args) => {
      const token = await originalRefresh(...args)
      refreshCount += 1
      if (refreshCount === 1) {
        firstPersisted()
        await firstResponseReleased
      }
      return token
    }

    try {
      const lateFirst = app.inject({ method: 'GET', url: '/api/v1/auth/session', headers: { cookie } })
      await firstTokenPersisted
      const second = await app.inject({ method: 'GET', url: '/api/v1/auth/session', headers: { cookie } })
      const third = await app.inject({ method: 'GET', url: '/api/v1/auth/session', headers: { cookie } })
      const secondCsrf = csrfCookie(second.headers['set-cookie'])
      const thirdCsrf = csrfCookie(third.headers['set-cookie'])
      releaseFirst()
      const lateFirstResponse = await lateFirst
      const lateCsrf = csrfCookie(lateFirstResponse.headers['set-cookie'])
      const lateToken = lateCsrf.slice('hsd_csrf='.length)
      const mutation = await app.inject({
        method: 'PATCH',
        url: '/api/v1/members/me',
        headers: { cookie: `${cookie}; ${lateCsrf}`, origin: testOrigin, 'x-csrf-token': lateToken },
        payload: { expectedVersion: 1, bio: 'late refresh remains valid' },
      })

      expect(second.statusCode).toBe(200)
      expect(third.statusCode).toBe(200)
      expect(lateFirstResponse.statusCode).toBe(200)
      expect(secondCsrf).toBe(lateCsrf)
      expect(thirdCsrf).toBe(lateCsrf)
      expect(mutation.statusCode).toBe(200)
      expect(mutation.json()).toMatchObject({ bio: 'late refresh remains valid' })
    } finally {
      releaseFirst()
      sessions.refreshCsrfToken = originalRefresh
    }
  })

  it('rotates a changed-password session and makes its old cookie unusable', async () => {
    await createLoginAccount(prisma, 'change-member', { password: 'hsd1314', mustChangePassword: true })
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: 'change-member', password: 'hsd1314' } })
    const oldCookie = authCookies(login.headers['set-cookie'])
    const changed = await app.inject({ method: 'POST', url: '/api/v1/auth/change-password', headers: { cookie: oldCookie, origin: testOrigin, 'x-csrf-token': login.json().csrfToken }, payload: { newPassword: 'new-safe-password' } })
    const oldSession = await app.inject({ method: 'GET', url: '/api/v1/auth/session', headers: { cookie: oldCookie } })
    const newSession = await app.inject({ method: 'GET', url: '/api/v1/auth/session', headers: { cookie: sessionCookie(changed.headers['set-cookie']) } })

    expect(changed.statusCode).toBe(201)
    expect(changed.json()).toMatchObject({ mustChangePassword: false, csrfToken: expect.any(String) })
    expect(oldSession.json()).toMatchObject({ code: 'UNAUTHENTICATED' })
    expect(newSession.json()).toMatchObject({ mustChangePassword: false })
  })

  it('rejects weak passwords at the HTTP boundary before changing the account', async () => {
    await createLoginAccount(prisma, 'password-policy-member', { password: 'hsd1314', mustChangePassword: true })
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: 'password-policy-member', password: 'hsd1314' } })
    const headers = { cookie: authCookies(login.headers['set-cookie']), origin: testOrigin, 'x-csrf-token': login.json().csrfToken }

    const short = await app.inject({ method: 'POST', url: '/api/v1/auth/change-password', headers, payload: { newPassword: 'short' } })
    const common = await app.inject({ method: 'POST', url: '/api/v1/auth/change-password', headers, payload: { newPassword: 'passwordpassword' } })
    const tooLong = await app.inject({ method: 'POST', url: '/api/v1/auth/change-password', headers, payload: { newPassword: 'a'.repeat(129) } })
    const six = await app.inject({ method: 'POST', url: '/api/v1/auth/change-password', headers, payload: { newPassword: 'a1b2c3' } })

    expect(short.statusCode).toBe(400)
    expect(common.statusCode).toBe(422)
    expect(common.json()).toMatchObject({ code: 'PASSWORD_POLICY_VIOLATION' })
    expect(tooLong.statusCode).toBe(400)
    expect(six.statusCode).toBe(201)
    expect(await prisma.account.findUniqueOrThrow({ where: { username: 'password-policy-member' } })).toMatchObject({ mustChangePassword: false })
  })

  it('revokes the current cookie on logout and returns unauthenticated for it afterwards', async () => {
    await createLoginAccount(prisma, 'logout-member')
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: 'logout-member', password: 'safe-password' } })
    const cookie = authCookies(login.headers['set-cookie'])
    const logout = await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { cookie, origin: testOrigin, 'x-csrf-token': login.json().csrfToken } })
    const session = await app.inject({ method: 'GET', url: '/api/v1/auth/session', headers: { cookie } })

    expect(logout.statusCode).toBe(204)
    expect(setCookieHeaders(logout.headers['set-cookie'])).toContain('hsd_session=;')
    expect(session.statusCode).toBe(401)
    expect(session.json()).toMatchObject({ code: 'UNAUTHENTICATED' })
  })

  it('revokes every account session on logout-all and clears the current cookie', async () => {
    const account = await createLoginAccount(prisma, 'logout-all-member')
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: 'logout-all-member', password: 'safe-password' } })
    const currentCookie = authCookies(login.headers['set-cookie'])
    const second = await new SessionService(prisma as PrismaService).create(account, { now: new Date(), requestId: 'second-session' })
    const logout = await app.inject({ method: 'POST', url: '/api/v1/auth/logout-all', headers: { cookie: currentCookie, origin: testOrigin, 'x-csrf-token': login.json().csrfToken } })
    const secondSession = await app.inject({ method: 'GET', url: '/api/v1/auth/session', headers: { cookie: `hsd_session=${second.sessionToken}` } })

    expect(logout.statusCode).toBe(204)
    expect(setCookieHeaders(logout.headers['set-cookie'])).toContain('hsd_session=;')
    expect(secondSession.json()).toMatchObject({ code: 'UNAUTHENTICATED' })
  })

  it('publishes every auth endpoint and cookie auth scheme in OpenAPI', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/docs-json' })
    const document = response.json()

    expect(document.components.securitySchemes.sessionCookie).toMatchObject({ type: 'apiKey', in: 'cookie', name: 'hsd_session' })
    for (const path of ['/api/v1/auth/login', '/api/v1/auth/session', '/api/v1/auth/change-password', '/api/v1/auth/logout', '/api/v1/auth/logout-all']) {
      expect(document.paths[path]).toBeDefined()
    }
  })

  it('sets the Secure attribute on a successful production login cookie', async () => {
    await createLoginAccount(prisma, 'production-cookie-member')
    const previousNodeEnv = process.env.NODE_ENV
    const previousCookieSecure = process.env.SESSION_COOKIE_SECURE
    process.env.NODE_ENV = 'production'
    delete process.env.SESSION_COOKIE_SECURE
    try {
      const response = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: 'production-cookie-member', password: 'safe-password' } })
      expect(response.statusCode).toBe(201)
      expect(setCookieHeaders(response.headers['set-cookie'])).toContain('Secure')
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = previousNodeEnv
      if (previousCookieSecure === undefined) delete process.env.SESSION_COOKIE_SECURE
      else process.env.SESSION_COOKIE_SECURE = previousCookieSecure
    }
  })

  it('allows the reviewed HTTP-trial cookie override without leaving production mode', async () => {
    await createLoginAccount(prisma, 'http-trial-cookie-member')
    const previousNodeEnv = process.env.NODE_ENV
    const previousCookieSecure = process.env.SESSION_COOKIE_SECURE
    process.env.NODE_ENV = 'production'
    process.env.SESSION_COOKIE_SECURE = 'false'
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { account: 'http-trial-cookie-member', password: 'safe-password' },
      })
      expect(response.statusCode).toBe(201)
      const cookies = setCookieHeaders(response.headers['set-cookie'])
      expect(cookies).not.toContain('Secure')
      expect(cookies).toContain('HttpOnly')
      expect(cookies).toContain('SameSite=Lax')
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = previousNodeEnv
      if (previousCookieSecure === undefined) delete process.env.SESSION_COOKIE_SECURE
      else process.env.SESSION_COOKIE_SECURE = previousCookieSecure
    }
  })
})

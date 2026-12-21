import assert from 'node:assert/strict'
import test from 'node:test'
import Fastify from 'fastify'
import { productionDeveloperHook, productionDeveloperOrigin } from '../src/common/security/production-developer'
import { SessionService } from '../src/auth/session.service'
import type { PrismaService } from '../src/prisma/prisma.service'

test('production developer requests require identity and explicit route permission', async () => {
  const app = Fastify()
  const secret = 'a'.repeat(64)
  app.addHook('onRequest', productionDeveloperHook(secret))
  app.all('/*', (request) => ({ scoped: Boolean(request.productionDeveloper) }))
  const headers = {
    'x-hsd-dev-entry': secret,
    'x-hsd-dev-person': 'a'.repeat(40),
    'x-hsd-dev-account': 'isolated-developer',
    origin: productionDeveloperOrigin,
  }
  try {
    assert.deepEqual((await app.inject({ url: '/api/v1/members/me' })).json(), { scoped: false })
    assert.equal((await app.inject({ url: '/__hsd/environment' })).statusCode, 403)
    assert.deepEqual((await app.inject({ url: '/api/v1/members/me', headers })).json(), { scoped: true })
    assert.equal((await app.inject({ url: '/api/v1/auth/logout', method: 'POST', headers })).statusCode, 200)
    assert.equal((await app.inject({ url: '/api/v1/members/me', method: 'PATCH', headers })).statusCode, 403)
    assert.equal((await app.inject({ url: '/api/v1/admin/members', headers })).statusCode, 403)
    assert.equal((await app.inject({ url: '/api/v1/members/me', headers: { ...headers, origin: 'https://other.example' } })).statusCode, 403)
  } finally {
    await app.close()
  }
})

test('developer session tokens only resolve in their original identity scope', async () => {
  let savedHash = ''
  const prisma = { session: {
    create: async ({ data }: { data: { tokenHash: string } }) => { savedHash = data.tokenHash; return { id: 'sample' } },
    findFirst: async ({ where }: { where: { tokenHash: string } }) => (
      where.tokenHash === savedHash ? { id: 'sample', expiresAt: new Date(), account: {} } : null
    ),
    updateMany: async () => ({ count: 1 }),
  } } as unknown as PrismaService
  const sessions = new SessionService(prisma)
  const created = await sessions.create({ id: 'sample', mustChangePassword: false }, {
    now: new Date(), requestId: 'isolated', sessionScope: 'production-dev:test-identity',
  })
  assert.equal(await sessions.resolve(created.sessionToken), null)
  assert.equal(await sessions.resolve(created.sessionToken, undefined, 'production-dev:other'), null)
  assert.equal((await sessions.resolve(created.sessionToken, undefined, 'production-dev:test-identity'))?.sessionId, 'sample')
})

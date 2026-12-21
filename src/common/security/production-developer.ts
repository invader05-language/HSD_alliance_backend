import { timingSafeEqual } from 'node:crypto'
import type { FastifyReply, FastifyRequest } from 'fastify'

declare module 'fastify' {
  interface FastifyRequest {
    productionDeveloper?: { account: string; scope: string }
  }
}

export const productionDeveloperOrigin = 'https://127.0.0.1:3543'
const accountPattern = /^[A-Za-z0-9._@-]{1,100}$/
const identityPattern = /^[A-Fa-f0-9]{40,64}$/
const reads = [
  /^health\/ready$/,
  /^auth\/session$/,
  /^members\/me$/,
  /^recruitment\/(current|upcoming|applications\/mine)$/,
  /^recruitment\/batches\/[0-9a-f-]{36}\/my-(application|interview-context)$/,
  /^recruitment\/results\/me(?:\/(stages|context|group-codes\/[0-9a-f-]{36}\/image))?$/,
  // Public controllers return the same public projections available on the official site.
  /^public\/(?:members|core-members|centers|content|portal|homepage|projects|activities|galleries|timeline|media|resources)(?:\/[A-Za-z0-9._~%\-]+){0,5}$/,
]
const authWrites = new Set(['/api/v1/auth/login', '/api/v1/auth/logout'])

export function productionDeveloperHook(secret: string | undefined) {
  if (secret && !/^[0-9a-f]{64}$/.test(secret)) throw new Error('Invalid HSD_PRODUCTION_DEV_SECRET')
  const expected = secret ? Buffer.from(secret, 'ascii') : undefined

  return async (request: FastifyRequest, reply: FastifyReply) => {
    const presented = request.headers['x-hsd-dev-entry']
    const path = request.url.split('?', 1)[0]
    const metadata = path === '/__hsd/environment'
    if (presented === undefined && !metadata) return
    const identity = request.headers['x-hsd-dev-person']
    const account = request.headers['x-hsd-dev-account']
    const fail = (code: string) => reply.code(403).header('Cache-Control', 'no-store').send({ code })
    if (!expected || typeof presented !== 'string' || presented.length !== 64 ||
        !/^[0-9a-f]{64}$/.test(presented) || !timingSafeEqual(expected, Buffer.from(presented, 'ascii')) ||
        !['127.0.0.1', '::1'].includes(request.raw.socket.remoteAddress ?? '') ||
        typeof identity !== 'string' || !identityPattern.test(identity) ||
        typeof account !== 'string' || !accountPattern.test(account)) {
      return fail('DEV_ACCESS_DENIED')
    }

    if (request.headers.origin !== undefined && request.headers.origin !== productionDeveloperOrigin) {
      return fail('DEV_ORIGIN_DENIED')
    }
    const get = request.method === 'GET' || request.method === 'HEAD'
    const authWrite = request.method === 'POST' && authWrites.has(path)
    const rest = path.startsWith('/api/v1/') ? path.slice('/api/v1/'.length) : ''
    if (!(get && (metadata || (!/%(?:2f|5c|2e|25)|(?:^|\/)\.{1,2}(?:\/|$)/i.test(rest) && reads.some((route) => route.test(rest))))) &&
        !(authWrite && request.headers.origin === productionDeveloperOrigin)) {
      return fail('DEV_PRODUCTION_READ_ONLY')
    }

    request.productionDeveloper = { account, scope: `production-dev:${identity.toLowerCase()}:${account.toLowerCase()}` }
    reply.header('Cache-Control', 'private, no-store')
  }
}

import { randomBytes } from 'node:crypto'
import type { FastifyReply, FastifyRequest } from 'fastify'

declare module 'fastify' {
  interface FastifyRequest {
    requestId: string
  }
}

const acceptedRequestId = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const uuidFragment = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const opaqueRequestId = () => `req_${randomBytes(16).toString('base64url')}`

export async function configureRequestContext(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const suppliedId = request.headers['x-request-id']
  const requestId =
    typeof suppliedId === 'string' && acceptedRequestId.test(suppliedId) && !uuidFragment.test(suppliedId)
      ? suppliedId
      : opaqueRequestId()

  request.requestId = requestId
  reply.header('X-Request-ID', requestId)
}

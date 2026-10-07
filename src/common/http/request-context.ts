import { randomBytes } from 'node:crypto'
import type { FastifyReply, FastifyRequest } from 'fastify'

declare module 'fastify' {
  interface FastifyRequest {
    requestId: string
  }
}

const opaqueRequestId = () => `req_${randomBytes(16).toString('base64url')}`

export async function configureRequestContext(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const requestId = opaqueRequestId()

  request.requestId = requestId
  reply.header('X-Request-ID', requestId)
}

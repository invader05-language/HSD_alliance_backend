import { timingSafeEqual } from 'node:crypto'
import { CanActivate, type ExecutionContext, Injectable } from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import { PUBLIC_CSRF_EXEMPT_KEY } from '../../auth/decorators/current-account'
import { DomainError } from '../errors/domain-error'
import { productionDeveloperOrigin } from './production-developer'

const unsafeMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
export type CsrfTokenValidator = (
  sessionId: string,
  token: string,
  scope?: string,
) => boolean | Promise<boolean>

@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(
    private readonly allowedOrigin: string,
    private readonly tokenValidator: CsrfTokenValidator = () => false,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (Reflect.getMetadata(PUBLIC_CSRF_EXEMPT_KEY, context.getHandler()) === true) {
      return true
    }
    const request = context.switchToHttp().getRequest<FastifyRequest>()
    const sessionId = this.sessionId(request)
    if (!unsafeMethods.has(request.method) || !sessionId) {
      return true
    }

    const expectedOrigin = request.productionDeveloper ? productionDeveloperOrigin : this.allowedOrigin
    if (request.headers.origin !== expectedOrigin) {
      throw new DomainError(
        'CSRF_ORIGIN_REJECTED',
        '请求来源未获授权',
        403,
      )
    }

    const token = request.headers['x-csrf-token']
    const cookieToken = this.csrfCookie(request)
    if (
      typeof token !== 'string'
      || !cookieToken
      || !sameToken(token, cookieToken)
      || !(await this.tokenValidator(sessionId, token, request.productionDeveloper?.scope))
    ) {
      throw new DomainError('CSRF_TOKEN_INVALID', 'CSRF 令牌无效', 403)
    }

    return true
  }

  private sessionId(request: FastifyRequest): string | undefined {
    if (request.cookies?.hsd_session) return request.cookies.hsd_session
    return /(?:^|;\s*)hsd_session=([^;]*)/.exec(request.headers.cookie ?? '')?.[1]
  }

  private csrfCookie(request: FastifyRequest): string | undefined {
    const matches = [...(request.headers.cookie ?? '').matchAll(/(?:^|;\s*)hsd_csrf=([^;]*)/g)]
    return matches.at(-1)?.[1] ?? request.cookies?.hsd_csrf
  }
}

const sameToken = (left: string, right: string): boolean => {
  const leftBytes = Buffer.from(left)
  const rightBytes = Buffer.from(right)
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes)
}

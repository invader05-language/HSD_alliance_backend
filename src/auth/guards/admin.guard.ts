import { CanActivate, type ExecutionContext, Injectable } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import type { FastifyRequest } from 'fastify'
import { DomainError } from '../../common/errors/domain-error'
import { ADMIN_REQUIRED_KEY } from '../decorators/current-account'

@Injectable()
export class AdminGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<boolean>(ADMIN_REQUIRED_KEY, [
      context.getHandler(),
      context.getClass(),
    ])
    if (!required) return true

    const request = context.switchToHttp().getRequest<FastifyRequest>()
    const account = request.authSession?.account
    if (account?.adminLevel === 'OWNER') return true
    if (account?.adminLevel === 'ADMIN') {
      if (account.adminCenterId) return true
      throw new DomainError('ADMIN_CENTER_SCOPE_REQUIRED', 'Administrator access requires a center scope', 403)
    }
    throw new DomainError('FORBIDDEN', 'Administrator access is required', 403)
  }
}

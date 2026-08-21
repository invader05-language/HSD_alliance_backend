import { CanActivate, type ExecutionContext, Injectable } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import type { FastifyRequest } from 'fastify'
import { DomainError } from '../../common/errors/domain-error'
import { OWNER_REQUIRED_KEY } from '../decorators/current-account'

@Injectable()
export class OwnerGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<boolean>(OWNER_REQUIRED_KEY, [
      context.getHandler(),
      context.getClass(),
    ])
    if (!required) return true

    const request = context.switchToHttp().getRequest<FastifyRequest>()
    if (request.authSession?.account.adminLevel === 'OWNER') return true
    throw new DomainError('OWNER_PERMISSION_REQUIRED', 'Owner permission is required', 403)
  }
}

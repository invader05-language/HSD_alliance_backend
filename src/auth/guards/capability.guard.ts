import { CanActivate, type ExecutionContext, Injectable } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import type { FastifyRequest } from 'fastify'
import { DomainError } from '../../common/errors/domain-error'
import { accountCapabilities } from '../account-capabilities'
import { REQUIRED_CAPABILITIES } from '../decorators/require-capability'

@Injectable()
export class CapabilityGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<string[]>(REQUIRED_CAPABILITIES, [
      context.getHandler(),
      context.getClass(),
    ])
    if (!required?.length) return true

    const request = context.switchToHttp().getRequest<FastifyRequest>()
    const capabilities = request.authSession
      ? accountCapabilities(request.authSession.account)
      : []
    if (required.every((value) => capabilities.includes(value))) return true

    if (required.some((value) => value.startsWith('portal.'))) {
      throw new DomainError('PORTAL_CONTENT_PERMISSION_REQUIRED', 'Portal content permission is required', 403)
    }
    throw new DomainError('FORBIDDEN', 'Required capability is missing', 403)
  }
}

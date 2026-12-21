import { CanActivate, type ExecutionContext, Injectable } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import type { FastifyRequest } from 'fastify'
import { DomainError } from '../../common/errors/domain-error'
import { ALLOW_RESTRICTED_SESSION_KEY } from '../decorators/current-account'
import { SessionService } from '../session.service'

export interface AuthenticatedAccount {
  id: string
  username: string
  adminLevel: string
  adminCenterId: string | null
  adminCenter: {
    id: string
    name: string
    role: 'CENTER_MINISTER'
  } | null
  mustChangePassword: boolean
  person: {
    id: string
    name: string
    status: string
  }
}

export interface AuthenticatedSession {
  sessionId: string
  expiresAt: Date
  account: AuthenticatedAccount
}

declare module 'fastify' {
  interface FastifyRequest {
    authSession?: AuthenticatedSession
  }
}

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly sessions: SessionService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<FastifyRequest>()
    const token = request.cookies?.hsd_session
    if (!token) throw new DomainError('UNAUTHENTICATED', 'Authentication is required', 401)

    const resolved = await this.sessions.resolve(token, undefined, request.productionDeveloper?.scope)
    if (!resolved) throw new DomainError('UNAUTHENTICATED', 'Authentication is required', 401)

    request.authSession = {
      sessionId: resolved.sessionId,
      expiresAt: resolved.expiresAt,
      account: {
        id: resolved.account.id,
        username: resolved.account.username,
        adminLevel: resolved.account.adminLevel,
        adminCenterId: resolved.account.adminCenterId,
        adminCenter: resolved.account.adminLevel === 'ADMIN' && resolved.account.adminCenter
          ? { ...resolved.account.adminCenter, role: 'CENTER_MINISTER' }
          : null,
        mustChangePassword: resolved.account.mustChangePassword,
        person: {
          id: resolved.account.person.id,
          name: resolved.account.person.name,
          status: resolved.account.person.status,
        },
      },
    }

    const allowsRestricted = this.reflector.getAllAndOverride<boolean>(ALLOW_RESTRICTED_SESSION_KEY, [
      context.getHandler(),
      context.getClass(),
    ])
    if (request.authSession.account.mustChangePassword && !allowsRestricted) {
      throw new DomainError('PASSWORD_CHANGE_REQUIRED', 'Password change is required', 403)
    }
    return true
  }
}

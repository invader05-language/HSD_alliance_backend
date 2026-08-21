import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common'
import type { AuthenticatedAccount } from '../guards/session.guard'

export const ALLOW_RESTRICTED_SESSION_KEY = 'auth:allow-restricted-session'
export const ADMIN_REQUIRED_KEY = 'auth:admin-required'
export const OWNER_REQUIRED_KEY = 'auth:owner-required'
export const PUBLIC_CSRF_EXEMPT_KEY = 'auth:public-csrf-exempt'

export const AllowRestrictedSession = () => SetMetadata(ALLOW_RESTRICTED_SESSION_KEY, true)
export const RequireAdmin = () => SetMetadata(ADMIN_REQUIRED_KEY, true)
export const RequireOwner = () => SetMetadata(OWNER_REQUIRED_KEY, true)
export const PublicCsrfExempt = () => SetMetadata(PUBLIC_CSRF_EXEMPT_KEY, true)

export const CurrentAccount = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthenticatedAccount => {
    const request = context.switchToHttp().getRequest<{ authSession: { account: AuthenticatedAccount } }>()
    return request.authSession.account
  },
)

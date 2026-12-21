import { Body, Controller, Get, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { accountCapabilities } from './account-capabilities'
import { DomainError } from '../common/errors/domain-error'
import { AuthService } from './auth.service'
import { AllowRestrictedSession, CurrentAccount, PublicCsrfExempt } from './decorators/current-account'
import { ChangePasswordDto } from './dto/change-password.dto'
import { LoginDto } from './dto/login.dto'
import { type AuthenticatedAccount, SessionGuard } from './guards/session.guard'
import { SessionService } from './session.service'
import { resolveSessionCookieSecure } from './session-cookie-security'

@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
  ) {}

  @Post('login')
  @PublicCsrfExempt()
  @ApiOperation({ summary: 'Log in with a managed account' })
  async login(@Body() input: LoginDto, @Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const developer = request.productionDeveloper
    if (developer && input.account.trim().toLowerCase() !== developer.account.toLowerCase()) {
      throw new DomainError('DEV_ACCOUNT_DENIED', '请使用已绑定的生产账号', 403)
    }
    const session = await this.auth.login(input.account, input.password, requestContext(request), developer ? false : input.rememberMe)
    reply.header('Cache-Control', 'no-store')
    setSessionCookies(reply, session.sessionToken, session.csrfToken, session.expiresAt)
    return sessionResponse(session)
  }

  @Get('session')
  @UseGuards(SessionGuard)
  @AllowRestrictedSession()
  @ApiCookieAuth('sessionCookie')
  @ApiOperation({ summary: 'Read the authenticated session' })
  @ApiOkResponse({ description: 'Authenticated session projection' })
  async session(
    @CurrentAccount() account: AuthenticatedAccount,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store')
    const csrfToken = await this.sessions.refreshCsrfToken(request.authSession!.sessionId, sessionToken(request), undefined, request.productionDeveloper?.scope)
    if (!csrfToken) throw new DomainError('UNAUTHENTICATED', 'Authentication is required', 401)
    setCsrfCookie(reply, csrfToken, request.authSession!.expiresAt)
    return {
      account: {
        id: account.id,
        adminLevel: account.adminLevel,
        adminCenterId: account.adminCenterId,
        adminCenter: account.adminCenter,
        capabilities: accountCapabilities(account),
      },
      person: account.person,
      mustChangePassword: account.mustChangePassword,
    }
  }

  @Post('change-password')
  @UseGuards(SessionGuard)
  @AllowRestrictedSession()
  @ApiCookieAuth('sessionCookie')
  @ApiOperation({ summary: 'Change the authenticated account password' })
  async changePassword(
    @Body() input: ChangePasswordDto,
    @CurrentAccount() account: AuthenticatedAccount,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const session = await this.auth.changePassword(account.id, input.newPassword, requestContext(request))
    reply.header('Cache-Control', 'no-store')
    setSessionCookies(reply, session.sessionToken, session.csrfToken, session.expiresAt)
    return sessionResponse(session)
  }

  @Post('logout')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  @AllowRestrictedSession()
  @ApiCookieAuth('sessionCookie')
  @ApiOperation({ summary: 'Revoke the current session' })
  @ApiNoContentResponse({ description: 'Session revoked' })
  async logout(@Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply): Promise<void> {
    await this.auth.logout(sessionToken(request), requestContext(request))
    clearSessionCookies(reply)
  }

  @Post('logout-all')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  @AllowRestrictedSession()
  @ApiCookieAuth('sessionCookie')
  @ApiOperation({ summary: 'Revoke every session for the authenticated account' })
  @ApiNoContentResponse({ description: 'All sessions revoked' })
  async logoutAll(
    @CurrentAccount() account: AuthenticatedAccount,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<void> {
    await this.auth.logoutAll(account.id, requestContext(request))
    clearSessionCookies(reply)
  }
}

const requestContext = (request: FastifyRequest) => ({
  now: new Date(),
  // Fastify resolves the client address from the trusted local proxy chain.
  // Reading the raw socket here collapses every public request to Nginx's loopback address.
  ipAddress: request.ip,
  userAgent: typeof request.headers['user-agent'] === 'string' ? request.headers['user-agent'] : undefined,
  requestId: request.requestId,
  sessionScope: request.productionDeveloper?.scope,
})

const sessionToken = (request: FastifyRequest): string => {
  const token = request.cookies?.hsd_session
  if (!token) throw new Error('Session guard did not provide a cookie token')
  return token
}

const cookieOptions = () => ({
  httpOnly: true,
  secure: resolveSessionCookieSecure(),
  sameSite: 'lax' as const,
  path: '/',
})

const setSessionCookie = (reply: FastifyReply, token: string, expiresAt: Date): void => {
  reply.setCookie('hsd_session', token, { ...cookieOptions(), expires: expiresAt })
}

const setCsrfCookie = (reply: FastifyReply, token: string, expiresAt: Date): void => {
  reply.setCookie('hsd_csrf', token, { ...cookieOptions(), httpOnly: false, expires: expiresAt })
}

const setSessionCookies = (reply: FastifyReply, sessionToken: string, csrfToken: string, expiresAt: Date): void => {
  setSessionCookie(reply, sessionToken, expiresAt)
  setCsrfCookie(reply, csrfToken, expiresAt)
}

const clearSessionCookies = (reply: FastifyReply): void => {
  reply.clearCookie('hsd_session', cookieOptions())
  reply.clearCookie('hsd_csrf', { ...cookieOptions(), httpOnly: false })
}

const sessionResponse = (session: { mustChangePassword: boolean; csrfToken: string; expiresAt: Date }) => ({
  mustChangePassword: session.mustChangePassword,
  csrfToken: session.csrfToken,
  expiresAt: session.expiresAt,
})

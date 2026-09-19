import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger'
import { CurrentAccount, RequireOwner } from '../auth/decorators/current-account'
import { type AuthenticatedAccount, SessionGuard } from '../auth/guards/session.guard'
import { OwnerGuard } from '../auth/guards/owner.guard'
import { AdminPasswordRecoveryQueryDto } from './dto/admin-password-recovery-query.dto'
import { RejectPasswordRecoveryRequestDto, ResolvePasswordRecoveryRequestDto } from './dto/resolve-password-recovery-request.dto'
import { PasswordRecoveryService } from './password-recovery.service'
import { AccountPasswordResetService } from './account-password-reset.service'

@ApiTags('Password recovery administration')
@ApiCookieAuth('sessionCookie')
@Controller('admin/password-recovery-requests')
@UseGuards(SessionGuard, OwnerGuard)
@RequireOwner()
export class PasswordRecoveryAdminController {
  constructor(
    private readonly service: PasswordRecoveryService,
    private readonly resetService: AccountPasswordResetService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'List password recovery requests' })
  list(@CurrentAccount() account: AuthenticatedAccount, @Query() query: AdminPasswordRecoveryQueryDto) {
    return this.service.list(account.id, query)
  }

  @Get('pending-count')
  @ApiOperation({ summary: 'Read pending password recovery count' })
  async count(@CurrentAccount() account: AuthenticatedAccount) {
    return { count: await this.service.pendingCount(account.id) }
  }

  @Get(':requestId')
  @ApiOperation({ summary: 'Read a password recovery request' })
  detail(@CurrentAccount() account: AuthenticatedAccount, @Param('requestId') requestId: string) {
    return this.service.detail(account.id, requestId)
  }

  @Post(':requestId/reset-to-initial-password')
  @HttpCode(200)
  @ApiOperation({ summary: 'Reset an account to the system initial password' })
  reset(@CurrentAccount() account: AuthenticatedAccount, @Param('requestId') requestId: string, @Body() input: ResolvePasswordRecoveryRequestDto) {
    return this.resetService.reset(account.id, requestId, input)
  }

  @Post(':requestId/reject')
  @HttpCode(200)
  @ApiOperation({ summary: 'Reject a password recovery request' })
  reject(@CurrentAccount() account: AuthenticatedAccount, @Param('requestId') requestId: string, @Body() input: RejectPasswordRecoveryRequestDto) {
    return this.service.reject(account.id, requestId, input.requestVersion, input.resolutionReason)
  }
}

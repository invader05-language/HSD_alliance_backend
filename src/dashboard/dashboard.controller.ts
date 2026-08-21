import { Controller, Get, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger'
import { CurrentAccount, RequireAdmin } from '../auth/decorators/current-account'
import { AdminGuard } from '../auth/guards/admin.guard'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import { SessionGuard } from '../auth/guards/session.guard'
import { DashboardService } from './dashboard.service'
import { DashboardResponseDto } from './dto/dashboard-response.dto'

@ApiTags('Administration dashboard')
@ApiCookieAuth('sessionCookie')
@Controller('admin/dashboard')
@RequireAdmin()
@UseGuards(SessionGuard, AdminGuard)
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get()
  @ApiOperation({ summary: 'Read the capability-filtered authoritative dashboard snapshot' })
  @ApiOkResponse({ type: DashboardResponseDto })
  read(@CurrentAccount() actor: AuthenticatedAccount) {
    return this.dashboard.snapshot(actor)
  }
}

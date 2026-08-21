import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiHeader, ApiOkResponse, ApiTags } from '@nestjs/swagger'
import type { FastifyRequest } from 'fastify'
import { CurrentAccount, RequireAdmin } from '../auth/decorators/current-account'
import { AdminGuard } from '../auth/guards/admin.guard'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import { SessionGuard } from '../auth/guards/session.guard'
import { HonorCommandDto } from './dto/honor.dto'
import { AdminHonorListResponseDto, AdminHonorResponseDto } from './dto/honor-response.dto'
import { HonorsService } from './honors.service'

@ApiTags('Honors') @ApiCookieAuth('sessionCookie') @Controller('admin/honors') @RequireAdmin() @UseGuards(SessionGuard, AdminGuard)
export class HonorsAdminController {
  constructor(private readonly honors: HonorsService) {}
  @Get() @ApiOkResponse({ type: AdminHonorListResponseDto }) list(@CurrentAccount() actor: AuthenticatedAccount) { return this.honors.listAdmin(actor) }
  @Post(':id/approve') @HttpCode(200) @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiOkResponse({ type: AdminHonorResponseDto })
  approve(@CurrentAccount() actor: AuthenticatedAccount, @Param('id', ParseUUIDPipe) id: string, @Body() input: HonorCommandDto, @Req() req: FastifyRequest) { return this.honors.approve({ ...actor, requestId: req.requestId }, id, input) }
}

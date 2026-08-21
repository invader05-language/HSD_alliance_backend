import { Body, Controller, Get, HttpCode, Post, Put, Req, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger'
import type { FastifyRequest } from 'fastify'
import { CurrentAccount, RequireAdmin } from '../auth/decorators/current-account'
import { RequireCapability } from '../auth/decorators/require-capability'
import { AdminGuard } from '../auth/guards/admin.guard'
import { CapabilityGuard } from '../auth/guards/capability.guard'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import { SessionGuard } from '../auth/guards/session.guard'
import { PublishPortalConfigurationDto, SavePortalConfigurationDto } from './dto/portal-command.dto'
import { AdminPortalConfigurationResponseDto, PublishedPortalConfigurationResponseDto } from './dto/portal-response.dto'
import { PortalService } from './portal.service'

@ApiTags('Portal configuration administration')
@ApiCookieAuth('sessionCookie')
@Controller('admin/portal/configuration')
@RequireAdmin()
@UseGuards(SessionGuard, AdminGuard, CapabilityGuard)
export class PortalAdminController {
  constructor(private readonly portal: PortalService) {}

  @Get('draft')
  @RequireCapability('portal.configure')
  @ApiOperation({ summary: 'Read the global portal configuration draft' })
  @ApiOkResponse({ type: AdminPortalConfigurationResponseDto })
  draft(@CurrentAccount() actor: AuthenticatedAccount) {
    return this.portal.readDraft(actor.id)
  }

  @Put('draft')
  @RequireCapability('portal.configure')
  @HttpCode(200)
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOperation({ summary: 'Atomically replace the global portal configuration draft' })
  @ApiOkResponse({ type: AdminPortalConfigurationResponseDto })
  save(@CurrentAccount() actor: AuthenticatedAccount,
    @Body() input: SavePortalConfigurationDto, @Req() request: FastifyRequest) {
    return this.portal.saveDraft({ id: actor.id, requestId: request.requestId }, input)
  }

  @Get('preview')
  @RequireCapability('portal.configure')
  @ApiOperation({ summary: 'Preview the global portal configuration draft' })
  @ApiOkResponse({ type: AdminPortalConfigurationResponseDto })
  preview(@CurrentAccount() actor: AuthenticatedAccount) {
    return this.portal.readDraft(actor.id)
  }

  @Post('publish')
  @RequireCapability('portal.publish')
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOperation({ summary: 'Publish the global portal configuration draft' })
  @ApiCreatedResponse({ type: PublishedPortalConfigurationResponseDto })
  publish(@CurrentAccount() actor: AuthenticatedAccount,
    @Body() input: PublishPortalConfigurationDto, @Req() request: FastifyRequest) {
    return this.portal.publishDraft({ id: actor.id, requestId: request.requestId }, input)
  }
}

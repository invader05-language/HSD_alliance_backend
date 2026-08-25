import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Req, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiTags } from '@nestjs/swagger'
import type { FastifyRequest } from 'fastify'
import { CurrentAccount, RequireAdmin } from '../auth/decorators/current-account'
import { RequireCapability } from '../auth/decorators/require-capability'
import { AdminGuard } from '../auth/guards/admin.guard'
import { CapabilityGuard } from '../auth/guards/capability.guard'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import { SessionGuard } from '../auth/guards/session.guard'
import { CreateHelpDto, PublishHelpDto, UpdateHelpDraftDto } from './dto/help.dto'
import { AdminHelpListResponseDto, AdminHelpResponseDto } from './dto/help-response.dto'
import { HelpService } from './help.service'
import { HelpRetiredGuard } from './help-retired.guard'

@ApiTags('Help administration') @ApiCookieAuth('sessionCookie') @Controller('admin/help') @RequireAdmin() @UseGuards(HelpRetiredGuard, SessionGuard, AdminGuard, CapabilityGuard)
export class HelpAdminController {
  constructor(private readonly help: HelpService) {}
  @Get() @RequireCapability('portal.configure') @ApiOkResponse({ type: AdminHelpListResponseDto }) list(@CurrentAccount() actor: AuthenticatedAccount) { return this.help.listAdmin(actor.id) }
  @Post() @RequireCapability('portal.configure') @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiCreatedResponse({ type: AdminHelpResponseDto }) create(@CurrentAccount() actor: AuthenticatedAccount, @Body() input: CreateHelpDto, @Req() request: FastifyRequest) { return this.help.create({ id: actor.id, requestId: request.requestId }, input) }
  @Patch(':id/draft') @RequireCapability('portal.configure') @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiOkResponse({ type: AdminHelpResponseDto }) update(@CurrentAccount() actor: AuthenticatedAccount, @Param('id', ParseUUIDPipe) id: string, @Body() input: UpdateHelpDraftDto, @Req() request: FastifyRequest) { return this.help.updateDraft({ id: actor.id, requestId: request.requestId }, id, input) }
  @Post(':id/publish') @RequireCapability('portal.publish') @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiCreatedResponse({ type: AdminHelpResponseDto }) publish(@CurrentAccount() actor: AuthenticatedAccount, @Param('id', ParseUUIDPipe) id: string, @Body() input: PublishHelpDto, @Req() request: FastifyRequest) { return this.help.publish({ id: actor.id, requestId: request.requestId }, id, input) }
}

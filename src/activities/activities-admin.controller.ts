import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Req, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiTags } from '@nestjs/swagger'
import type { FastifyRequest } from 'fastify'
import { CurrentAccount, RequireAdmin } from '../auth/decorators/current-account'
import { AdminGuard } from '../auth/guards/admin.guard'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import { SessionGuard } from '../auth/guards/session.guard'
import { ActivitiesService } from './activities.service'
import { ActivityCommandDto, ActivityOfflineDto, CreateActivityDto, UpdateActivityDto } from './dto/activity.dto'
import { AdminActivityListResponseDto, AdminActivityResponseDto } from './dto/activity-response.dto'

@ApiTags('Activities') @ApiCookieAuth('sessionCookie') @Controller('admin/activities') @RequireAdmin() @UseGuards(SessionGuard, AdminGuard)
export class ActivitiesAdminController {
  constructor(private readonly activities: ActivitiesService) {}
  @Get() @ApiOkResponse({ type: AdminActivityListResponseDto }) list(@CurrentAccount() actor: AuthenticatedAccount) { return this.activities.listForAdmin(actor.id) }
  @Get(':id') @ApiOkResponse({ type: AdminActivityResponseDto }) detail(@CurrentAccount() actor: AuthenticatedAccount, @Param('id', ParseUUIDPipe) id: string) { return this.activities.detailForAdmin(actor.id, id) }
  @Post() @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiCreatedResponse({ type: AdminActivityResponseDto }) create(@CurrentAccount() actor: AuthenticatedAccount, @Body() input: CreateActivityDto, @Req() req: FastifyRequest) { return this.activities.create({ id: actor.id, requestId: req.requestId }, input) }
  @Patch(':id') @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiOkResponse({ type: AdminActivityResponseDto }) update(@CurrentAccount() actor: AuthenticatedAccount, @Param('id', ParseUUIDPipe) id: string, @Body() input: UpdateActivityDto, @Req() req: FastifyRequest) { return this.activities.update({ id: actor.id, requestId: req.requestId }, id, input) }
  @Post(':id/publish') @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiCreatedResponse({ type: AdminActivityResponseDto }) publish(@CurrentAccount() actor: AuthenticatedAccount, @Param('id', ParseUUIDPipe) id: string, @Body() input: ActivityCommandDto, @Req() req: FastifyRequest) { return this.activities.publish({ id: actor.id, requestId: req.requestId }, id, input) }
  @Post(':id/registration/open') @HttpCode(200) @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiOkResponse({ type: AdminActivityResponseDto }) open(@CurrentAccount() actor: AuthenticatedAccount, @Param('id', ParseUUIDPipe) id: string, @Body() input: ActivityCommandDto, @Req() req: FastifyRequest) { return this.activities.transitionRegistration({ id: actor.id, requestId: req.requestId }, id, input, true) }
  @Post(':id/registration/close') @HttpCode(200) @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiOkResponse({ type: AdminActivityResponseDto }) close(@CurrentAccount() actor: AuthenticatedAccount, @Param('id', ParseUUIDPipe) id: string, @Body() input: ActivityCommandDto, @Req() req: FastifyRequest) { return this.activities.transitionRegistration({ id: actor.id, requestId: req.requestId }, id, input, false) }
  @Post(':id/offline') @HttpCode(200) @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiOkResponse({ type: AdminActivityResponseDto }) offline(@CurrentAccount() actor: AuthenticatedAccount, @Param('id', ParseUUIDPipe) id: string, @Body() input: ActivityOfflineDto, @Req() req: FastifyRequest) { return this.activities.offline({ id: actor.id, requestId: req.requestId }, id, input) }
}

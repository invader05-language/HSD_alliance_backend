import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiTags } from '@nestjs/swagger'
import type { FastifyRequest } from 'fastify'
import { CurrentAccount, RequireAdmin } from '../auth/decorators/current-account'
import { AdminGuard } from '../auth/guards/admin.guard'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import { SessionGuard } from '../auth/guards/session.guard'
import { CreateResourceDto, CreateResourceVersionDto, ResourceCommandDto, ResourceOfflineDto } from './dto/resource.dto'
import { AdminResourceListResponseDto, AdminResourceResponseDto, AdminResourceVersionListResponseDto, AdminResourceVersionResponseDto } from './dto/resource-response.dto'
import { ListAdminResourcesDto } from './dto/list-admin-resources.dto'
import { ResourcesService } from './resources.service'

@ApiTags('Resources') @ApiCookieAuth('sessionCookie') @Controller('admin/resources') @RequireAdmin() @UseGuards(SessionGuard, AdminGuard)
export class ResourcesAdminController {
  constructor(private readonly resources: ResourcesService) {}
  @Get() @ApiOkResponse({ type: AdminResourceListResponseDto }) list(@CurrentAccount() actor: AuthenticatedAccount, @Query() query: ListAdminResourcesDto) { return this.resources.listAdminResources(actor.id, query) }
  @Get(':id') @ApiOkResponse({ type: AdminResourceResponseDto }) detail(@CurrentAccount() actor: AuthenticatedAccount, @Param('id', ParseUUIDPipe) id: string) { return this.resources.adminDetail(actor.id, id) }
  @Post() @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiCreatedResponse({ type: AdminResourceResponseDto }) create(@CurrentAccount() actor: AuthenticatedAccount, @Body() input: CreateResourceDto, @Req() req: FastifyRequest) { return this.resources.create({ id: actor.id, requestId: req.requestId }, input) }
  @Post(':id/versions') @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiCreatedResponse({ type: AdminResourceVersionResponseDto }) appendVersion(@CurrentAccount() actor: AuthenticatedAccount, @Param('id', ParseUUIDPipe) id: string, @Body() input: CreateResourceVersionDto, @Req() req: FastifyRequest) { return this.resources.appendVersion({ id: actor.id, requestId: req.requestId }, id, input) }
  @Get(':id/versions') @ApiOkResponse({ type: AdminResourceVersionListResponseDto }) versions(@CurrentAccount() actor: AuthenticatedAccount, @Param('id', ParseUUIDPipe) id: string) { return this.resources.versionHistory(actor.id, id) }
  @Post(':id/publish') @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiCreatedResponse({ type: AdminResourceResponseDto }) publish(@CurrentAccount() actor: AuthenticatedAccount, @Param('id', ParseUUIDPipe) id: string, @Body() input: ResourceCommandDto, @Req() req: FastifyRequest) { return this.resources.publish({ id: actor.id, requestId: req.requestId }, id, input) }
  @Post(':id/offline') @HttpCode(200) @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiOkResponse({ type: AdminResourceResponseDto }) offline(@CurrentAccount() actor: AuthenticatedAccount, @Param('id', ParseUUIDPipe) id: string, @Body() input: ResourceOfflineDto, @Req() req: FastifyRequest) { return this.resources.offline({ id: actor.id, requestId: req.requestId }, id, input) }
}

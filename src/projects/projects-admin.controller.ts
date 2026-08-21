import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Req, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiTags } from '@nestjs/swagger'
import type { FastifyRequest } from 'fastify'
import { CurrentAccount, RequireAdmin } from '../auth/decorators/current-account'
import { AdminGuard } from '../auth/guards/admin.guard'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import { SessionGuard } from '../auth/guards/session.guard'
import { CreateProjectDto, ProjectCommandDto, ProjectOfflineDto, UpdateProjectDto } from './dto/project.dto'
import { AdminProjectListResponseDto, AdminProjectResponseDto } from './dto/project-response.dto'
import { ProjectsService } from './projects.service'

@ApiTags('Projects') @ApiCookieAuth('sessionCookie') @Controller('admin/projects') @RequireAdmin() @UseGuards(SessionGuard, AdminGuard)
export class ProjectsAdminController {
  constructor(private readonly projects: ProjectsService) {}
  @Get() @ApiOkResponse({ type: AdminProjectListResponseDto }) list(@CurrentAccount() actor: AuthenticatedAccount) { return this.projects.listForAdmin(actor.id) }
  @Get(':id') @ApiOkResponse({ type: AdminProjectResponseDto }) detail(@CurrentAccount() actor: AuthenticatedAccount, @Param('id', ParseUUIDPipe) id: string) { return this.projects.detailForAdmin(actor.id, id) }
  @Post() @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiCreatedResponse({ type: AdminProjectResponseDto }) create(@CurrentAccount() actor: AuthenticatedAccount, @Body() input: CreateProjectDto, @Req() req: FastifyRequest) { return this.projects.create({ id: actor.id, requestId: req.requestId }, input) }
  @Patch(':id') @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiOkResponse({ type: AdminProjectResponseDto }) update(@CurrentAccount() actor: AuthenticatedAccount, @Param('id', ParseUUIDPipe) id: string, @Body() input: UpdateProjectDto, @Req() req: FastifyRequest) { return this.projects.update({ id: actor.id, requestId: req.requestId }, id, input) }
  @Post(':id/publish') @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiCreatedResponse({ type: AdminProjectResponseDto }) publish(@CurrentAccount() actor: AuthenticatedAccount, @Param('id', ParseUUIDPipe) id: string, @Body() input: ProjectCommandDto, @Req() req: FastifyRequest) { return this.projects.publish({ id: actor.id, requestId: req.requestId }, id, input) }
  @Post(':id/offline') @HttpCode(200) @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiOkResponse({ type: AdminProjectResponseDto }) offline(@CurrentAccount() actor: AuthenticatedAccount, @Param('id', ParseUUIDPipe) id: string, @Body() input: ProjectOfflineDto, @Req() req: FastifyRequest) { return this.projects.offline({ id: actor.id, requestId: req.requestId }, id, input) }
}

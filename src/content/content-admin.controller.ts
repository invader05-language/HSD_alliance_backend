import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger'
import type { FastifyRequest } from 'fastify'
import { CurrentAccount, RequireAdmin } from '../auth/decorators/current-account'
import { AdminGuard } from '../auth/guards/admin.guard'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import { SessionGuard } from '../auth/guards/session.guard'
import { ContentService } from './content.service'
import { ContentCommandDto, PublishContentDto, ReasonedContentCommandDto } from './dto/content-command.dto'
import { CreateContentDto } from './dto/create-content.dto'
import { UpdateContentDto } from './dto/update-content.dto'
import { AdminContentListResponseDto, AdminContentResponseDto } from './dto/content-response.dto'
import { ListAdminContentDto } from './dto/list-admin-content.dto'

@ApiTags('Content administration')
@ApiCookieAuth('sessionCookie')
@Controller('admin/content')
@RequireAdmin()
@UseGuards(SessionGuard, AdminGuard)
export class ContentAdminController {
  constructor(private readonly content: ContentService) {}

  @Get()
  @ApiOperation({ summary: 'List content visible to the live administrator scope' })
  @ApiOkResponse({ type: AdminContentListResponseDto })
  list(@CurrentAccount() actor: AuthenticatedAccount, @Query() query: ListAdminContentDto) {
    return this.content.listAdminContent(actor.id, query)
  }

  @Get(':contentId')
  @ApiOperation({ summary: 'Read an editable content detail in the live administrator scope' })
  @ApiOkResponse({ type: AdminContentResponseDto })
  detail(@CurrentAccount() actor: AuthenticatedAccount, @Param('contentId', ParseUUIDPipe) contentId: string) {
    return this.content.adminDetail(actor.id, contentId)
  }

  @Post()
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOperation({ summary: 'Create a manual content draft and its first working revision' })
  @ApiCreatedResponse({ description: 'Versioned content draft', type: AdminContentResponseDto })
  create(
    @CurrentAccount() actor: AuthenticatedAccount,
    @Body() input: CreateContentDto,
    @Req() request: FastifyRequest,
  ) {
    return this.content.createManualContentDraft({ id: actor.id, requestId: request.requestId }, input)
  }

  @Patch(':contentId')
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOperation({ summary: 'Append and select a new immutable working revision' })
  @ApiOkResponse({ description: 'Updated working revision', type: AdminContentResponseDto })
  update(@CurrentAccount() actor: AuthenticatedAccount, @Param('contentId', ParseUUIDPipe) contentId: string,
    @Body() input: UpdateContentDto, @Req() request: FastifyRequest) {
    return this.content.updateContentDraft({ id: actor.id, requestId: request.requestId }, contentId, input)
  }

  @Get(':contentId/preview')
  @ApiOperation({ summary: 'Preview the current working revision' })
  @ApiOkResponse({ type: AdminContentResponseDto })
  preview(@CurrentAccount() actor: AuthenticatedAccount, @Param('contentId', ParseUUIDPipe) contentId: string) {
    return this.content.preview(actor.id, contentId)
  }

  @Post(':contentId/submit-review')
  @HttpCode(200)
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOperation({ summary: 'Submit a draft working revision for review' })
  @ApiOkResponse({ type: AdminContentResponseDto })
  submit(@CurrentAccount() actor: AuthenticatedAccount, @Param('contentId', ParseUUIDPipe) contentId: string,
    @Body() input: ContentCommandDto, @Req() request: FastifyRequest) {
    return this.content.submitContentForReview({ id: actor.id, requestId: request.requestId }, contentId, input)
  }

  @Post(':contentId/return-draft')
  @HttpCode(200)
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOperation({ summary: 'Return reviewed content to draft with an owner reason' })
  @ApiOkResponse({ type: AdminContentResponseDto })
  returnDraft(@CurrentAccount() actor: AuthenticatedAccount, @Param('contentId', ParseUUIDPipe) contentId: string,
    @Body() input: ReasonedContentCommandDto, @Req() request: FastifyRequest) {
    return this.content.returnContentToDraft({ id: actor.id, requestId: request.requestId }, contentId, input)
  }

  @Post(':contentId/approve-publication')
  @HttpCode(200)
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOperation({ summary: 'Approve the reviewed working revision for publication' })
  @ApiOkResponse({ type: AdminContentResponseDto })
  approve(@CurrentAccount() actor: AuthenticatedAccount, @Param('contentId', ParseUUIDPipe) contentId: string,
    @Body() input: ContentCommandDto, @Req() request: FastifyRequest) {
    return this.content.approveContentForPublication({ id: actor.id, requestId: request.requestId }, contentId, input)
  }

  @Post(':contentId/publish')
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOperation({ summary: 'Publish exactly the approved working revision with explicit confirmation' })
  @ApiCreatedResponse({ type: AdminContentResponseDto })
  publish(
    @CurrentAccount() actor: AuthenticatedAccount,
    @Param('contentId', ParseUUIDPipe) contentId: string,
    @Body() input: PublishContentDto,
    @Req() request: FastifyRequest,
  ) {
    return this.content.publishContent({ id: actor.id, requestId: request.requestId }, contentId, input)
  }

  @Post(':contentId/publish-direct')
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOperation({ summary: '让联盟总负责人直接发布自己创建的草稿，跳过自审流程' })
  @ApiCreatedResponse({ type: AdminContentResponseDto })
  publishDirect(
    @CurrentAccount() actor: AuthenticatedAccount,
    @Param('contentId', ParseUUIDPipe) contentId: string,
    @Body() input: PublishContentDto,
    @Req() request: FastifyRequest,
  ) {
    return this.content.publishContentDirect({ id: actor.id, requestId: request.requestId }, contentId, input)
  }

  @Post(':contentId/offline')
  @HttpCode(200)
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOperation({ summary: 'Take published content offline with an owner reason' })
  @ApiOkResponse({ type: AdminContentResponseDto })
  offline(@CurrentAccount() actor: AuthenticatedAccount, @Param('contentId', ParseUUIDPipe) contentId: string,
    @Body() input: ReasonedContentCommandDto, @Req() request: FastifyRequest) {
    return this.content.unpublishContent({ id: actor.id, requestId: request.requestId }, contentId, input)
  }
}

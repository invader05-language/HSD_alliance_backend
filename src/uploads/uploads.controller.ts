import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, Res, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiTags } from '@nestjs/swagger'
import type { FastifyRequest } from 'fastify'
import type { FastifyReply } from 'fastify'
import { CurrentAccount, RequireAdmin } from '../auth/decorators/current-account'
import { AdminGuard } from '../auth/guards/admin.guard'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import { SessionGuard } from '../auth/guards/session.guard'
import { CompleteUploadDto, CreateUploadIntentDto, UploadIntentResponseDto, UploadListResponseDto, UploadResponseDto } from './dto/upload.dto'
import { ListAdminUploadsDto } from './dto/list-admin-uploads.dto'
import { UploadsService } from './uploads.service'

@ApiTags('Direct uploads')
@ApiCookieAuth('sessionCookie')
@Controller('admin/uploads')
@RequireAdmin()
@UseGuards(SessionGuard, AdminGuard)
export class UploadsController {
  constructor(private readonly uploads: UploadsService) {}

  @Get() @ApiOkResponse({ type: UploadListResponseDto })
  list(@CurrentAccount() actor: AuthenticatedAccount, @Query() query: ListAdminUploadsDto) {
    return this.uploads.list(actor.id, query)
  }

  @Post('intents') @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiCreatedResponse({ type: UploadIntentResponseDto })
  create(@CurrentAccount() actor: AuthenticatedAccount, @Body() input: CreateUploadIntentDto, @Req() request: FastifyRequest) {
    return this.uploads.createIntent({ id: actor.id, requestId: request.requestId }, input)
  }

  @Post(':uploadId/complete') @HttpCode(200) @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOkResponse({ type: UploadResponseDto })
  complete(@CurrentAccount() actor: AuthenticatedAccount, @Param('uploadId', ParseUUIDPipe) uploadId: string,
    @Body() input: CompleteUploadDto, @Req() request: FastifyRequest) {
    return this.uploads.complete({ id: actor.id, requestId: request.requestId }, uploadId, input)
  }

  @Get(':uploadId') @ApiOkResponse({ type: UploadResponseDto })
  get(@CurrentAccount() actor: AuthenticatedAccount, @Param('uploadId', ParseUUIDPipe) uploadId: string) {
    return this.uploads.get(actor.id, uploadId)
  }

  @Get(':uploadId/preview')
  async preview(@CurrentAccount() actor: AuthenticatedAccount, @Param('uploadId', ParseUUIDPipe) uploadId: string,
    @Res() reply: FastifyReply) {
    const object = await this.uploads.privatePreview(actor.id, uploadId)
    return reply.code(200).header('Cache-Control', 'no-store')
      .header('Content-Length', object.contentLength)
      .type(object.mimeType)
      .send(object.stream)
  }

  @Get(':uploadId/thumbnail')
  async thumbnail(@CurrentAccount() actor: AuthenticatedAccount, @Param('uploadId', ParseUUIDPipe) uploadId: string,
    @Res() reply: FastifyReply) {
    const object = await this.uploads.privatePreview(actor.id, uploadId, true)
    return reply.code(200).header('Cache-Control', 'private, max-age=300')
      .header('Content-Length', object.contentLength)
      .type(object.mimeType)
      .send(object.stream)
  }
}

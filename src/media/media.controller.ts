import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Req, Res, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiTags } from '@nestjs/swagger'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { CurrentAccount, RequireAdmin } from '../auth/decorators/current-account'
import { AdminGuard } from '../auth/guards/admin.guard'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import { SessionGuard } from '../auth/guards/session.guard'
import { ObjectStorageReader } from './object-storage-reader.service'
import { CreateMediaAttachmentDto, MediaAttachmentResponseDto, UpdateMediaAttachmentDto } from './dto/media-attachment.dto'
import { MediaService } from './media.service'

@ApiTags('Media attachments')
@ApiCookieAuth('sessionCookie')
@Controller('admin/media/attachments')
@RequireAdmin()
@UseGuards(SessionGuard, AdminGuard)
export class MediaController {
  constructor(private readonly media: MediaService) {}
  @Post() @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiCreatedResponse({ type: MediaAttachmentResponseDto })
  bind(@CurrentAccount() actor: AuthenticatedAccount, @Body() input: CreateMediaAttachmentDto, @Req() request: FastifyRequest) {
    return this.media.bind({ id: actor.id, requestId: request.requestId }, input)
  }
  @Patch(':id') @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiOkResponse({ type: MediaAttachmentResponseDto })
  update(@CurrentAccount() actor: AuthenticatedAccount, @Param('id', ParseUUIDPipe) id: string, @Body() input: UpdateMediaAttachmentDto, @Req() request: FastifyRequest) {
    return this.media.update({ id: actor.id, requestId: request.requestId }, id, input)
  }
}

@ApiTags('Public media')
@Controller('public/media')
export class PublicMediaController {
  constructor(private readonly media: MediaService, private readonly reader: ObjectStorageReader) {}
  @Get(':publicToken') redirect(@Param('publicToken') token: string, @Res() reply: FastifyReply) { return this.send(token, false, reply) }
  @Get(':publicToken/thumbnail') thumbnail(@Param('publicToken') token: string, @Res() reply: FastifyReply) { return this.send(token, true, reply) }
  private async send(token: string, thumbnail: boolean, reply: FastifyReply) {
    const variant = await this.media.publicVariant(token, thumbnail)
    const object = await this.reader.read(variant.objectKey)
    return reply.header('Cache-Control', 'public, max-age=300')
      .header('Cross-Origin-Resource-Policy', 'cross-origin')
      .header('Content-Length', object.contentLength)
      .type(variant.mimeType || object.mimeType)
      .send(object.stream)
  }
}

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
  @Get(':publicToken') redirect(@Param('publicToken') token: string, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { return this.send(token, false, request, reply) }
  @Get(':publicToken/thumbnail') thumbnail(@Param('publicToken') token: string, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { return this.send(token, true, request, reply) }
  private async send(token: string, thumbnail: boolean, request: FastifyRequest, reply: FastifyReply) {
    const variant = await this.media.publicVariant(token, thumbnail)
    const object = await this.reader.read(variant.objectKey)
    const cacheControl = 'public, max-age=31536000, immutable'
    const etag = object.etag
    const ifNoneMatch = request.headers['if-none-match']
    if (etag && typeof ifNoneMatch === 'string' && ifNoneMatch.split(',').map((value) => value.trim()).includes(etag)) {
      object.stream.destroy()
      return reply.code(304).header('Cache-Control', cacheControl).header('ETag', etag).send()
    }
    let response = reply.header('Cache-Control', cacheControl)
      .header('Cross-Origin-Resource-Policy', 'cross-origin')
      .header('Content-Length', object.contentLength)
      .type(variant.mimeType || object.mimeType)
    if (etag) response = response.header('ETag', etag)
    if (object.lastModified) response = response.header('Last-Modified', object.lastModified)
    return response.send(object.stream)
  }
}

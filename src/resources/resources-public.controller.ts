import { Controller, Get, Param, Req, Res, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiOkResponse, ApiProduces, ApiTags } from '@nestjs/swagger'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { SessionGuard } from '../auth/guards/session.guard'
import { SessionService } from '../auth/session.service'
import { ObjectStorageReader } from '../media/object-storage-reader.service'
import { PublicResourceListResponseDto, PublicResourceResponseDto } from './dto/resource-response.dto'
import { ResourcesService } from './resources.service'

@ApiTags('Resources') @Controller('public/resources')
export class ResourcesPublicController {
  constructor(private readonly resources: ResourcesService, private readonly sessions: SessionService, private readonly reader: ObjectStorageReader) {}
  @Get() @ApiOkResponse({ type: PublicResourceListResponseDto }) list() { return this.resources.publicList() }
  @Get(':slug/versions/:versionLabel/variant') @UseGuards(SessionGuard) @ApiCookieAuth('sessionCookie') @ApiProduces('application/octet-stream') @ApiOkResponse({ description: 'Authenticated member resource safe variant' }) async memberVariant(@Param('slug') slug: string, @Param('versionLabel') versionLabel: string, @Res() reply: FastifyReply) {
    const variant = await this.resources.memberVariant(slug, versionLabel)
    const object = await this.reader.read(variant.objectKey)
    return reply.header('Cache-Control', 'private, no-store').header('Content-Length', object.contentLength).type(variant.mimeType || object.mimeType).send(object.stream)
  }
  @Get(':slug/versions/:versionLabel') @ApiCookieAuth('sessionCookie') @ApiOkResponse({ type: PublicResourceResponseDto }) async version(@Param('slug') slug: string, @Param('versionLabel') versionLabel: string, @Req() req: FastifyRequest) { return this.resources.publicVersion(slug, versionLabel, Boolean(req.cookies?.hsd_session && await this.sessions.resolve(req.cookies.hsd_session, undefined, req.productionDeveloper?.scope))) }
  @Get(':slug') @ApiOkResponse({ type: PublicResourceResponseDto }) detail(@Param('slug') slug: string) { return this.resources.publicDetail(slug) }
}

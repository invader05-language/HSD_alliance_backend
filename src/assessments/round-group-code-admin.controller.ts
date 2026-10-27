import { Body, Controller, Get, Param, ParseIntPipe, ParseUUIDPipe, ParseBoolPipe, Post, Put, Query, Req, Res, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiQuery, ApiTags, OmitType } from '@nestjs/swagger'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { CurrentAccount, RequireAdmin } from '../auth/decorators/current-account'
import { AdminGuard } from '../auth/guards/admin.guard'
import { SessionGuard, type AuthenticatedAccount } from '../auth/guards/session.guard'
import { UploadsService } from '../uploads/uploads.service'
import { CreateUploadIntentDto, UploadIntentResponseDto } from '../uploads/dto/upload.dto'
import { RoundGroupCodeService } from './round-group-code.service'
import { BindRoundGroupCodeDto } from './dto/bind-round-group-code.dto'
import { GroupCodeListDto, GroupCodeReferenceDto } from './dto/round-group-code-response.dto'

const configPath = 'centers/:centerId/assessment-rounds/:round/group-code'
export class CreateGroupCodeUploadDto extends OmitType(CreateUploadIntentDto, ['centerId'] as const) {}
@ApiTags('Assessment group codes') @ApiCookieAuth('sessionCookie')
@Controller('admin/recruitment/batches/:batchId') @RequireAdmin() @UseGuards(SessionGuard, AdminGuard)
export class RoundGroupCodeAdminController {
  constructor(private readonly codes: RoundGroupCodeService, private readonly uploads: UploadsService) {}
  @Get('assessment-group-codes') @ApiOkResponse({ type: GroupCodeListDto })
  @ApiQuery({ name: 'includeUploadMetadata', required: false, type: Boolean })
  list(@CurrentAccount() actor: AuthenticatedAccount, @Param('batchId', ParseUUIDPipe) batchId: string,
    @Query('includeUploadMetadata', new ParseBoolPipe({ optional: true })) includeUploadMetadata?: boolean) { return this.codes.list(actor.id, batchId, includeUploadMetadata === true) }

  @Post(configPath + '/uploads') @ApiCreatedResponse({ type: UploadIntentResponseDto }) @ApiHeader({ name: 'X-CSRF-Token', required: true })
  async upload(@CurrentAccount() actor: AuthenticatedAccount, @Param('batchId', ParseUUIDPipe) batchId: string,
    @Param('centerId', ParseUUIDPipe) centerId: string, @Param('round', ParseIntPipe) round: number, @Body() input: CreateGroupCodeUploadDto, @Req() request: FastifyRequest) {
    await this.codes.authorizeUpload(actor.id, batchId, centerId, round)
    return this.uploads.createGroupCodeIntent({ id: actor.id, requestId: request.requestId }, { ...input, centerId }, batchId, round)
  }
  @Put(configPath) @ApiOkResponse({ type: GroupCodeReferenceDto }) @ApiHeader({ name: 'X-CSRF-Token', required: true })
  bind(@CurrentAccount() actor: AuthenticatedAccount, @Param('batchId', ParseUUIDPipe) batchId: string,
    @Param('centerId', ParseUUIDPipe) centerId: string, @Param('round', ParseIntPipe) round: number, @Body() input: BindRoundGroupCodeDto, @Req() request: FastifyRequest) {
    return this.codes.bind({ id: actor.id, requestId: request.requestId }, batchId, centerId, round, input)
  }
  @Get(configPath + '/image')
  async image(@CurrentAccount() actor: AuthenticatedAccount, @Param('batchId', ParseUUIDPipe) batchId: string,
    @Param('centerId', ParseUUIDPipe) centerId: string, @Param('round', ParseIntPipe) round: number,
    @Query('version') version: string | undefined, @Res() reply: FastifyReply) {
    const image = await this.codes.adminImage(actor.id, batchId, centerId, round, version === undefined ? undefined : Number(version))
    return reply.header('Cache-Control', 'private, no-store').header('Vary', 'Cookie').header('X-Content-Type-Options', 'nosniff').type(image.mimeType).header('Content-Length', image.contentLength).send(image.stream)
  }
}

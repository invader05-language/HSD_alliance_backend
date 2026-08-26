import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Req, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger'
import { CurrentAccount } from '../auth/decorators/current-account'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import type { FastifyRequest } from 'fastify'
import { SessionGuard } from '../auth/guards/session.guard'
import { UpdateMyProfileDto } from './dto/update-my-profile.dto'
import { CreateMemberAvatarUploadIntentDto } from './dto/member-avatar-upload.dto'
import { MembersService } from './members.service'
import { CompleteUploadDto, MemberAvatarUploadResponseDto, UploadIntentResponseDto } from '../uploads/dto/upload.dto'
import { UploadsService } from '../uploads/uploads.service'

@ApiTags('Members')
@ApiCookieAuth('sessionCookie')
@UseGuards(SessionGuard)
@Controller('members')
export class MembersController {
  constructor(private readonly members: MembersService, private readonly uploads: UploadsService) {}

  @Get('me')
  @ApiOperation({ summary: 'Read the authenticated member profile' })
  me(@CurrentAccount() account: AuthenticatedAccount) {
    return this.members.getMyProfile(account.person.id)
  }

  @Patch('me')
  @ApiOperation({ summary: 'Update safe fields of the authenticated member profile' })
  updateMe(
    @CurrentAccount() account: AuthenticatedAccount,
    @Body() input: UpdateMyProfileDto,
    @Req() request: FastifyRequest,
  ) {
    return this.members.updateMyProfile(account.id, account.person.id, request.requestId, input)
  }

  @Post('me/avatar/uploads/intents')
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiCreatedResponse({ type: UploadIntentResponseDto })
  createAvatarUploadIntent(
    @CurrentAccount() account: AuthenticatedAccount,
    @Body() input: CreateMemberAvatarUploadIntentDto,
    @Req() request: FastifyRequest,
  ) {
    return this.uploads.createMemberAvatarIntent({ id: account.id, personId: account.person.id, requestId: request.requestId }, input)
  }

  @Post('me/avatar/uploads/:uploadId/complete')
  @HttpCode(200)
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOkResponse({ type: MemberAvatarUploadResponseDto })
  completeAvatarUpload(
    @CurrentAccount() account: AuthenticatedAccount,
    @Param('uploadId', ParseUUIDPipe) uploadId: string,
    @Body() input: CompleteUploadDto,
    @Req() request: FastifyRequest,
  ) {
    return this.uploads.completeMemberAvatar({ id: account.id, personId: account.person.id, requestId: request.requestId }, uploadId, input)
  }

  @Delete('me/avatar')
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOkResponse({ schema: { $ref: '#/components/schemas/MemberProfileResponseDto' } })
  removeAvatar(
    @CurrentAccount() account: AuthenticatedAccount,
    @Req() request: FastifyRequest,
  ) {
    return this.members.removeMyAvatar(account.id, account.person.id, request.requestId)
  }
}

import { Body, Controller, Get, Patch, Req, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger'
import { CurrentAccount } from '../auth/decorators/current-account'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import type { FastifyRequest } from 'fastify'
import { SessionGuard } from '../auth/guards/session.guard'
import { UpdateMyProfileDto } from './dto/update-my-profile.dto'
import { MembersService } from './members.service'

@ApiTags('Members')
@ApiCookieAuth('sessionCookie')
@UseGuards(SessionGuard)
@Controller('members')
export class MembersController {
  constructor(private readonly members: MembersService) {}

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
}

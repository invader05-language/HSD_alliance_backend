import { Body, Controller, Get, HttpCode, Param, Patch, Post, Req, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger'
import type { FastifyRequest } from 'fastify'
import { CurrentAccount, RequireAdmin, RequireOwner } from '../auth/decorators/current-account'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import { AdminGuard } from '../auth/guards/admin.guard'
import { OwnerGuard } from '../auth/guards/owner.guard'
import { SessionGuard } from '../auth/guards/session.guard'
import { CreateManagedMemberDto } from './dto/create-managed-member.dto'
import { AdminMemberProfileParamsDto } from './dto/admin-member-profile-params.dto'
import { UpdateManagedProfileDto } from './dto/update-managed-profile.dto'
import { PromoteManagedMemberDto } from './dto/promote-managed-member.dto'
import { MembersService } from './members.service'

@ApiTags('Administration')
@ApiCookieAuth('sessionCookie')
@RequireAdmin()
@UseGuards(SessionGuard, AdminGuard)
@Controller('admin/members')
export class AdminMembersController {
  constructor(private readonly members: MembersService) {}

  @Post()
  @RequireOwner()
  @UseGuards(OwnerGuard)
  @ApiOperation({ summary: 'Provision a managed member account' })
  create(
    @CurrentAccount() account: AuthenticatedAccount,
    @Body() input: CreateManagedMemberDto,
    @Req() request: FastifyRequest,
  ) {
    return this.members.createManagedMemberAsAdmin(
      { id: account.id, adminLevel: account.adminLevel, adminCenterId: account.adminCenterId, requestId: request.requestId },
      input,
    )
  }

  @Get()
  @ApiOperation({ summary: 'List managed member accounts within the administrator scope' })
  list(@CurrentAccount() account: AuthenticatedAccount) {
    return this.members.listManagedMembers({ id: account.id, adminLevel: account.adminLevel, adminCenterId: account.adminCenterId })
  }

  @Patch(':personId/profile')
  @RequireOwner()
  @UseGuards(OwnerGuard)
  @ApiOperation({ summary: 'Update a member profile within the live administrator scope' })
  updateProfile(
    @CurrentAccount() account: AuthenticatedAccount,
    @Param() params: AdminMemberProfileParamsDto,
    @Body() input: UpdateManagedProfileDto,
    @Req() request: FastifyRequest,
  ) {
    return this.members.updateManagedProfile(
      { id: account.id, adminLevel: account.adminLevel, adminCenterId: account.adminCenterId, requestId: request.requestId },
      params.personId,
      input,
    )
  }

  @Post(':personId/promote')
  @RequireOwner()
  @UseGuards(OwnerGuard)
  @HttpCode(200)
  @ApiOperation({ summary: 'Promote a preparatory identity into a formal center membership' })
  promote(
    @CurrentAccount() account: AuthenticatedAccount,
    @Param() params: AdminMemberProfileParamsDto,
    @Body() input: PromoteManagedMemberDto,
    @Req() request: FastifyRequest,
  ) {
    return this.members.promoteManagedMemberToFormal(
      { id: account.id, adminLevel: account.adminLevel, adminCenterId: account.adminCenterId, requestId: request.requestId },
      params.personId,
      input,
    )
  }
}

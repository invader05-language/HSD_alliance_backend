import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Req, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import type { FastifyRequest } from 'fastify'
import { CurrentAccount } from '../auth/decorators/current-account'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import { SessionGuard } from '../auth/guards/session.guard'
import { CreateCoreMemberDto, RetireCoreMemberDto, UpdateCoreMemberDto } from './dto/core-member.dto'
import { CreateMembershipDto, RetireMembershipDto, UpdateMembershipDto } from './dto/create-membership.dto'
import { TransferMembershipDto } from './dto/transfer-membership.dto'
import { OrganizationService } from './organization.service'
import { DomainError } from '../common/errors/domain-error'
import { AdminCenterListResponseDto, OrganizationMembershipResponseDto } from '../common/openapi/phase-one-response.dto'
import { ErrorResponse } from '../common/openapi/recruitment-response.dto'

@ApiTags('Administration')
@ApiCookieAuth('sessionCookie')
@UseGuards(SessionGuard)
@Controller('admin/organization')
export class OrganizationAdminController {
  constructor(private readonly organization: OrganizationService) {}

  @Get('centers')
  @ApiOperation({ summary: 'List active centers within the live administrator scope' })
  @ApiOkResponse({ type: AdminCenterListResponseDto })
  listCenters(@CurrentAccount() account: AuthenticatedAccount) {
    return this.organization.listCenters(account)
  }

  @Post('memberships')
  @ApiOperation({ summary: 'Assign a formal member to a center within administrator scope' })
  createMembership(@CurrentAccount() account: AuthenticatedAccount, @Body() input: CreateMembershipDto, @Req() request: FastifyRequest) {
    return this.organization.createMembership({ ...account, requestId: request.requestId }, input)
  }

  @Patch('memberships/:personId')
  @ApiOperation({ summary: 'Update an active center membership within administrator scope' })
  updateMembership(@CurrentAccount() account: AuthenticatedAccount, @Param('personId', ParseUUIDPipe) personId: string, @Body() input: UpdateMembershipDto, @Req() request: FastifyRequest) {
    return this.organization.updateMembership({ ...account, requestId: request.requestId }, personId, input)
  }

  @Post('memberships/:personId/transfer')
  @ApiOperation({ summary: 'Transfer a formal member to another active center' })
  @ApiCreatedResponse({ type: OrganizationMembershipResponseDto })
  transferMembership(@CurrentAccount() account: AuthenticatedAccount, @Param('personId', ParseUUIDPipe) personId: string, @Body() input: TransferMembershipDto, @Req() request: FastifyRequest) {
    return this.organization.transferMembership({ ...account, requestId: request.requestId }, personId, input)
  }

  @Post('memberships/:personId/retire')
  @HttpCode(200)
  @ApiOperation({ summary: 'Retire an active center membership and any active core role' })
  retireMembership(@CurrentAccount() account: AuthenticatedAccount, @Param('personId', ParseUUIDPipe) personId: string, @Body() input: RetireMembershipDto, @Req() request: FastifyRequest) {
    return this.organization.retireMembership({ ...account, requestId: request.requestId }, personId, input)
  }

  @Get('core-members')
  @ApiOperation({ summary: 'Deprecated: core level is held by center membership duty' })
  @ApiResponse({ status: 410, type: ErrorResponse })
  listCoreMembers(@CurrentAccount() _account: AuthenticatedAccount) {
    throw deprecatedCoreMemberError()
  }

  @Post('core-members')
  @HttpCode(410)
  @ApiOperation({ summary: 'Deprecated: use the organization position core-level endpoint' })
  @ApiResponse({ status: 410, type: ErrorResponse })
  createCoreMember(@CurrentAccount() _account: AuthenticatedAccount, @Body() _input: CreateCoreMemberDto, @Req() _request: FastifyRequest) {
    throw deprecatedCoreMemberError()
  }

  @Patch('core-members/:personId')
  @HttpCode(410)
  @ApiOperation({ summary: 'Deprecated: fixed organization positions replace core-member titles' })
  @ApiResponse({ status: 410, type: ErrorResponse })
  updateCoreMember(@CurrentAccount() _account: AuthenticatedAccount, @Param('personId', ParseUUIDPipe) _personId: string, @Body() _input: UpdateCoreMemberDto, @Req() _request: FastifyRequest) {
    throw deprecatedCoreMemberError()
  }

  @Post('core-members/:personId/retire')
  @HttpCode(410)
  @ApiOperation({ summary: 'Deprecated: use the organization position core-level endpoint' })
  @ApiResponse({ status: 410, type: ErrorResponse })
  retireCoreMember(@CurrentAccount() _account: AuthenticatedAccount, @Param('personId', ParseUUIDPipe) _personId: string, @Body() _input: RetireCoreMemberDto, @Req() _request: FastifyRequest) {
    throw deprecatedCoreMemberError()
  }
}

const deprecatedCoreMemberError = () => new DomainError(
  'LEGACY_CORE_MEMBER_DEPRECATED',
  'Core level is stored in center membership duty; use organization position endpoints',
  410,
)

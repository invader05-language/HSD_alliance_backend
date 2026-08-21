import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import type { FastifyRequest } from 'fastify'
import { CurrentAccount, RequireOwner } from '../auth/decorators/current-account'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import { OwnerGuard } from '../auth/guards/owner.guard'
import { SessionGuard } from '../auth/guards/session.guard'
import { DomainError } from '../common/errors/domain-error'
import { ErrorResponse } from '../common/openapi/recruitment-response.dto'
import { AdminAccessService } from './admin-access.service'
import {
  ChangeAdminQualificationDto,
  ChangeCenterLeadershipDto,
  DemoteOwnerDto,
  GrantAdminQualificationDto,
  ListAdminAccountsDto,
  OwnerRoleQualificationDto,
} from './dto/change-admin-qualification.dto'

@ApiTags('Administration')
@ApiCookieAuth('sessionCookie')
@RequireOwner()
@UseGuards(SessionGuard, OwnerGuard)
@Controller('admin/accounts')
export class AdminAccessController {
  constructor(private readonly access: AdminAccessService) {}

  @Get()
  @ApiOperation({ summary: 'List platform accounts and administrator qualification' })
  list(@Query() query: ListAdminAccountsDto) {
    return this.access.list(query)
  }

  @Post(':accountId/grant')
  @HttpCode(200)
  @ApiOperation({ summary: 'Deprecated: appointment is controlled by organization positions' })
  @ApiResponse({ status: 410, type: ErrorResponse })
  grant(@CurrentAccount() _actor: AuthenticatedAccount, @Param('accountId', ParseUUIDPipe) _accountId: string, @Body() _input: GrantAdminQualificationDto, @Req() _request: FastifyRequest) {
    throw deprecatedQualificationError()
  }

  @Post(':accountId/revoke')
  @HttpCode(200)
  @ApiOperation({ summary: 'Deprecated: revocation is controlled by organization positions' })
  @ApiResponse({ status: 410, type: ErrorResponse })
  revoke(@CurrentAccount() _actor: AuthenticatedAccount, @Param('accountId', ParseUUIDPipe) _accountId: string, @Body() _input: ChangeAdminQualificationDto, @Req() _request: FastifyRequest) {
    throw deprecatedQualificationError()
  }

  @Post(':accountId/enable')
  @HttpCode(200)
  @ApiOperation({ summary: 'Deprecated: account qualification changes are not available on this endpoint' })
  @ApiResponse({ status: 410, type: ErrorResponse })
  enable(@CurrentAccount() _actor: AuthenticatedAccount, @Param('accountId', ParseUUIDPipe) _accountId: string, @Body() _input: ChangeAdminQualificationDto, @Req() _request: FastifyRequest) {
    throw deprecatedQualificationError()
  }

  @Post(':accountId/disable')
  @HttpCode(200)
  @ApiOperation({ summary: 'Deprecated: account qualification changes are not available on this endpoint' })
  @ApiResponse({ status: 410, type: ErrorResponse })
  disable(@CurrentAccount() _actor: AuthenticatedAccount, @Param('accountId', ParseUUIDPipe) _accountId: string, @Body() _input: ChangeAdminQualificationDto, @Req() _request: FastifyRequest) {
    throw deprecatedQualificationError()
  }
}

@ApiTags('Administration')
@ApiCookieAuth('sessionCookie')
@RequireOwner()
@UseGuards(SessionGuard, OwnerGuard)
@Controller('admin/accounts')
export class OwnerRoleController {
  constructor(private readonly access: AdminAccessService) {}

  @Post(':accountId/promote-owner')
  @HttpCode(200)
  @ApiOperation({ summary: 'Deprecated: appointment is controlled by organization positions' })
  @ApiResponse({ status: 410, type: ErrorResponse })
  promote(
    @CurrentAccount() _actor: AuthenticatedAccount,
    @Param('accountId', ParseUUIDPipe) _accountId: string,
    @Body() _input: OwnerRoleQualificationDto,
    @Req() _request: FastifyRequest,
  ) {
    throw deprecatedQualificationError()
  }

  @Post(':accountId/demote-owner')
  @HttpCode(200)
  @ApiOperation({ summary: 'Deprecated: revocation is controlled by organization positions' })
  @ApiResponse({ status: 410, type: ErrorResponse })
  demote(
    @CurrentAccount() _actor: AuthenticatedAccount,
    @Param('accountId', ParseUUIDPipe) _accountId: string,
    @Body() _input: DemoteOwnerDto,
    @Req() _request: FastifyRequest,
  ) {
    throw deprecatedQualificationError()
  }
}

const deprecatedQualificationError = () => new DomainError(
  'LEGACY_ADMIN_QUALIFICATION_DEPRECATED',
  'Administrator qualification is derived from organization positions; use organization position endpoints',
  410,
)

@ApiTags('Administration')
@ApiCookieAuth('sessionCookie')
@RequireOwner()
@UseGuards(SessionGuard, OwnerGuard)
@Controller('admin/centers')
export class CenterLeadershipController {
  constructor() {}

  @Post(':centerId/leadership/:personId/assign')
  @HttpCode(410)
  @ApiOperation({ summary: 'Deprecated: use organization position minister appointment' })
  @ApiResponse({ status: 410, type: ErrorResponse })
  assign(
    @CurrentAccount() _actor: AuthenticatedAccount,
    @Param('centerId', ParseUUIDPipe) centerId: string,
    @Param('personId', ParseUUIDPipe) personId: string,
    @Body() _input: ChangeCenterLeadershipDto,
    @Req() _request: FastifyRequest,
  ) {
    throw new DomainError('LEGACY_LEADERSHIP_DEPRECATED', 'Legacy leadership endpoints are deprecated; use organization position endpoints', 410)
  }

  @Post(':centerId/leadership/:personId/revoke')
  @HttpCode(410)
  @ApiOperation({ summary: 'Deprecated: use organization position minister revocation' })
  @ApiResponse({ status: 410, type: ErrorResponse })
  revoke(
    @CurrentAccount() _actor: AuthenticatedAccount,
    @Param('centerId', ParseUUIDPipe) centerId: string,
    @Param('personId', ParseUUIDPipe) personId: string,
    @Body() _input: ChangeCenterLeadershipDto,
    @Req() _request: FastifyRequest,
  ) {
    throw new DomainError('LEGACY_LEADERSHIP_DEPRECATED', 'Legacy leadership endpoints are deprecated; use organization position endpoints', 410)
  }
}

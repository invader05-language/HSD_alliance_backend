import { Body, Controller, HttpCode, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger'
import type { FastifyRequest } from 'fastify'
import { CurrentAccount, RequireOwner } from '../auth/decorators/current-account'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import { OwnerGuard } from '../auth/guards/owner.guard'
import { SessionGuard } from '../auth/guards/session.guard'
import { AppointOrganizationPositionDto, HandoverCenterMinisterDto, RevokeOrganizationPositionDto, SetCoreMembershipDto } from './dto/organization-position.dto'
import { OrganizationPositionService } from './organization-position.service'
import { MembershipResponseDto, OrganizationPositionResponseDto } from '../common/openapi/phase-one-response.dto'

@ApiTags('Organization positions')
@ApiCookieAuth('sessionCookie')
@RequireOwner()
@UseGuards(SessionGuard, OwnerGuard)
@Controller('admin/organization/positions')
export class OrganizationPositionController {
  constructor(private readonly positions: OrganizationPositionService) {}

  @Post('alliance-owners/:personId')
  @ApiOperation({ summary: 'Appoint an alliance owner' })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiCreatedResponse({ type: OrganizationPositionResponseDto })
  appointAllianceOwner(@CurrentAccount() actor: AuthenticatedAccount, @Param('personId', ParseUUIDPipe) personId: string, @Body() input: AppointOrganizationPositionDto, @Req() request: FastifyRequest) {
    return this.positions.appointAllianceOwner({ id: actor.id, requestId: request.requestId }, personId, input)
  }

  @Post('alliance-owners/:personId/revoke')
  @HttpCode(200)
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOkResponse({ type: OrganizationPositionResponseDto })
  revokeAllianceOwner(@CurrentAccount() actor: AuthenticatedAccount, @Param('personId', ParseUUIDPipe) personId: string, @Body() input: RevokeOrganizationPositionDto, @Req() request: FastifyRequest) {
    return this.positions.revokeAllianceOwner({ id: actor.id, requestId: request.requestId }, personId, input)
  }

  @Post('centers/:centerId/ministers/:personId')
  @ApiOperation({ summary: 'Appoint a center minister' })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiCreatedResponse({ type: OrganizationPositionResponseDto })
  appointCenterMinister(@CurrentAccount() actor: AuthenticatedAccount, @Param('centerId', ParseUUIDPipe) centerId: string, @Param('personId', ParseUUIDPipe) personId: string, @Body() input: AppointOrganizationPositionDto, @Req() request: FastifyRequest) {
    return this.positions.appointCenterMinister({ id: actor.id, requestId: request.requestId }, centerId, personId, input)
  }

  @Post('centers/:centerId/ministers/:personId/revoke')
  @HttpCode(200)
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOkResponse({ type: OrganizationPositionResponseDto })
  revokeCenterMinister(@CurrentAccount() actor: AuthenticatedAccount, @Param('centerId', ParseUUIDPipe) centerId: string, @Param('personId', ParseUUIDPipe) personId: string, @Body() input: RevokeOrganizationPositionDto, @Req() request: FastifyRequest) {
    return this.positions.revokeCenterMinister({ id: actor.id, requestId: request.requestId }, centerId, personId, input)
  }

  @Post('centers/:centerId/ministers/:outgoingPersonId/handover/:incomingPersonId')
  @HttpCode(200)
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOkResponse({ schema: { type: 'object', required: ['outgoing', 'incoming'], properties: { outgoing: { $ref: '#/components/schemas/OrganizationPositionResponseDto' }, incoming: { $ref: '#/components/schemas/OrganizationPositionResponseDto' } } } })
  handoverCenterMinister(@CurrentAccount() actor: AuthenticatedAccount, @Param('centerId', ParseUUIDPipe) centerId: string, @Param('outgoingPersonId', ParseUUIDPipe) outgoingPersonId: string, @Param('incomingPersonId', ParseUUIDPipe) incomingPersonId: string, @Body() input: HandoverCenterMinisterDto, @Req() request: FastifyRequest) {
    return this.positions.handoverCenterMinister({ id: actor.id, requestId: request.requestId }, centerId, outgoingPersonId, incomingPersonId, input)
  }

  @Post('core-members/:personId')
  @HttpCode(200)
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOkResponse({ type: MembershipResponseDto })
  setCoreMembership(@CurrentAccount() actor: AuthenticatedAccount, @Param('personId', ParseUUIDPipe) personId: string, @Body() input: SetCoreMembershipDto, @Req() request: FastifyRequest) {
    return this.positions.setCoreMembership({ id: actor.id, requestId: request.requestId }, personId, input)
  }

  @Post('projects/:projectId/leads/:personId')
  @ApiOperation({ summary: 'Grant a project-scoped project-lead position' })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiCreatedResponse({ type: OrganizationPositionResponseDto })
  grantProjectLead(@CurrentAccount() actor: AuthenticatedAccount, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('personId', ParseUUIDPipe) personId: string, @Body() input: AppointOrganizationPositionDto, @Req() request: FastifyRequest) {
    return this.positions.grantProjectLead({ id: actor.id, requestId: request.requestId }, projectId, personId, input)
  }

  @Post('projects/:projectId/leads/:personId/revoke')
  @HttpCode(200)
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOkResponse({ type: OrganizationPositionResponseDto })
  revokeProjectLead(@CurrentAccount() actor: AuthenticatedAccount, @Param('projectId', ParseUUIDPipe) projectId: string, @Param('personId', ParseUUIDPipe) personId: string, @Body() input: RevokeOrganizationPositionDto, @Req() request: FastifyRequest) {
    return this.positions.revokeProjectLead({ id: actor.id, requestId: request.requestId }, projectId, personId, input)
  }
}

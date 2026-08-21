import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import { ApiCookieAuth, ApiHeader, ApiOkResponse, ApiTags } from '@nestjs/swagger'
import { CurrentAccount, RequireAdmin } from '../auth/decorators/current-account'
import { AdminGuard } from '../auth/guards/admin.guard'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import { SessionGuard } from '../auth/guards/session.guard'
import { DecideRegistrationDto } from './dto/registration.dto'
import { RegistrationsService } from './registrations.service'
import { RegistrationListResponseDto, RegistrationResponseDto } from './dto/registration-response.dto'

@ApiTags('Activity registrations') @ApiCookieAuth('sessionCookie') @Controller('admin') @RequireAdmin() @UseGuards(SessionGuard, AdminGuard)
export class RegistrationsAdminController {
  constructor(private readonly registrations: RegistrationsService) {}
  @Get('activities/:activityId/registrations') @ApiOkResponse({ type: RegistrationListResponseDto }) list(@CurrentAccount() actor: AuthenticatedAccount, @Param('activityId', ParseUUIDPipe) activityId: string) { return this.registrations.listForAdmin(actor.id, activityId) }
  @Post('registrations/:id/decision') @HttpCode(200) @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiOkResponse({ type: RegistrationResponseDto }) decide(@CurrentAccount() actor: AuthenticatedAccount, @Param('id', ParseUUIDPipe) id: string, @Body() input: DecideRegistrationDto, @Req() req: FastifyRequest) { return this.registrations.decide({ id: actor.id, requestId: req.requestId }, id, input) }
}

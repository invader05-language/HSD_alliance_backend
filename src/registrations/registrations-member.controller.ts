import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiTags } from '@nestjs/swagger'
import { CurrentAccount } from '../auth/decorators/current-account'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import { SessionGuard } from '../auth/guards/session.guard'
import { CreateRegistrationDto, RegistrationCommandDto } from './dto/registration.dto'
import { RegistrationsService } from './registrations.service'
import { MemberActivityRegistrationListResponseDto, RegistrationResponseDto } from './dto/registration-response.dto'
import { ListMemberActivityRegistrationsDto } from './dto/list-member-activity-registrations.dto'
import { ActivityRegistrationFormResponseDto } from './dto/registration-template-response.dto'
import { RegistrationTemplateService } from './registration-template.service'

@ApiTags('Activity registrations') @ApiCookieAuth('sessionCookie') @UseGuards(SessionGuard)
@Controller()
export class RegistrationsMemberController {
  constructor(private readonly registrations: RegistrationsService, private readonly templates: RegistrationTemplateService) {}
  @Get('members/me/activity-registrations') @ApiOkResponse({ type: MemberActivityRegistrationListResponseDto })
  listMine(@CurrentAccount() actor: AuthenticatedAccount, @Query() query: ListMemberActivityRegistrationsDto) { return this.registrations.listMine(actor.id, query) }
  @Post('activities/:slug/registrations') @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiCreatedResponse({ type: RegistrationResponseDto }) register(@CurrentAccount() actor: AuthenticatedAccount, @Param('slug') slug: string, @Body() input: CreateRegistrationDto, @Req() req: FastifyRequest) { return this.registrations.register({ id: actor.id, requestId: req.requestId }, slug, input) }
  @Get('activities/:slug/registration-form') @ApiOkResponse({ type: ActivityRegistrationFormResponseDto }) form(@Param('slug') slug: string) { return this.templates.getFormForActivity(slug) }
  @Get('activities/:slug/registration') @ApiOkResponse({ type: RegistrationResponseDto }) mine(@CurrentAccount() actor: AuthenticatedAccount, @Param('slug') slug: string) { return this.registrations.mine(actor.id, slug) }
  @Post('registrations/:id/cancel') @HttpCode(200) @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiOkResponse({ type: RegistrationResponseDto }) cancel(@CurrentAccount() actor: AuthenticatedAccount, @Param('id', ParseUUIDPipe) id: string, @Body() input: RegistrationCommandDto, @Req() req: FastifyRequest) { return this.registrations.cancel({ id: actor.id, requestId: req.requestId }, id, input) }
}

import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Req, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiTags } from '@nestjs/swagger'
import type { FastifyRequest } from 'fastify'
import { CurrentAccount } from '../auth/decorators/current-account'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import { SessionGuard } from '../auth/guards/session.guard'
import { CreateHonorDto, UpdateHonorConsentDto } from './dto/honor.dto'
import { AdminHonorListResponseDto, AdminHonorResponseDto } from './dto/honor-response.dto'
import { HonorsService } from './honors.service'

@ApiTags('Honors') @ApiCookieAuth('sessionCookie') @Controller('members/me/honors') @UseGuards(SessionGuard)
export class HonorsMemberController {
  constructor(private readonly honors: HonorsService) {}
  @Get() @ApiOkResponse({ type: AdminHonorListResponseDto })
  mine(@CurrentAccount() actor: AuthenticatedAccount) { return this.honors.listMine(actor.person.id) }
  @Post() @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiCreatedResponse({ type: AdminHonorResponseDto })
  submit(@CurrentAccount() actor: AuthenticatedAccount, @Body() input: CreateHonorDto, @Req() req: FastifyRequest) { return this.honors.submit({ id: actor.id, personId: actor.person.id, requestId: req.requestId }, input) }
  @Patch(':id/consent') @HttpCode(200) @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiOkResponse({ type: AdminHonorResponseDto })
  consent(@CurrentAccount() actor: AuthenticatedAccount, @Param('id', ParseUUIDPipe) id: string, @Body() input: UpdateHonorConsentDto, @Req() req: FastifyRequest) { return this.honors.updateConsent({ id: actor.id, personId: actor.person.id, requestId: req.requestId }, id, input) }
}

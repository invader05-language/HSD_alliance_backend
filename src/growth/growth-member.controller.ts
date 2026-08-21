import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Req, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiTags } from '@nestjs/swagger'
import type { FastifyRequest } from 'fastify'
import { CurrentAccount } from '../auth/decorators/current-account'
import { SessionGuard, type AuthenticatedAccount } from '../auth/guards/session.guard'
import { CreateGrowthRecordDto, DeleteGrowthRecordDto, UpdateGrowthRecordDto } from './dto/growth-record.dto'
import { DeletedGrowthRecordResponseDto, GrowthRecordListResponseDto, GrowthRecordResponseDto } from './dto/growth-record-response.dto'
import { GrowthService } from './growth.service'

@ApiTags('Growth records')
@ApiCookieAuth('sessionCookie')
@Controller('members/me/growth-records')
@UseGuards(SessionGuard)
export class GrowthMemberController {
  constructor(private readonly growth: GrowthService) {}

  @Get()
  @ApiOkResponse({ type: GrowthRecordListResponseDto })
  mine(@CurrentAccount() actor: AuthenticatedAccount) { return this.growth.listMine(actor.person.id) }

  @Get(':id')
  @ApiOkResponse({ type: GrowthRecordResponseDto })
  detail(@CurrentAccount() actor: AuthenticatedAccount, @Param('id', ParseUUIDPipe) id: string) { return this.growth.getMine(actor.person.id, id) }

  @Post()
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiCreatedResponse({ type: GrowthRecordResponseDto })
  create(@CurrentAccount() actor: AuthenticatedAccount, @Body() input: CreateGrowthRecordDto, @Req() request: FastifyRequest) {
    return this.growth.create({ id: actor.id, personId: actor.person.id, requestId: request.requestId }, input)
  }

  @Patch(':id')
  @HttpCode(200)
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOkResponse({ type: GrowthRecordResponseDto })
  update(@CurrentAccount() actor: AuthenticatedAccount, @Param('id', ParseUUIDPipe) id: string, @Body() input: UpdateGrowthRecordDto, @Req() request: FastifyRequest) {
    return this.growth.update({ id: actor.id, personId: actor.person.id, requestId: request.requestId }, id, input)
  }

  @Delete(':id')
  @HttpCode(200)
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOkResponse({ type: DeletedGrowthRecordResponseDto })
  remove(@CurrentAccount() actor: AuthenticatedAccount, @Param('id', ParseUUIDPipe) id: string, @Body() input: DeleteGrowthRecordDto, @Req() request: FastifyRequest) {
    return this.growth.delete({ id: actor.id, personId: actor.person.id, requestId: request.requestId }, id, input)
  }
}

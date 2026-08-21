import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiTags } from '@nestjs/swagger'
import type { FastifyRequest } from 'fastify'
import { CurrentAccount, RequireAdmin, RequireOwner } from '../auth/decorators/current-account'
import { AdminGuard } from '../auth/guards/admin.guard'
import { OwnerGuard } from '../auth/guards/owner.guard'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import { SessionGuard } from '../auth/guards/session.guard'
import { HardDeleteRecycleDto, RecycleCommandDto } from './dto/recycle.dto'
import { HardDeleteResponseDto, RecycleItemResponseDto, RecycleListResponseDto, RestoredRecycleItemResponseDto } from './dto/recycle-response.dto'
import { RecycleService } from './recycle.service'

@ApiTags('Recycle') @ApiCookieAuth('sessionCookie') @Controller('admin/recycle-bin') @RequireAdmin() @UseGuards(SessionGuard, AdminGuard, OwnerGuard)
export class RecycleController {
  constructor(private readonly recycle: RecycleService) {}
  @Get() @ApiOkResponse({ type: RecycleListResponseDto }) list(@CurrentAccount() actor: AuthenticatedAccount) { return this.recycle.list(actor) }
  @Post('honors/:publicId') @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiCreatedResponse({ type: RecycleItemResponseDto })
  softDelete(@CurrentAccount() actor: AuthenticatedAccount, @Param('publicId') publicId: string, @Body() input: RecycleCommandDto, @Req() req: FastifyRequest) { return this.recycle.softDelete({ ...actor, requestId: req.requestId }, publicId, input) }
  @Post('honors/:publicId/restore') @HttpCode(200) @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiOkResponse({ type: RestoredRecycleItemResponseDto })
  restore(@CurrentAccount() actor: AuthenticatedAccount, @Param('publicId') publicId: string, @Body() input: RecycleCommandDto, @Req() req: FastifyRequest) { return this.recycle.restore({ ...actor, requestId: req.requestId }, publicId, input) }
  @Delete('honors/:publicId') @RequireOwner() @HttpCode(200) @ApiHeader({ name: 'X-CSRF-Token', required: true }) @ApiOkResponse({ type: HardDeleteResponseDto })
  hardDelete(@CurrentAccount() actor: AuthenticatedAccount, @Param('publicId') publicId: string, @Body() input: HardDeleteRecycleDto, @Req() req: FastifyRequest) { return this.recycle.hardDelete({ ...actor, requestId: req.requestId }, publicId, input) }
}

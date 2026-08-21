import { Body, Controller, HttpCode, Post, Req, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger'
import type { FastifyRequest } from 'fastify'
import { CurrentAccount, RequireOwner } from '../auth/decorators/current-account'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import { OwnerGuard } from '../auth/guards/owner.guard'
import { SessionGuard } from '../auth/guards/session.guard'
import { PreparatoryMemberImportDto } from './dto/preparatory-member-import.dto'
import { PreparatoryMemberImportService } from './preparatory-member-import.service'

@ApiTags('Administration')
@ApiCookieAuth('sessionCookie')
@RequireOwner()
@UseGuards(SessionGuard, OwnerGuard)
@Controller('admin/imports/preparatory-members')
export class PreparatoryMemberImportController {
  constructor(private readonly imports: PreparatoryMemberImportService) {}

  @Post('dry-run')
  @HttpCode(200)
  @ApiOperation({ summary: 'Validate a preparatory-member CSV without writing accounts' })
  dryRun(@CurrentAccount() account: AuthenticatedAccount, @Body() input: PreparatoryMemberImportDto, @Req() request: FastifyRequest) {
    return this.imports.dryRun({ ...account, requestId: request.requestId }, input.csv)
  }

  @Post('commit')
  @ApiOperation({ summary: 'Create valid preliminary accounts from a CSV and return a per-row result report' })
  commit(@CurrentAccount() account: AuthenticatedAccount, @Body() input: PreparatoryMemberImportDto, @Req() request: FastifyRequest) {
    return this.imports.commit({ ...account, requestId: request.requestId }, input.csv)
  }
}

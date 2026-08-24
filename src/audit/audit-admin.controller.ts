import { Controller, Get, Query, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger'
import { CurrentAccount, RequireOwner } from '../auth/decorators/current-account'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import { OwnerGuard } from '../auth/guards/owner.guard'
import { SessionGuard } from '../auth/guards/session.guard'
import { AuditService } from './audit.service'
import { SafeAuditEventListDto } from './dto/audit-response.dto'
import { ListAuditEventsDto } from './dto/list-audit-events.dto'

@ApiTags('Audit')
@ApiCookieAuth('sessionCookie')
@RequireOwner()
@UseGuards(SessionGuard, OwnerGuard)
@Controller('admin/audit-events')
export class AuditAdminController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @ApiOkResponse({ type: SafeAuditEventListDto })
  list(@CurrentAccount() actor: AuthenticatedAccount, @Query() query: ListAuditEventsDto) {
    return this.audit.listSafeEvents(actor.id, query)
  }
}

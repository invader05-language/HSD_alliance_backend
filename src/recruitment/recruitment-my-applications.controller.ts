import { Controller, Get, Query, Req, Res, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { CurrentAccount } from '../auth/decorators/current-account'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import { SessionGuard } from '../auth/guards/session.guard'
import { MyRecruitmentApplicationListDto } from '../common/openapi/recruitment-response.dto'
import { ListMyApplicationsDto } from './dto/list-my-applications.dto'
import { RecruitmentService, type RecruitmentActor } from './recruitment.service'

@ApiTags('Recruitment applications')
@ApiCookieAuth('sessionCookie')
@UseGuards(SessionGuard)
@Controller('recruitment/applications')
export class RecruitmentMyApplicationsController {
  constructor(private readonly recruitment: RecruitmentService) {}

  @Get('mine')
  @ApiOperation({ summary: 'List only the authenticated person applications, including closed batches' })
  @ApiOkResponse({ type: MyRecruitmentApplicationListDto })
  async mine(
    @CurrentAccount() account: AuthenticatedAccount,
    @Query() query: ListMyApplicationsDto,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'private, no-store')
    return this.recruitment.listMyApplications(this.actor(account, request), query, new Date())
  }

  private actor(account: AuthenticatedAccount, request: FastifyRequest): RecruitmentActor {
    return {
      id: account.id,
      personId: account.person.id,
      adminLevel: account.adminLevel,
      adminCenterId: account.adminCenterId,
      requestId: request.requestId,
    }
  }
}

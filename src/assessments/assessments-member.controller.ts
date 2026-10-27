import { Controller, Get, Param, ParseIntPipe, ParseUUIDPipe, Query, Res, UseGuards } from '@nestjs/common'
import type { FastifyReply } from 'fastify'
import { ApiCookieAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger'
import { CurrentAccount } from '../auth/decorators/current-account'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import { SessionGuard } from '../auth/guards/session.guard'
import { AssessmentsService } from './assessments.service'
import { MemberStageResultsService } from './member-stage-results.service'
import { RoundGroupCodeService } from './round-group-code.service'
import { MemberResultContextDto, MemberStageResultsDto } from './dto/round-group-code-response.dto'
import { MyRecruitmentResultListDto, RecruitmentResponsibleContactValueDto } from '../common/openapi/assessment-response.dto'

@ApiTags('Recruitment results')
@ApiCookieAuth('sessionCookie')
@Controller('recruitment/results')
@UseGuards(SessionGuard)
export class AssessmentsMemberController {
  constructor(private readonly assessments: AssessmentsService, private readonly stages: MemberStageResultsService, private readonly codes: RoundGroupCodeService) {}

  @Get('me/stages') @ApiOkResponse({ type: MemberStageResultsDto })
  myStages(@CurrentAccount() actor: AuthenticatedAccount, @Res({ passthrough: true }) reply: FastifyReply) {
    reply.header('Cache-Control', 'private, no-store').header('Vary', 'Cookie')
    return this.stages.list(actor.person.id)
  }

  @Get('me/context') @ApiOperation({ summary: 'Read the latest effective personal recruitment result context' })
  @ApiOkResponse({ type: MemberResultContextDto })
  myContext(@CurrentAccount() actor: AuthenticatedAccount, @Res({ passthrough: true }) reply: FastifyReply) {
    reply.header('Cache-Control', 'private, no-store').header('Vary', 'Cookie')
    return this.stages.context(actor.person.id)
  }

  @Get('me/group-codes/:groupCodeId/image')
  async image(@CurrentAccount() actor: AuthenticatedAccount, @Param('groupCodeId', ParseUUIDPipe) id: string,
    @Query('version', ParseIntPipe) version: number, @Res() reply: FastifyReply) {
    const image = await this.codes.memberImage(actor.person.id, id, version)
    return reply.header('Cache-Control', 'private, no-store').header('Vary', 'Cookie').header('X-Content-Type-Options', 'nosniff').type(image.mimeType).header('Content-Length', image.contentLength).send(image.stream)
  }

  @Get('me')
  @ApiOperation({ summary: 'Read only the current account published recruitment result projections' })
  @ApiOkResponse({ type: MyRecruitmentResultListDto })
  myResults(@CurrentAccount() actor: AuthenticatedAccount) {
    return this.assessments.listMyResults(actor.person.id)
  }

  @Get('me/:resultId/responsible-contacts/:contactPersonId')
  @ApiOperation({ summary: 'Read one complete minister contact for the authenticated person own published result' })
  @ApiOkResponse({ type: RecruitmentResponsibleContactValueDto })
  responsibleContact(
    @CurrentAccount() actor: AuthenticatedAccount,
    @Param('resultId', ParseUUIDPipe) resultId: string,
    @Param('contactPersonId', ParseUUIDPipe) contactPersonId: string,
  ) {
    return this.assessments.getMyResponsibleContact(actor.person.id, resultId, contactPersonId)
  }
}

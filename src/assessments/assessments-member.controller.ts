import { Controller, Get, Param, ParseUUIDPipe, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger'
import { CurrentAccount } from '../auth/decorators/current-account'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import { SessionGuard } from '../auth/guards/session.guard'
import { AssessmentsService } from './assessments.service'
import { MyRecruitmentResultListDto, RecruitmentResponsibleContactValueDto } from '../common/openapi/assessment-response.dto'

@ApiTags('Recruitment results')
@ApiCookieAuth('sessionCookie')
@Controller('recruitment/results')
@UseGuards(SessionGuard)
export class AssessmentsMemberController {
  constructor(private readonly assessments: AssessmentsService) {}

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

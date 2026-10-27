import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common'
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { CurrentAccount } from '../auth/decorators/current-account'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import { SessionGuard } from '../auth/guards/session.guard'
import {
  MyRecruitmentApplicationEnvelopeDto,
  MyRecruitmentApplicationResponseDto,
  MyInterviewContextDto,
} from '../common/openapi/recruitment-response.dto'
import { SubmitApplicationDto } from './dto/submit-application.dto'
import { UpdateApplicationDto } from './dto/update-application.dto'
import { WithdrawApplicationDto } from './dto/withdraw-application.dto'
import { ChangeInterviewSlotDto } from './dto/interview-slot.dto'
import { RecruitmentService, type RecruitmentActor } from './recruitment.service'

const csrfHeader = {
  name: 'X-CSRF-Token',
  description: 'CSRF token returned by login or password-change responses',
  required: true,
} as const

@ApiTags('Recruitment applications')
@ApiCookieAuth('sessionCookie')
@UseGuards(SessionGuard)
@Controller('recruitment/batches')
export class RecruitmentMemberController {
  constructor(private readonly recruitment: RecruitmentService) {}

  @Get(':batchId/my-application')
  @ApiOperation({ summary: 'Read only the authenticated person application for a batch' })
  @ApiOkResponse({ type: MyRecruitmentApplicationEnvelopeDto })
  myApplication(
    @CurrentAccount() account: AuthenticatedAccount,
    @Param('batchId') batchId: string,
    @Req() request: FastifyRequest,
  ) {
    return this.recruitment.getMyApplication(this.actor(account, request), batchId, new Date())
  }

  @Get(':batchId/my-interview-context')
  @ApiOperation({ summary: 'Read interview choices for only the authenticated persons own application' })
  @ApiOkResponse({ type: MyInterviewContextDto })
  async myInterviewContext(
    @CurrentAccount() account: AuthenticatedAccount,
    @Param('batchId') batchId: string,
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'private, no-store')
    return this.recruitment.getMyInterviewContext(this.actor(account, request), batchId, new Date())
  }

  @Post(':batchId/applications')
  @ApiHeader(csrfHeader)
  @ApiOperation({ summary: 'Submit an application to the server-selected current batch' })
  @ApiCreatedResponse({ type: MyRecruitmentApplicationResponseDto })
  submit(
    @CurrentAccount() account: AuthenticatedAccount,
    @Param('batchId') batchId: string,
    @Body() input: SubmitApplicationDto,
    @Req() request: FastifyRequest,
  ) {
    return this.recruitment.submitApplication(this.actor(account, request), batchId, input, new Date())
  }

  @Patch(':batchId/applications/:applicationId')
  @ApiHeader(csrfHeader)
  @ApiOperation({ summary: 'Edit or resubmit the authenticated person durable application' })
  @ApiOkResponse({ type: MyRecruitmentApplicationResponseDto })
  update(
    @CurrentAccount() account: AuthenticatedAccount,
    @Param('batchId') batchId: string,
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
    @Body() input: UpdateApplicationDto,
    @Req() request: FastifyRequest,
  ) {
    return this.recruitment.updateMyApplication(
      this.actor(account, request),
      batchId,
      applicationId,
      input,
      new Date(),
    )
  }

  @Patch(':batchId/applications/:applicationId/interview-slot')
  @ApiHeader(csrfHeader)
  @ApiOperation({ summary: 'Confirm or change the authenticated applicant interview slot' })
  @ApiOkResponse({ type: MyRecruitmentApplicationResponseDto })
  changeInterviewSlot(
    @CurrentAccount() account: AuthenticatedAccount,
    @Param('batchId') batchId: string,
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
    @Body() input: ChangeInterviewSlotDto,
    @Req() request: FastifyRequest,
  ) {
    return this.recruitment.changeInterviewSlot(this.actor(account, request), batchId, applicationId, input, new Date())
  }

  @Post(':batchId/applications/:applicationId/withdraw')
  @HttpCode(200)
  @ApiHeader(csrfHeader)
  @ApiOperation({ summary: 'Withdraw the authenticated person submitted application' })
  @ApiOkResponse({ type: MyRecruitmentApplicationResponseDto })
  withdraw(
    @CurrentAccount() account: AuthenticatedAccount,
    @Param('batchId') batchId: string,
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
    @Body() input: WithdrawApplicationDto,
    @Req() request: FastifyRequest,
  ) {
    return this.recruitment.withdrawMyApplication(
      this.actor(account, request),
      batchId,
      applicationId,
      input,
      new Date(),
    )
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

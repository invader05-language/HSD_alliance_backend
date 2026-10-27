import { Body, Controller, DefaultValuePipe, Get, Param, ParseBoolPipe, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger'
import type { FastifyRequest } from 'fastify'
import { CurrentAccount, RequireAdmin, RequireOwner } from '../auth/decorators/current-account'
import { AdminGuard } from '../auth/guards/admin.guard'
import { OwnerGuard } from '../auth/guards/owner.guard'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import { SessionGuard } from '../auth/guards/session.guard'
import { AssessmentsService } from './assessments.service'
import { RecordRoundResultDto } from './dto/record-round-result.dto'
import { AdvanceAssessmentDto } from './dto/advance-assessment.dto'
import { CreateAdjustmentProposalDto } from './dto/create-adjustment-proposal.dto'
import { DecideAdjustmentDto } from './dto/decide-adjustment.dto'
import { PublishAssessmentDto } from './dto/publish-assessment.dto'
import { CreateAssessmentTransferDto } from './dto/create-assessment-transfer.dto'
import { RoundPublicationService } from './round-publication.service'
import { RoundPublicationPreviewDto } from './dto/round-group-code-response.dto'
import {
  AssessmentBatchResponseDto,
  AssessmentAdjustmentTargetCatalogResponseDto,
  AssessmentBatchStateResponseDto,
  AssessmentDecisionMutationResponseDto,
  AssessmentProposalMutationResponseDto,
  AssessmentPublicationResponseDto,
  AssessmentRoundMutationResponseDto,
  AssessmentTransferMutationResponseDto,
} from '../common/openapi/assessment-response.dto'

@ApiTags('Recruitment assessments')
@ApiCookieAuth('sessionCookie')
@Controller('admin/recruitment/batches/:batchId/assessments')
@RequireAdmin()
@UseGuards(SessionGuard, AdminGuard)
export class AssessmentsAdminController {
  constructor(private readonly assessments: AssessmentsService, private readonly rounds: RoundPublicationService) {}

  @Get('advance-preview') @RequireOwner() @UseGuards(SessionGuard, OwnerGuard)
  @ApiOperation({ summary: 'Preview all round results disclosed by the existing advance operation' })
  @ApiOkResponse({ type: RoundPublicationPreviewDto })
  advancePreview(@CurrentAccount() actor: AuthenticatedAccount, @Param('batchId', ParseUUIDPipe) batchId: string) {
    return this.rounds.preview(actor.id, batchId)
  }

  @Get('adjustment-targets')
  @ApiQuery({ name: 'includeAssessmentTransfers', required: false, type: Boolean })
  @ApiOperation({ summary: 'List active non-Baize adjustment targets for assessment decisions' })
  @ApiOkResponse({ type: AssessmentAdjustmentTargetCatalogResponseDto })
  listAdjustmentTargets(
    @CurrentAccount() actor: AuthenticatedAccount,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Query('includeAssessmentTransfers', new DefaultValuePipe(false), ParseBoolPipe) includeAssessmentTransfers: boolean,
  ) {
    return this.assessments.listAdjustmentTargets(actor.id, batchId, includeAssessmentTransfers)
  }

  @Post(':applicationId/assessment-transfers')
  @RequireOwner()
  @UseGuards(SessionGuard, OwnerGuard)
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOperation({ summary: 'Confirm immutable transfer from original round-one failure into actual Baize rounds two and three' })
  @ApiCreatedResponse({ type: AssessmentTransferMutationResponseDto })
  createAssessmentTransfer(@CurrentAccount() actor: AuthenticatedAccount, @Param('batchId', ParseUUIDPipe) batchId: string,
    @Param('applicationId', ParseUUIDPipe) applicationId: string, @Body() input: CreateAssessmentTransferDto, @Req() request: FastifyRequest) {
    return this.assessments.createAssessmentTransfer({ id: actor.id, requestId: request.requestId }, batchId, applicationId, input, new Date())
  }

  @Get()
  @ApiOperation({ summary: 'List first-choice assessment candidates within administrator scope' })
  @ApiOkResponse({ type: AssessmentBatchResponseDto })
  list(
    @CurrentAccount() actor: AuthenticatedAccount,
    @Param('batchId', ParseUUIDPipe) batchId: string,
  ) {
    return this.assessments.listCandidates(actor.id, batchId)
  }

  @Post('advance')
  @RequireOwner()
  @UseGuards(SessionGuard, OwnerGuard)
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOperation({ summary: 'Advance a completed assessment round for a closed batch' })
  @ApiCreatedResponse({ type: AssessmentBatchStateResponseDto })
  advance(
    @CurrentAccount() actor: AuthenticatedAccount,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Body() input: AdvanceAssessmentDto,
    @Req() request: FastifyRequest,
  ) {
    return this.assessments.advanceRound(
      { id: actor.id, requestId: request.requestId },
      batchId,
      input,
      new Date(),
    )
  }

  @Post('publish')
  @RequireOwner()
  @UseGuards(SessionGuard, OwnerGuard)
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOperation({ summary: 'Atomically publish final recruitment results and membership projections' })
  @ApiCreatedResponse({ type: AssessmentPublicationResponseDto })
  publish(
    @CurrentAccount() actor: AuthenticatedAccount,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Body() input: PublishAssessmentDto,
    @Req() request: FastifyRequest,
  ) {
    return this.assessments.publish(
      { id: actor.id, requestId: request.requestId },
      batchId,
      input,
      new Date(),
    )
  }

  @Post(':applicationId/round-results')
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOperation({ summary: 'Append an immutable result for the current assessment round' })
  @ApiCreatedResponse({ type: AssessmentRoundMutationResponseDto })
  recordRoundResult(
    @CurrentAccount() actor: AuthenticatedAccount,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
    @Body() input: RecordRoundResultDto,
    @Req() request: FastifyRequest,
  ) {
    return this.assessments.recordRoundResult(
      { id: actor.id, requestId: request.requestId },
      batchId,
      applicationId,
      input,
      new Date(),
    )
  }

  @Post(':applicationId/adjustment-proposals')
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOperation({ summary: 'Submit one center-scoped adjustment target suggestion' })
  @ApiCreatedResponse({ type: AssessmentProposalMutationResponseDto })
  proposeAdjustment(
    @CurrentAccount() actor: AuthenticatedAccount,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
    @Body() input: CreateAdjustmentProposalDto,
    @Req() request: FastifyRequest,
  ) {
    return this.assessments.proposeAdjustment(
      { id: actor.id, requestId: request.requestId },
      batchId,
      applicationId,
      input,
      new Date(),
    )
  }

  @Post(':applicationId/adjustment-decisions')
  @RequireOwner()
  @UseGuards(SessionGuard, OwnerGuard)
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOperation({ summary: 'Confirm adjusted admission to any non-Baize center or eliminate' })
  @ApiCreatedResponse({ type: AssessmentDecisionMutationResponseDto })
  decideAdjustment(
    @CurrentAccount() actor: AuthenticatedAccount,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
    @Body() input: DecideAdjustmentDto,
    @Req() request: FastifyRequest,
  ) {
    return this.assessments.decideAdjustment(
      { id: actor.id, requestId: request.requestId },
      batchId,
      applicationId,
      input,
      new Date(),
    )
  }
}

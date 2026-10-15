import {
  BaizeDirection,
  RecruitmentAdmissionSource,
  RecruitmentAssessmentStatus,
  RecruitmentFinalDecision,
  RecruitmentPreferenceRank,
  RecruitmentRoundOutcome,
} from '@prisma/client'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'

export class AssessmentCenterDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty() slug!: string
  @ApiProperty() name!: string
}

export class AssessmentTransferDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty({ type: () => AssessmentCenterDto }) fromCenter!: AssessmentCenterDto
  @ApiProperty({ type: () => AssessmentCenterDto }) toCenter!: AssessmentCenterDto
  @ApiProperty({ enum: [2] }) entryRound!: number
  @ApiProperty({ enum: BaizeDirection }) baizeDirection!: BaizeDirection
  @ApiProperty({ format: 'date-time' }) createdAt!: string
}

export class AssessmentTransferEligibilityDto {
  @ApiProperty() available!: boolean
  @ApiProperty({ type: String, nullable: true }) blockReason!: string | null
}

export class AssessmentCapabilitiesDto {
  @ApiProperty() assessmentTransfers!: boolean
}

export class AssessmentTransferMutationResponseDto {
  @ApiProperty() version!: number
  @ApiProperty({ type: () => AssessmentTransferDto }) transfer!: AssessmentTransferDto
}

export class AssessmentAdjustmentTargetDto extends AssessmentCenterDto {
  @ApiPropertyOptional({ enum: ['TRANSFER_TO_ASSESSMENT'] }) action?: 'TRANSFER_TO_ASSESSMENT'
  @ApiPropertyOptional() available?: boolean
  @ApiPropertyOptional({ type: String, nullable: true }) blockReason?: string | null
}

export class AssessmentPersonDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty() name!: string
  @ApiProperty() studentId!: string
  @ApiProperty() grade!: string
  @ApiProperty() className!: string
}

export class AssessmentPreferenceDto {
  @ApiProperty({ enum: RecruitmentPreferenceRank }) rank!: RecruitmentPreferenceRank
  @ApiProperty({ type: () => AssessmentCenterDto }) center!: AssessmentCenterDto
}

export class AssessmentRoundResultDto {
  @ApiProperty({ minimum: 1, maximum: 3 }) round!: number
  @ApiProperty({ enum: RecruitmentRoundOutcome }) outcome!: RecruitmentRoundOutcome
  @ApiProperty({ type: String, nullable: true }) internalNote!: string | null
  @ApiProperty({ format: 'date-time' }) createdAt!: string
}

export class AssessmentAdjustmentProposalDto {
  @ApiProperty({ type: () => AssessmentCenterDto }) targetCenter!: AssessmentCenterDto
  @ApiProperty({ format: 'date-time' }) createdAt!: string
}

export class AssessmentAdjustmentDecisionDto {
  @ApiProperty({ enum: RecruitmentFinalDecision }) decision!: RecruitmentFinalDecision
  @ApiProperty({ type: () => AssessmentCenterDto, nullable: true })
  targetCenter!: AssessmentCenterDto | null
  @ApiProperty({ format: 'date-time' }) createdAt!: string
}

export class AssessmentFinalResultDto {
  @ApiProperty({ enum: RecruitmentFinalDecision }) decision!: RecruitmentFinalDecision
  @ApiProperty({ type: () => AssessmentCenterDto, nullable: true })
  finalCenter!: AssessmentCenterDto | null
  @ApiProperty({ format: 'date-time' }) publishedAt!: string
}

export class AssessmentCandidateDto {
  @ApiPropertyOptional({ type: () => AssessmentCenterDto }) assessmentCenter?: AssessmentCenterDto
  @ApiPropertyOptional() entryRound?: number
  @ApiPropertyOptional({ type: () => AssessmentTransferDto, nullable: true }) transfer?: AssessmentTransferDto | null
  @ApiPropertyOptional({ type: () => AssessmentTransferEligibilityDto }) transferEligibility?: AssessmentTransferEligibilityDto
  @ApiProperty({ format: 'uuid' }) applicationId!: string
  @ApiProperty({ type: () => AssessmentPersonDto }) person!: AssessmentPersonDto
  @ApiProperty() acceptsAdjustment!: boolean
  @ApiProperty({ type: String, enum: BaizeDirection, nullable: true }) baizeDirection!: BaizeDirection | null
  @ApiProperty({ type: () => [AssessmentPreferenceDto] }) preferences!: AssessmentPreferenceDto[]
  @ApiProperty({ type: () => [AssessmentRoundResultDto] }) roundResults!: AssessmentRoundResultDto[]
  @ApiProperty({ type: () => AssessmentAdjustmentProposalDto, nullable: true })
  adjustmentProposal!: AssessmentAdjustmentProposalDto | null
  @ApiProperty({ type: () => AssessmentAdjustmentDecisionDto, nullable: true })
  adjustmentDecision!: AssessmentAdjustmentDecisionDto | null
  @ApiProperty({ type: () => AssessmentFinalResultDto, nullable: true })
  finalResult!: AssessmentFinalResultDto | null
}

export class AssessmentBatchStateResponseDto {
  @ApiProperty({ minimum: 1, maximum: 3 }) currentRound!: number
  @ApiProperty({ enum: RecruitmentAssessmentStatus }) status!: RecruitmentAssessmentStatus
  @ApiProperty({ minimum: 1 }) version!: number
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) publishedAt!: string | null
}

export class AssessmentBatchDetailDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty() name!: string
  @ApiProperty({ enum: ['draft', 'upcoming', 'open', 'paused', 'closed', 'archived'] })
  lifecycleStatus!: 'draft' | 'upcoming' | 'open' | 'paused' | 'closed' | 'archived'
}

export class AssessmentAdvanceBlockerDto {
  @ApiProperty({ enum: [
    'ASSESSMENT_BATCH_NOT_CLOSED',
    'ASSESSMENT_NOT_EDITABLE',
    'ASSESSMENT_ROUND_INCOMPLETE',
    'ASSESSMENT_ADJUSTMENT_PENDING',
    'ASSESSMENT_GROUP_CODE_NOT_READY',
  ] })
  code!: 'ASSESSMENT_BATCH_NOT_CLOSED' | 'ASSESSMENT_NOT_EDITABLE' | 'ASSESSMENT_ROUND_INCOMPLETE' | 'ASSESSMENT_ADJUSTMENT_PENDING' | 'ASSESSMENT_GROUP_CODE_NOT_READY'
  @ApiProperty({ minimum: 0 }) count!: number
}

export class AssessmentBatchResponseDto extends AssessmentBatchStateResponseDto {
  @ApiPropertyOptional({ type: () => AssessmentCapabilitiesDto }) capabilities?: AssessmentCapabilitiesDto
  @ApiProperty({ type: () => AssessmentBatchDetailDto }) batch!: AssessmentBatchDetailDto
  @ApiProperty({ minimum: 0 }) pending!: number
  @ApiProperty({ minimum: 0 }) adjustmentPending!: number
  @ApiProperty() canAdvance!: boolean
  @ApiProperty({ type: () => AssessmentAdvanceBlockerDto, nullable: true })
  advanceBlocker!: AssessmentAdvanceBlockerDto | null
  @ApiProperty({ enum: [
    'PUBLISH_BATCH',
    'OPEN_BATCH',
    'CLOSE_BATCH',
    'RECORD_CURRENT_ROUND_RESULTS',
    'SUBMIT_ADJUSTMENT_PROPOSALS',
    'DECIDE_ADJUSTMENTS',
    'ADVANCE_ROUND',
    'PUBLISH_RESULTS',
    'NONE',
  ] })
  nextAction!: 'PUBLISH_BATCH' | 'OPEN_BATCH' | 'CLOSE_BATCH' | 'RECORD_CURRENT_ROUND_RESULTS' | 'SUBMIT_ADJUSTMENT_PROPOSALS' | 'DECIDE_ADJUSTMENTS' | 'ADVANCE_ROUND' | 'PUBLISH_RESULTS' | 'NONE'
  @ApiProperty({ type: () => [AssessmentCandidateDto] }) items!: AssessmentCandidateDto[]
}

export class AssessmentAdjustmentTargetCatalogResponseDto {
  @ApiPropertyOptional({ type: () => AssessmentCapabilitiesDto }) capabilities?: AssessmentCapabilitiesDto
  @ApiProperty({ type: () => [AssessmentAdjustmentTargetDto] }) items!: AssessmentAdjustmentTargetDto[]
}

export class AssessmentRoundMutationResponseDto {
  @ApiProperty({ minimum: 1 }) version!: number
  @ApiProperty({ type: () => AssessmentRoundResultDto }) result!: AssessmentRoundResultDto
}

export class AssessmentProposalMutationResponseDto {
  @ApiProperty({ minimum: 1 }) version!: number
  @ApiProperty({ type: () => AssessmentAdjustmentProposalDto }) proposal!: AssessmentAdjustmentProposalDto
}

export class AssessmentDecisionMutationResponseDto {
  @ApiProperty({ minimum: 1 }) version!: number
  @ApiProperty({ type: () => AssessmentAdjustmentDecisionDto }) decision!: AssessmentAdjustmentDecisionDto
}

export class AssessmentPublicationSummaryDto {
  @ApiProperty({ minimum: 0 }) admitted!: number
  @ApiProperty({ minimum: 0 }) notAdmitted!: number
  @ApiProperty({ minimum: 0 }) total!: number
}

export class AssessmentPublicationResponseDto extends AssessmentBatchStateResponseDto {
  @ApiProperty({ type: () => AssessmentPublicationSummaryDto }) summary!: AssessmentPublicationSummaryDto
}

export class RecruitmentResultBatchDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty() name!: string
}

export class RecruitmentResponsibleContactDto {
  @ApiProperty({ format: 'uuid' }) personId!: string
  @ApiProperty() name!: string
  @ApiProperty({ enum: ['CENTER_MINISTER'] }) position!: 'CENTER_MINISTER'
  @ApiProperty({ description: 'Redacted contact value. The complete value requires the authorized contact endpoint.' }) displayContact!: string
}

export class RecruitmentResponsibleContactValueDto {
  @ApiProperty({ format: 'uuid' }) personId!: string
  @ApiProperty() contact!: string
}

export class MyRecruitmentResultDto {
  @ApiPropertyOptional({ type: String, enum: BaizeDirection, nullable: true }) finalBaizeDirection?: BaizeDirection | null
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty({ type: () => RecruitmentResultBatchDto }) batch!: RecruitmentResultBatchDto
  @ApiProperty({ enum: RecruitmentFinalDecision }) decision!: RecruitmentFinalDecision
  @ApiProperty({ type: () => AssessmentCenterDto, nullable: true }) finalCenter!: AssessmentCenterDto | null
  @ApiProperty({ type: String, enum: RecruitmentAdmissionSource, nullable: true })
  admissionSource!: RecruitmentAdmissionSource | null
  @ApiProperty({ type: String, enum: BaizeDirection, nullable: true }) baizeDirection!: BaizeDirection | null
  @ApiProperty({ type: () => [AssessmentPreferenceDto] }) preferences!: AssessmentPreferenceDto[]
  @ApiProperty({ type: () => [RecruitmentResponsibleContactDto] }) responsibleContacts!: RecruitmentResponsibleContactDto[]
  @ApiProperty({ format: 'date-time' }) publishedAt!: string
}

export class MyRecruitmentResultListDto {
  @ApiProperty({ type: () => [MyRecruitmentResultDto] }) items!: MyRecruitmentResultDto[]
}

export const ASSESSMENT_RESPONSE_MODELS = [
  AssessmentTransferDto,
  AssessmentTransferEligibilityDto,
  AssessmentCapabilitiesDto,
  AssessmentTransferMutationResponseDto,
  AssessmentAdjustmentTargetDto,
  AssessmentCenterDto,
  AssessmentPersonDto,
  AssessmentPreferenceDto,
  AssessmentRoundResultDto,
  AssessmentAdjustmentProposalDto,
  AssessmentAdjustmentDecisionDto,
  AssessmentFinalResultDto,
  AssessmentCandidateDto,
  AssessmentBatchStateResponseDto,
  AssessmentBatchDetailDto,
  AssessmentAdvanceBlockerDto,
  AssessmentBatchResponseDto,
  AssessmentAdjustmentTargetCatalogResponseDto,
  AssessmentRoundMutationResponseDto,
  AssessmentProposalMutationResponseDto,
  AssessmentDecisionMutationResponseDto,
  AssessmentPublicationSummaryDto,
  AssessmentPublicationResponseDto,
  RecruitmentResultBatchDto,
  RecruitmentResponsibleContactDto,
  RecruitmentResponsibleContactValueDto,
  MyRecruitmentResultDto,
  MyRecruitmentResultListDto,
] as const

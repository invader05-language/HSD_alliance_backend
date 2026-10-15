import { BaizeDirection, RecruitmentRoundOutcome } from '@prisma/client'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import {
  jsonScalarOrArrayOpenApiSchema,
  type JsonScalar,
  SafeAuditActorDto,
} from '../../audit/dto/audit-response.dto'
import { batchLifecycleActions } from '../../audit/audit.mapper'

const effectiveStatuses = ['draft', 'upcoming', 'open', 'paused', 'closed', 'archived'] as const
const effectiveStatusReasons = [
  'draft', 'before-start', 'within-window', 'after-end', 'force-open', 'paused', 'force-closed', 'archived',
] as const
const applicationStatuses = ['SUBMITTED', 'WITHDRAWN', 'PROCESSING', 'COMPLETED'] as const

export class ErrorResponse {
  @ApiProperty({ example: 'VALIDATION_FAILED' }) code!: string
  @ApiProperty({ example: 'Request could not be processed' }) message!: string
  @ApiProperty({ example: 'req_01' }) requestId!: string
  @ApiPropertyOptional({ type: 'object', additionalProperties: { type: 'string' } })
  fieldErrors?: Record<string, string>
  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 3600, description: 'Retry delay in seconds for rate limits or temporary login unavailability (HTTP 423, 429, or 503).' })
  retryAfterSeconds?: number
}

export class RecruitmentCenterResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty() slug!: string
  @ApiProperty() name!: string
  @ApiProperty() active!: boolean
}

export class PublicRecruitmentCenterDto {
  @ApiProperty() slug!: string
  @ApiProperty() name!: string
}

export class RecruitmentBatchStatusDto {
  @ApiProperty({ enum: effectiveStatuses }) effectiveStatus!: string
  @ApiProperty({ enum: effectiveStatusReasons }) effectiveStatusReason!: string
}

export class PublicRecruitmentBatchDto extends RecruitmentBatchStatusDto {
  @ApiProperty({ description: 'High-entropy opaque public batch token', example: 'c4c9eab9a7f14655a4c3b32dd12ba66f' }) id!: string
  @ApiProperty() name!: string
  @ApiProperty({ format: 'date-time' }) startAt!: string
  @ApiProperty({ format: 'date-time' }) endAt!: string
  @ApiProperty({ enum: ['Asia/Shanghai'] }) timezone!: string
  @ApiProperty({ type: () => [PublicRecruitmentCenterDto] }) openCenters!: PublicRecruitmentCenterDto[]
  @ApiProperty({ type: () => [PublicRecruitmentInterviewSlotDto] }) interviewSlots!: PublicRecruitmentInterviewSlotDto[]
}

export class PublicRecruitmentInterviewSlotDto {
  @ApiProperty({ description: 'Opaque public slot token' }) id!: string
  @ApiProperty({ format: 'date-time' }) startAt!: string
  @ApiProperty({ format: 'date-time' }) endAt!: string
  @ApiProperty({ enum: ['Asia/Shanghai'] }) timezone!: string
  @ApiProperty({ type: Number, nullable: true }) capacity!: number | null
  @ApiProperty({ type: Number, nullable: true }) remainingCapacity!: number | null
}

export class RecruitmentInterviewSelectionDto {
  @ApiProperty({ description: 'Opaque public slot token' }) id!: string
  @ApiProperty({ enum: ['CONFIRMED', 'RESELECTION_REQUIRED', 'RELEASED'] }) status!: string
  @ApiProperty({ format: 'date-time' }) startAt!: string
  @ApiProperty({ format: 'date-time' }) endAt!: string
  @ApiProperty({ enum: ['Asia/Shanghai'] }) timezone!: string
}

export class PublicRecruitmentBatchEnvelopeDto {
  @ApiProperty({ type: () => PublicRecruitmentBatchDto, nullable: true })
  batch!: PublicRecruitmentBatchDto | null
}

export class RecruitmentApplicationCenterDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty() slug!: string
  @ApiProperty() name!: string
}

export class RecruitmentApplicationPreferenceDto {
  @ApiProperty({ enum: [1, 2, 3] }) rank!: number
  @ApiProperty({ type: () => RecruitmentApplicationCenterDto }) center!: RecruitmentApplicationCenterDto
}

export class MyRecruitmentApplicationResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty({ format: 'uuid' }) batchId!: string
  @ApiProperty() contact!: string
  @ApiProperty({ type: String, enum: BaizeDirection, nullable: true }) baizeDirection!: BaizeDirection | null
  @ApiProperty() acceptsAdjustment!: boolean
  @ApiProperty({ enum: applicationStatuses }) status!: string
  @ApiProperty() version!: number
  @ApiProperty({ format: 'date-time' }) submittedAt!: string
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) withdrawnAt!: string | null
  @ApiProperty() locked!: boolean
  @ApiProperty({ type: () => [RecruitmentApplicationPreferenceDto] })
  preferences!: RecruitmentApplicationPreferenceDto[]
  @ApiProperty({ type: () => RecruitmentInterviewSelectionDto, nullable: true })
  interviewSelection!: RecruitmentInterviewSelectionDto | null
}

export class MyRecruitmentApplicationEnvelopeDto {
  @ApiProperty({ type: () => MyRecruitmentApplicationResponseDto, nullable: true })
  application!: MyRecruitmentApplicationResponseDto | null
}

export class MyRecruitmentBatchSummaryDto extends RecruitmentBatchStatusDto {
  @ApiProperty({ description: 'Opaque public batch token' }) id!: string
  @ApiProperty() name!: string
  @ApiProperty({ format: 'date-time' }) startAt!: string
  @ApiProperty({ format: 'date-time' }) endAt!: string
  @ApiProperty({ enum: ['Asia/Shanghai'] }) timezone!: string
}

export class MyRecruitmentApplicationItemDto {
  @ApiProperty({ type: () => MyRecruitmentApplicationResponseDto }) application!: MyRecruitmentApplicationResponseDto
  @ApiProperty({ type: () => MyRecruitmentBatchSummaryDto }) batch!: MyRecruitmentBatchSummaryDto
}

export class MyRecruitmentApplicationListDto {
  @ApiProperty({ minimum: 1 }) page!: number
  @ApiProperty({ minimum: 1, maximum: 50 }) pageSize!: number
  @ApiProperty({ minimum: 0 }) total!: number
  @ApiProperty({ type: () => [MyRecruitmentApplicationItemDto] }) items!: MyRecruitmentApplicationItemDto[]
}

export class MyInterviewContextDto {
  @ApiProperty({ type: () => MyRecruitmentApplicationResponseDto }) application!: MyRecruitmentApplicationResponseDto
  @ApiProperty({ type: () => PublicRecruitmentBatchDto }) batch!: PublicRecruitmentBatchDto
  @ApiProperty() canChangeInterview!: boolean
  @ApiProperty({ type: String, nullable: true, enum: ['APPLICATION_LOCKED', 'BATCH_ARCHIVED', 'BATCH_NOT_OPEN', 'INTERVIEW_STARTED', 'NO_AVAILABLE_SLOT', null] })
  changeBlockedReason!: string | null
}

export class AdminRecruitmentCenterDto extends RecruitmentCenterResponseDto {}

export class AdminRecruitmentResponsiblePersonDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty() name!: string
}

export class AdminRecruitmentResponsibleAccountDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty() username!: string
  @ApiProperty({ enum: ['ENABLED', 'DISABLED'] }) status!: string
  @ApiProperty({ enum: ['MEMBER', 'ADMIN', 'OWNER'] }) adminLevel!: string
  @ApiProperty({ type: () => AdminRecruitmentResponsiblePersonDto }) person!: AdminRecruitmentResponsiblePersonDto
}

export class AdminRecruitmentBatchStatusDto extends RecruitmentBatchStatusDto {}

export class AdminRecruitmentBatchDto extends AdminRecruitmentBatchStatusDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty() name!: string
  @ApiProperty({ format: 'date-time' }) startAt!: string
  @ApiProperty({ format: 'date-time' }) endAt!: string
  @ApiProperty({ enum: ['Asia/Shanghai'] }) timezone!: string
  @ApiProperty({ enum: ['DRAFT', 'PUBLISHED', 'CLOSED', 'ARCHIVED'] }) lifecycleStatus!: string
  @ApiProperty({ enum: ['NONE', 'FORCE_OPEN', 'PAUSED', 'FORCE_CLOSED'] }) manualOverride!: string
  @ApiProperty() version!: number
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) publishedAt!: string | null
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) actualOpenedAt!: string | null
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) closedAt!: string | null
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) archivedAt!: string | null
  @ApiProperty({ format: 'date-time' }) createdAt!: string
  @ApiProperty({ format: 'date-time' }) updatedAt!: string
  @ApiProperty() applicationCount!: number
  @ApiProperty({ type: () => [AdminRecruitmentCenterDto] }) openCenters!: AdminRecruitmentCenterDto[]
  @ApiProperty({ type: () => [AdminRecruitmentResponsibleAccountDto] })
  responsibleAccounts!: AdminRecruitmentResponsibleAccountDto[]
  @ApiProperty({ type: () => [AdminRecruitmentInterviewSlotDto] }) interviewSlots!: AdminRecruitmentInterviewSlotDto[]
}

export class AdminRecruitmentInterviewSlotDto {
  @ApiProperty() id!: string
  @ApiProperty({ format: 'date-time' }) startAt!: string
  @ApiProperty({ format: 'date-time' }) endAt!: string
  @ApiProperty({ type: Number, nullable: true }) capacity!: number | null
  @ApiProperty({ enum: ['ACTIVE', 'RETIRED'] }) status!: string
  @ApiProperty() version!: number
  @ApiProperty() confirmedCount!: number
}

export class AdminRecruitmentBatchListDto {
  @ApiProperty() page!: number
  @ApiProperty() pageSize!: number
  @ApiProperty() total!: number
  @ApiProperty({ type: () => [AdminRecruitmentBatchDto] }) items!: AdminRecruitmentBatchDto[]
}

export class RecruitmentBatchLifecycleSnapshotDto {
  @ApiPropertyOptional(jsonScalarOrArrayOpenApiSchema) name?: JsonScalar | JsonScalar[]
  @ApiPropertyOptional(jsonScalarOrArrayOpenApiSchema) startAt?: JsonScalar | JsonScalar[]
  @ApiPropertyOptional(jsonScalarOrArrayOpenApiSchema) endAt?: JsonScalar | JsonScalar[]
  @ApiPropertyOptional(jsonScalarOrArrayOpenApiSchema) timezone?: JsonScalar | JsonScalar[]
  @ApiPropertyOptional(jsonScalarOrArrayOpenApiSchema) lifecycleStatus?: JsonScalar | JsonScalar[]
  @ApiPropertyOptional(jsonScalarOrArrayOpenApiSchema) manualOverride?: JsonScalar | JsonScalar[]
  @ApiPropertyOptional(jsonScalarOrArrayOpenApiSchema) version?: JsonScalar | JsonScalar[]
  @ApiPropertyOptional(jsonScalarOrArrayOpenApiSchema) openCenterIds?: JsonScalar | JsonScalar[]
  @ApiPropertyOptional(jsonScalarOrArrayOpenApiSchema) responsibleAccountIds?: JsonScalar | JsonScalar[]
}

export class RecruitmentBatchLifecycleTargetDto {
  @ApiProperty({ enum: ['RecruitmentBatch'] }) type!: 'RecruitmentBatch'
  @ApiProperty() id!: string
}

export class RecruitmentBatchLifecycleEventDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty({ type: () => SafeAuditActorDto }) actor!: SafeAuditActorDto
  @ApiProperty({ enum: batchLifecycleActions }) action!: typeof batchLifecycleActions[number]
  @ApiProperty({ type: () => RecruitmentBatchLifecycleTargetDto }) target!: RecruitmentBatchLifecycleTargetDto
  @ApiProperty({ type: () => RecruitmentBatchLifecycleSnapshotDto, nullable: true })
  before!: RecruitmentBatchLifecycleSnapshotDto | null
  @ApiProperty({ type: () => RecruitmentBatchLifecycleSnapshotDto, nullable: true })
  after!: RecruitmentBatchLifecycleSnapshotDto | null
  @ApiProperty({ type: String, nullable: true }) reason!: string | null
  @ApiProperty({ format: 'date-time' }) createdAt!: string
}

export class RecruitmentBatchLifecycleEventListDto {
  @ApiProperty({ minimum: 1 }) page!: number
  @ApiProperty({ minimum: 1, maximum: 100 }) pageSize!: number
  @ApiProperty({ minimum: 0 }) total!: number
  @ApiProperty({ type: () => [RecruitmentBatchLifecycleEventDto] })
  items!: RecruitmentBatchLifecycleEventDto[]
}

export class RecruitmentApplicantSnapshotDto {
  @ApiProperty() name!: string
  @ApiProperty() studentId!: string
  @ApiProperty() grade!: string
  @ApiProperty() className!: string
  @ApiProperty() contact!: string
}

export class AdminRecruitmentApplicationPreferenceDto {
  @ApiProperty({ enum: [1, 2, 3] }) rank!: number
  @ApiProperty({ type: () => RecruitmentApplicationCenterDto }) center!: RecruitmentApplicationCenterDto
}

export class RecruitmentOriginalRoundResultDto {
  @ApiProperty({ enum: [1] }) round!: number
  @ApiProperty({ enum: RecruitmentRoundOutcome }) outcome!: RecruitmentRoundOutcome
  @ApiProperty({ type: String, nullable: true }) internalNote!: string | null
  @ApiProperty({ format: 'date-time' }) createdAt!: string
}

export class AdminRecruitmentApplicationDto {
  @ApiPropertyOptional({ type: () => RecruitmentOriginalRoundResultDto }) originalRoundResult?: RecruitmentOriginalRoundResultDto
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty({ format: 'uuid' }) batchId!: string
  @ApiProperty() contact!: string
  @ApiProperty({ type: String, enum: BaizeDirection, nullable: true }) baizeDirection!: BaizeDirection | null
  @ApiProperty() acceptsAdjustment!: boolean
  @ApiProperty({ enum: applicationStatuses }) status!: string
  @ApiProperty() version!: number
  @ApiProperty() batchNameSnapshot!: string
  @ApiProperty() batchVersionAtSubmission!: number
  @ApiProperty({ type: () => RecruitmentApplicantSnapshotDto })
  applicantProfileSnapshot!: RecruitmentApplicantSnapshotDto
  @ApiProperty({ format: 'date-time' }) submittedAt!: string
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) withdrawnAt!: string | null
  @ApiProperty({ type: () => [AdminRecruitmentApplicationPreferenceDto] })
  preferences!: AdminRecruitmentApplicationPreferenceDto[]
  @ApiProperty({ type: () => RecruitmentInterviewSelectionDto, nullable: true })
  interviewSelection!: RecruitmentInterviewSelectionDto | null
}

export class AdminRecruitmentApplicationListDto {
  @ApiProperty() page!: number
  @ApiProperty() pageSize!: number
  @ApiProperty() total!: number
  @ApiProperty({ type: () => [AdminRecruitmentApplicationDto] }) items!: AdminRecruitmentApplicationDto[]
}

export const PHASE_TWO_RESPONSE_MODELS = [
  ErrorResponse,
  RecruitmentCenterResponseDto,
  PublicRecruitmentCenterDto,
  RecruitmentBatchStatusDto,
  PublicRecruitmentBatchDto,
  PublicRecruitmentBatchEnvelopeDto,
  RecruitmentApplicationCenterDto,
  RecruitmentApplicationPreferenceDto,
  MyRecruitmentApplicationResponseDto,
  MyRecruitmentApplicationEnvelopeDto,
  MyRecruitmentBatchSummaryDto,
  MyRecruitmentApplicationItemDto,
  MyRecruitmentApplicationListDto,
  MyInterviewContextDto,
  AdminRecruitmentCenterDto,
  AdminRecruitmentResponsiblePersonDto,
  AdminRecruitmentResponsibleAccountDto,
  AdminRecruitmentBatchStatusDto,
  AdminRecruitmentBatchDto,
  AdminRecruitmentBatchListDto,
  RecruitmentBatchLifecycleSnapshotDto,
  RecruitmentBatchLifecycleTargetDto,
  RecruitmentBatchLifecycleEventDto,
  RecruitmentBatchLifecycleEventListDto,
  RecruitmentApplicantSnapshotDto,
  AdminRecruitmentApplicationPreferenceDto,
  RecruitmentOriginalRoundResultDto,
  AdminRecruitmentApplicationDto,
  AdminRecruitmentApplicationListDto,
  PublicRecruitmentInterviewSlotDto,
  RecruitmentInterviewSelectionDto,
  AdminRecruitmentInterviewSlotDto,
] as const

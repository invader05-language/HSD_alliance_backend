import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'

const capabilities = [
  'recruitment.batch.manage',
  'recruitment.assessment.edit',
  'recruitment.result.publish',
  'content.create',
  'content.review',
  'content.publish',
  'portal.configure',
  'portal.publish',
  'member.create',
] as const

const modules = ['recruitment', 'content', 'portal', 'media', 'member'] as const
const actions = [
  'overview', 'manage', 'applications', 'assess', 'publish-results', 'review',
  'publish', 'view', 'create', 'list', 'automation', 'configure', 'health',
] as const

export class DashboardTargetDto {
  @ApiProperty({ enum: modules }) module!: (typeof modules)[number]
  @ApiProperty({ enum: actions }) action!: (typeof actions)[number]
  @ApiPropertyOptional({ nullable: true }) resourceType?: string | null
  @ApiPropertyOptional({ nullable: true }) resourceId?: string | null
}

export class DashboardOperatorDto {
  @ApiProperty() id!: string
  @ApiProperty() name!: string
  @ApiProperty({ enum: ['member', 'admin', 'owner'] }) level!: 'member' | 'admin' | 'owner'
  @ApiProperty({ type: String, nullable: true }) centerRole!: string | null
  @ApiProperty({ enum: capabilities, isArray: true }) capabilities!: string[]
}

export class DashboardMetricDto {
  @ApiProperty() id!: string
  @ApiProperty() label!: string
  @ApiProperty({ minimum: 0 }) value!: number
  @ApiPropertyOptional({ nullable: true }) detail?: string | null
  @ApiProperty({ type: () => DashboardTargetDto }) target!: DashboardTargetDto
}

export class DashboardTaskDto {
  @ApiProperty() id!: string
  @ApiProperty() title!: string
  @ApiPropertyOptional() meta?: string
  @ApiProperty({ enum: ['urgent', 'warning', 'normal'] }) priority!: 'urgent' | 'warning' | 'normal'
  @ApiProperty({ type: () => DashboardTargetDto }) target!: DashboardTargetDto
  @ApiPropertyOptional({ enum: capabilities }) capability?: string
}

export class DashboardWarningDto {
  @ApiProperty() code!: string
  @ApiProperty({ enum: ['error', 'warning'] }) level!: 'error' | 'warning'
  @ApiProperty() title!: string
  @ApiPropertyOptional({ nullable: true }) detail?: string | null
  @ApiProperty({ minimum: 0 }) count!: number
  @ApiProperty({ type: () => DashboardTargetDto }) target!: DashboardTargetDto
}

export class DashboardRecruitmentBatchDto {
  @ApiProperty() id!: string
  @ApiProperty() name!: string
  @ApiProperty({ enum: ['draft', 'upcoming', 'open', 'paused', 'closed', 'archived'] })
  status!: 'draft' | 'upcoming' | 'open' | 'paused' | 'closed' | 'archived'
  @ApiProperty({ format: 'date-time' }) startAt!: string
  @ApiProperty({ format: 'date-time' }) endAt!: string
}

export class DashboardAssessmentSummaryDto {
  @ApiProperty({ minimum: 0 }) total!: number
  @ApiProperty({ minimum: 0 }) pending!: number
  @ApiProperty({ minimum: 0 }) adjustmentPending!: number
  @ApiProperty() canPublish!: boolean
}

export class DashboardRecruitmentActionDto {
  @ApiProperty({ enum: capabilities }) capability!: string
  @ApiProperty({ type: () => DashboardTargetDto }) target!: DashboardTargetDto
}

export class DashboardRecruitmentContextDto {
  @ApiProperty({ type: () => DashboardRecruitmentBatchDto }) batch!: DashboardRecruitmentBatchDto
  @ApiProperty({ enum: ['open', 'paused', 'unfinished-work', 'upcoming'] })
  selection!: 'open' | 'paused' | 'unfinished-work' | 'upcoming'
  @ApiProperty({ minimum: 0 }) applicationCount!: number
  @ApiProperty({ type: () => DashboardAssessmentSummaryDto }) assessment!: DashboardAssessmentSummaryDto
  @ApiProperty({ type: () => [DashboardRecruitmentActionDto] }) actions!: DashboardRecruitmentActionDto[]
}

export class DashboardRecentContentDto {
  @ApiProperty() id!: string
  @ApiProperty({ enum: ['flash', 'article', 'notice'] }) kind!: 'flash' | 'article' | 'notice'
  @ApiProperty() title!: string
  @ApiProperty({ enum: ['draft', 'in-review', 'pending-publication', 'published', 'unpublished'] })
  status!: 'draft' | 'in-review' | 'pending-publication' | 'published' | 'unpublished'
  @ApiProperty({ format: 'date-time' }) updatedAt!: string
  @ApiProperty({ type: () => DashboardTargetDto }) target!: DashboardTargetDto
}

export class DashboardContentSummaryDto {
  @ApiProperty({ minimum: 0 }) inReview!: number
  @ApiProperty({ minimum: 0 }) pendingPublication!: number
  @ApiProperty({ type: () => [DashboardRecentContentDto] }) recent!: DashboardRecentContentDto[]
}

export class PortalDashboardSummaryDto {
  @ApiProperty({ minimum: 0 }) draftRevision!: number
  @ApiProperty({ minimum: 0 }) publishedRevision!: number
  @ApiProperty() isDirty!: boolean
}

export class MediaDashboardSummaryDto {
  @ApiProperty({ minimum: 0 }) total!: number
  @ApiProperty({ minimum: 0 }) processing!: number
  @ApiProperty({ minimum: 0 }) failed!: number
  @ApiProperty({ minimum: 0 }) reviewPending!: number
}

export class DashboardResponseDto {
  @ApiProperty({ enum: [1] }) schemaVersion!: 1
  @ApiProperty({ format: 'date-time' }) generatedAt!: string
  @ApiProperty({ enum: ['Asia/Shanghai'] }) timezone!: 'Asia/Shanghai'
  @ApiProperty({ type: () => DashboardOperatorDto }) operator!: DashboardOperatorDto
  @ApiProperty({ type: () => [DashboardMetricDto] }) metrics!: DashboardMetricDto[]
  @ApiProperty({ type: () => [DashboardTaskDto] }) tasks!: DashboardTaskDto[]
  @ApiProperty({ type: () => DashboardRecruitmentContextDto, nullable: true })
  recruitment!: DashboardRecruitmentContextDto | null
  @ApiProperty({ type: () => DashboardContentSummaryDto }) content!: DashboardContentSummaryDto
  @ApiProperty({ type: () => PortalDashboardSummaryDto, nullable: true }) portal!: PortalDashboardSummaryDto | null
  @ApiProperty({ type: () => MediaDashboardSummaryDto }) media!: MediaDashboardSummaryDto
  @ApiProperty({ type: () => [DashboardWarningDto] }) warnings!: DashboardWarningDto[]
}

export const DASHBOARD_RESPONSE_MODELS = [
  DashboardTargetDto,
  DashboardOperatorDto,
  DashboardMetricDto,
  DashboardTaskDto,
  DashboardWarningDto,
  DashboardRecruitmentBatchDto,
  DashboardAssessmentSummaryDto,
  DashboardRecruitmentActionDto,
  DashboardRecruitmentContextDto,
  DashboardRecentContentDto,
  DashboardContentSummaryDto,
  PortalDashboardSummaryDto,
  MediaDashboardSummaryDto,
  DashboardResponseDto,
] as const

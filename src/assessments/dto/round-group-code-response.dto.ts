import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { BaizeDirection } from '@prisma/client'
import { AssessmentCenterDto } from '../../common/openapi/assessment-response.dto'

export class GroupCodeReferenceDto {
  @ApiProperty({ type: String, nullable: true }) id!: string | null
  @ApiProperty() round!: number
  @ApiProperty() version!: number
  @ApiProperty({ enum: ['READY', 'MISSING'] }) status!: 'READY' | 'MISSING'
  @ApiProperty({ type: String, nullable: true }) imageUrl!: string | null
}
// Upload metadata is management-only; member projections use GroupCodeReferenceDto.
export class AdminGroupCodeReferenceDto extends GroupCodeReferenceDto {
  @ApiPropertyOptional({ type: String, nullable: true }) uploadId?: string | null
  @ApiPropertyOptional({ type: String, nullable: true }) updatedAt?: string | null
}
export class GroupCodeCenterDto {
  @ApiProperty() id!: string
  @ApiProperty() name!: string
  @ApiProperty() slug!: string
  @ApiProperty({ type: [AdminGroupCodeReferenceDto] }) rounds!: AdminGroupCodeReferenceDto[]
}
export class GroupCodeListDto {
  @ApiProperty() batchId!: string
  @ApiProperty({ type: [GroupCodeCenterDto] }) centers!: GroupCodeCenterDto[]
}
export class RoundPublicationCenterDto {
  @ApiProperty() round!: number
  @ApiProperty() centerId!: string
  @ApiProperty() centerName!: string
  @ApiProperty() applicable!: boolean
  @ApiProperty() eligibleCount!: number
  @ApiProperty() recordedCount!: number
  @ApiProperty() missingCount!: number
  @ApiProperty() passedCount!: number
  @ApiProperty() failedCount!: number
  @ApiProperty({ enum: ['READY', 'MISSING'] }) groupCodeStatus!: 'READY' | 'MISSING'
}
export class RoundPublicationPreviewDto {
  @ApiProperty() batchId!: string
  @ApiProperty() batchName!: string
  @ApiProperty() round!: number
  @ApiProperty() assessmentVersion!: number
  @ApiProperty() previewFingerprint!: string
  @ApiProperty() canPublish!: boolean
  @ApiProperty({ type: [String] }) blockingReasons!: string[]
  @ApiProperty({ type: String, nullable: true }) publishedAt!: string | null
  @ApiProperty({ type: [Number] }) roundsToPublish!: number[]
  @ApiProperty({ type: [Number] }) publishedRounds!: number[]
  @ApiProperty({ type: [RoundPublicationCenterDto] }) centers!: RoundPublicationCenterDto[]
}
export class PublishedStageDto {
  @ApiPropertyOptional({ type: () => AssessmentCenterDto }) center?: AssessmentCenterDto
  @ApiPropertyOptional({ enum: BaizeDirection, type: String, nullable: true }) baizeDirection?: BaizeDirection | null
  @ApiProperty() round!: number
  @ApiProperty({ enum: ['PASSED', 'FAILED'] }) outcome!: 'PASSED' | 'FAILED'
  @ApiProperty() publishedAt!: string
  @ApiProperty({ type: GroupCodeReferenceDto, nullable: true }) groupCode!: GroupCodeReferenceDto | null
}
export class StageCenterDto {
  @ApiProperty() id!: string
  @ApiProperty() name!: string
}
export class MemberStageResultsDto {
  @ApiPropertyOptional({ type: () => PublishedAssessmentTransferDto, nullable: true }) transfer?: PublishedAssessmentTransferDto | null
  @ApiPropertyOptional({ type: () => GroupCodeReferenceDto, nullable: true }) entryGroupCode?: GroupCodeReferenceDto | null
  @ApiProperty({ type: String, nullable: true }) batchId!: string | null
  @ApiProperty({ type: String, nullable: true }) batchName!: string | null
  @ApiProperty({ type: StageCenterDto, nullable: true }) center!: StageCenterDto | null
  @ApiProperty({ type: [PublishedStageDto] }) stages!: PublishedStageDto[]
  @ApiProperty({ type: GroupCodeReferenceDto, nullable: true }) finalGroupCode!: GroupCodeReferenceDto | null
}

export class PublishedAssessmentTransferDto {
  @ApiProperty() id!: string
  @ApiProperty({ type: () => AssessmentCenterDto }) fromCenter!: AssessmentCenterDto
  @ApiProperty({ type: () => AssessmentCenterDto }) toCenter!: AssessmentCenterDto
  @ApiProperty({ enum: [2] }) entryRound!: number
  @ApiProperty({ enum: BaizeDirection }) baizeDirection!: BaizeDirection
  @ApiProperty() publishedAt!: string
}

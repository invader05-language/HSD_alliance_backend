import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { MediaAttachmentResponseDto } from '../../media/dto/media-attachment.dto'

export class AdminProjectLeadSummaryDto {
  @ApiProperty({ format: 'uuid' }) personId!: string
  @ApiProperty() name!: string
  @ApiProperty({ minimum: 1 }) positionVersion!: number
}

export class AdminProjectResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty({ format: 'uuid' }) centerId!: string
  @ApiProperty() slug!: string
  @ApiProperty({ type: Number, nullable: true }) displayOrder!: number | null
  @ApiProperty({ enum: ['draft', 'published', 'offline'] }) status!: string
  @ApiProperty() version!: number
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) publishedAt!: string | null
  @ApiProperty() title!: string
  @ApiProperty() category!: string
  @ApiProperty() year!: string
  @ApiProperty() description!: string
  @ApiProperty() achievement!: string
  @ApiProperty() projectStage!: string
  @ApiProperty() challenge!: string
  @ApiProperty() solution!: string
  @ApiProperty({ type: [String], format: 'uuid' }) memberPersonIds!: string[]
  @ApiProperty({ type: [String] }) memberNames!: string[]
  @ApiProperty({ type: [Object] }) members!: Array<{ name: string; personId?: string }>
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) coverAttachmentId!: string | null
  @ApiProperty({ type: [String] }) detailAttachmentIds!: string[]
  @ApiProperty({ type: () => MediaAttachmentResponseDto, nullable: true }) cover!: Record<string, unknown> | null
  @ApiProperty({ type: () => [MediaAttachmentResponseDto] }) details!: Array<Record<string, unknown>>
  @ApiProperty() revisionNumber!: number
  @ApiProperty({ type: () => AdminProjectLeadSummaryDto, nullable: true }) lead!: AdminProjectLeadSummaryDto | null
}

export class AdminProjectListResponseDto { @ApiProperty({ type: () => [AdminProjectResponseDto] }) items!: AdminProjectResponseDto[] }

export class PublicProjectResponseDto {
  @ApiProperty() slug!: string
  @ApiProperty({ type: Number, nullable: true }) displayOrder!: number | null
  @ApiProperty() title!: string
  @ApiProperty() category!: string
  @ApiProperty() year!: string
  @ApiProperty() description!: string
  @ApiProperty() achievement!: string
  @ApiProperty() projectStage!: string
  @ApiProperty() challenge!: string
  @ApiProperty() solution!: string
  @ApiProperty({ type: [Object] }) members!: Array<{ name: string }>
  @ApiProperty() memberCount!: number
  @ApiProperty({ type: Object, nullable: true }) cover!: Record<string, unknown> | null
  @ApiProperty({ type: [Object] }) details!: Array<Record<string, unknown>>
  @ApiProperty() available!: boolean
}

export class PublicProjectListResponseDto { @ApiProperty({ type: () => [PublicProjectResponseDto] }) items!: PublicProjectResponseDto[] }
export const PROJECT_RESPONSE_MODELS = [AdminProjectLeadSummaryDto, AdminProjectResponseDto, AdminProjectListResponseDto, PublicProjectResponseDto, PublicProjectListResponseDto] as const

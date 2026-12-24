import { ApiProperty } from '@nestjs/swagger'
import { MediaAttachmentResponseDto } from '../../media/dto/media-attachment.dto'

export class AdminActivityResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty({ format: 'uuid' }) centerId!: string
  @ApiProperty() slug!: string
  @ApiProperty({ enum: ['draft', 'published', 'offline'] }) status!: string
  @ApiProperty() version!: number
  @ApiProperty() registrationOpen!: boolean
  @ApiProperty() registrationOverride!: boolean
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) registrationTemplateRevisionId!: string | null
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) publishedAt!: string | null
  @ApiProperty() title!: string
  @ApiProperty() type!: string
  @ApiProperty() date!: string
  @ApiProperty() time!: string
  @ApiProperty() location!: string
  @ApiProperty() summary!: string
  @ApiProperty() content!: string
  @ApiProperty({ type: [String] }) agenda!: string[]
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) registrationEndAt!: string | null
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) coverAttachmentId!: string | null
  @ApiProperty({ type: [String] }) detailAttachmentIds!: string[]
  @ApiProperty({ type: () => MediaAttachmentResponseDto, nullable: true }) cover!: Record<string, unknown> | null
  @ApiProperty({ type: () => [MediaAttachmentResponseDto] }) details!: Array<Record<string, unknown>>
  @ApiProperty() revisionNumber!: number
}
export class AdminActivityListResponseDto { @ApiProperty({ type: () => [AdminActivityResponseDto] }) items!: AdminActivityResponseDto[] }

export class PublicActivityResponseDto {
  @ApiProperty({ type: String, format: 'date-time', nullable: true, required: false, description: '最后一次成功公开的时间' }) publishedAt?: string | null
  @ApiProperty() slug!: string
  @ApiProperty() title!: string
  @ApiProperty() type!: string
  @ApiProperty() date!: string
  @ApiProperty() time!: string
  @ApiProperty() location!: string
  @ApiProperty() summary!: string
  @ApiProperty() content!: string
  @ApiProperty({ type: [String] }) agenda!: string[]
  @ApiProperty({ format: 'date-time' }) registrationEndAt!: string
  @ApiProperty({ type: Object }) cover!: Record<string, unknown>
  @ApiProperty({ type: [Object], required: false }) details?: Array<Record<string, unknown>>
  @ApiProperty({ required: false, description: '仅列表响应返回的详情素材数量' }) detailCount?: number
  @ApiProperty() available!: boolean
  @ApiProperty() registrationOpen!: boolean
  @ApiProperty({ required: false }) registrationOverride?: boolean
}
export class PublicActivityListResponseDto { @ApiProperty({ type: () => [PublicActivityResponseDto] }) items!: PublicActivityResponseDto[]; @ApiProperty({ required: false }) page?: number; @ApiProperty({ required: false }) pageSize?: number; @ApiProperty({ required: false }) total?: number }
export const ACTIVITY_RESPONSE_MODELS = [AdminActivityResponseDto, AdminActivityListResponseDto, PublicActivityResponseDto, PublicActivityListResponseDto] as const

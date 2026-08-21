import { ApiProperty } from '@nestjs/swagger'

export class AdminResourceResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty({ format: 'uuid' }) centerId!: string
  @ApiProperty() slug!: string
  @ApiProperty({ enum: ['draft', 'published', 'offline'] }) status!: string
  @ApiProperty() version!: number
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) publishedAt!: string | null
  @ApiProperty() title!: string
  @ApiProperty() summary!: string
  @ApiProperty({ enum: ['article', 'pdf', 'docx', 'archive', 'external'] }) kind!: string
  @ApiProperty({ enum: ['web', 'pdf', 'docx', 'zip', 'external'] }) format!: string
  @ApiProperty() versionLabel!: string
  @ApiProperty({ enum: ['public', 'member'] }) access!: string
  @ApiProperty({ enum: ['available', 'unavailable'] }) availability!: string
  @ApiProperty() content!: string
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) attachmentId!: string | null
  @ApiProperty() revisionNumber!: number
}

export class AdminResourceVersionResponseDto {
  @ApiProperty() versionLabel!: string
  @ApiProperty({ enum: ['public', 'member'] }) access!: string
  @ApiProperty({ enum: ['available', 'unavailable'] }) availability!: string
  @ApiProperty() content!: string
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) attachmentId!: string | null
  @ApiProperty() revisionNumber!: number
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: string
}

export class AdminResourceVersionListResponseDto { @ApiProperty({ type: () => [AdminResourceVersionResponseDto] }) items!: AdminResourceVersionResponseDto[] }
export class PublicResourceResponseDto {
  @ApiProperty() slug!: string
  @ApiProperty() title!: string
  @ApiProperty() summary!: string
  @ApiProperty({ enum: ['article', 'pdf', 'docx', 'archive', 'external'] }) kind!: string
  @ApiProperty({ enum: ['web', 'pdf', 'docx', 'zip', 'external'] }) format!: string
  @ApiProperty() versionLabel!: string
  @ApiProperty({ enum: ['public', 'member'] }) access!: string
  @ApiProperty() content!: string
  @ApiProperty({ required: false, type: Object }) variant?: { url: string; thumbnailUrl?: string }
}
export class PublicResourceSummaryDto {
  @ApiProperty() slug!: string
  @ApiProperty() title!: string
  @ApiProperty() summary!: string
  @ApiProperty({ enum: ['article', 'pdf', 'docx', 'archive', 'external'] }) kind!: string
  @ApiProperty({ enum: ['web', 'pdf', 'docx', 'zip', 'external'] }) format!: string
  @ApiProperty() versionLabel!: string
  @ApiProperty({ enum: ['public', 'member'] }) access!: string
}
export class PublicResourceListResponseDto { @ApiProperty({ type: () => [PublicResourceSummaryDto] }) items!: PublicResourceSummaryDto[] }
export const RESOURCE_RESPONSE_MODELS = [AdminResourceResponseDto, AdminResourceVersionResponseDto, AdminResourceVersionListResponseDto, PublicResourceResponseDto, PublicResourceSummaryDto, PublicResourceListResponseDto] as const

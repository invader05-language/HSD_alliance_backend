import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { MediaAttachmentResponseDto } from '../../media/dto/media-attachment.dto'

export class AdminGalleryResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty({ format: 'uuid' }) centerId!: string
  @ApiProperty() slug!: string
  @ApiProperty({ enum: ['draft', 'published', 'offline'] }) status!: string
  @ApiProperty() version!: number
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) publishedAt!: string | null
  @ApiProperty() title!: string
  @ApiProperty() category!: string
  @ApiProperty() year!: string
  @ApiProperty() description!: string
  @ApiProperty({ type: String, nullable: true }) team!: string | null
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) coverAttachmentId!: string | null
  @ApiProperty({ type: [String] }) detailAttachmentIds!: string[]
  @ApiProperty({ type: () => MediaAttachmentResponseDto, nullable: true }) cover!: Record<string, unknown> | null
  @ApiProperty({ type: () => [MediaAttachmentResponseDto] }) details!: Array<Record<string, unknown>>
  @ApiProperty() revisionNumber!: number
}

export class AdminGalleryListResponseDto {
  @ApiProperty({ type: () => [AdminGalleryResponseDto] }) items!: AdminGalleryResponseDto[]
}

export class PublicGalleryMediaResponseDto {
  @ApiProperty({ enum: ['image', 'video'] }) kind!: string
  @ApiProperty({ enum: ['cover', 'detail'] }) role!: string
  @ApiProperty() title!: string
  @ApiProperty() caption!: string
  @ApiPropertyOptional({ type: String }) alt?: string
  @ApiProperty({ enum: ['wide', 'landscape', 'portrait'] }) aspect!: string
  @ApiProperty({ minimum: 0 }) sortOrder!: number
  @ApiProperty() url!: string
  @ApiPropertyOptional() thumbnailUrl?: string
}

export class PublicGalleryResponseDto {
  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true, description: '最后一次成功公开的时间' }) publishedAt?: string | null
  @ApiProperty() slug!: string
  @ApiProperty() title!: string
  @ApiProperty() category!: string
  @ApiProperty() year!: string
  @ApiProperty() description!: string
  @ApiProperty({ type: () => PublicGalleryMediaResponseDto }) cover!: PublicGalleryMediaResponseDto
  @ApiPropertyOptional({ type: () => [PublicGalleryMediaResponseDto] }) details?: PublicGalleryMediaResponseDto[]
  @ApiPropertyOptional({ description: '仅列表响应返回的详情素材数量' }) detailCount?: number
  @ApiProperty() available!: boolean
}

export class PublicGalleryListResponseDto {
  @ApiProperty({ type: () => [PublicGalleryResponseDto] }) items!: PublicGalleryResponseDto[]
  @ApiProperty({ required: false }) page?: number
  @ApiProperty({ required: false }) pageSize?: number
  @ApiProperty({ required: false }) total?: number
}

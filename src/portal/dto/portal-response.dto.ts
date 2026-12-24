import { ApiProperty, ApiPropertyOptional, getSchemaPath } from '@nestjs/swagger'
import { PublicContentResponseDto } from '../../content/dto/content-response.dto'

export class PortalCatalogSnapshotResponseDto {
  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true, description: '被引用内容最后一次成功公开的时间' }) publishedAt?: string | null
  @ApiProperty() slug!: string
  @ApiProperty() title!: string
  @ApiPropertyOptional({ type: String, nullable: true }) summary?: string | null
  @ApiPropertyOptional() category?: string
  @ApiPropertyOptional() year?: string
  @ApiPropertyOptional() description?: string
  @ApiPropertyOptional() achievement?: string
  @ApiPropertyOptional() projectStage?: string
  @ApiPropertyOptional() challenge?: string
  @ApiPropertyOptional() solution?: string
  @ApiPropertyOptional({ type: [Object] }) members?: Array<{ name: string }>
  @ApiPropertyOptional({ type: Number, nullable: true }) displayOrder?: number | null
  @ApiPropertyOptional({ type: Number, minimum: 0 }) memberCount?: number
  @ApiPropertyOptional({ type: Object, nullable: true }) cover?: Record<string, unknown> | null
  @ApiPropertyOptional({ type: [Object] }) details?: Array<Record<string, unknown>>
  @ApiPropertyOptional() available?: boolean
  @ApiPropertyOptional() type?: string
  @ApiPropertyOptional() date?: string
  @ApiPropertyOptional() time?: string
  @ApiPropertyOptional() location?: string
  @ApiPropertyOptional() content?: string
  @ApiPropertyOptional({ type: [String] }) agenda?: string[]
  @ApiPropertyOptional({ format: 'date-time' }) registrationEndAt?: string
  @ApiPropertyOptional() registrationOpen?: boolean
  @ApiPropertyOptional() versionLabel?: string
  @ApiPropertyOptional({ enum: ['public', 'member'] }) access?: 'public' | 'member'
  @ApiPropertyOptional({ enum: ['article', 'pdf', 'docx', 'archive', 'external'] }) kind?: string
  @ApiPropertyOptional({ enum: ['web', 'pdf', 'docx', 'zip', 'external'] }) format?: string
  @ApiPropertyOptional({ type: Object }) variant?: Record<string, unknown>
}

export class PortalReferenceResponseDto {
  @ApiProperty({ enum: ['flash', 'article', 'notice', 'project', 'activity', 'gallery', 'resource'] })
  entityType!: 'flash' | 'article' | 'notice' | 'project' | 'activity' | 'gallery' | 'resource'

  @ApiProperty({ description: 'The persisted source identifier for the configured entry' })
  sourceId!: string
}

export class PortalResolvedEntryResponseDto {
  @ApiProperty({ enum: ['flash', 'news', 'projects', 'activities', 'gallery', 'resources'] })
  slot!: 'flash' | 'news' | 'projects' | 'activities' | 'gallery' | 'resources'
  @ApiProperty({ minimum: 1, maximum: 4 }) position!: number
  @ApiProperty({
    nullable: true,
    oneOf: [
      { $ref: getSchemaPath(PublicContentResponseDto) },
      { $ref: getSchemaPath(PortalCatalogSnapshotResponseDto) },
    ],
  })
  content!: PublicContentResponseDto | PortalCatalogSnapshotResponseDto | null
  @ApiPropertyOptional({ type: () => PortalReferenceResponseDto, description: 'Original reference when the configured source is unavailable' })
  reference?: PortalReferenceResponseDto
  @ApiPropertyOptional({ description: 'Machine-readable reason why the configured source could not be resolved' })
  invalidReason?: string
}

export class AdminPortalConfigurationResponseDto {
  @ApiProperty({ minimum: 0 }) version!: number
  @ApiProperty({ type: () => [PortalResolvedEntryResponseDto] }) entries!: PortalResolvedEntryResponseDto[]
  @ApiProperty({ type: Object, description: 'Global home/join visual attachment references' })
  visuals!: Record<string, { attachmentId?: string; alt?: string }>
}

export class PublishedPortalConfigurationResponseDto extends AdminPortalConfigurationResponseDto {
  @ApiProperty({ format: 'date-time' }) publishedAt!: string
}

export class PublicPortalResponseDto {
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) publishedAt!: string | null
  @ApiProperty({ type: () => [PortalResolvedEntryResponseDto] }) entries!: PortalResolvedEntryResponseDto[]
  @ApiPropertyOptional({ type: Object }) visuals?: Record<string, { url: string; thumbnailUrl?: string; alt: string }>
}

export const PORTAL_RESPONSE_MODELS = [
  PortalCatalogSnapshotResponseDto,
  PortalReferenceResponseDto,
  PortalResolvedEntryResponseDto,
  AdminPortalConfigurationResponseDto,
  PublishedPortalConfigurationResponseDto,
  PublicPortalResponseDto,
] as const

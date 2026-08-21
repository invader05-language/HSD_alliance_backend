import { ApiProperty, ApiPropertyOptional, getSchemaPath } from '@nestjs/swagger'

const contentKinds = ['flash', 'article', 'notice'] as const
const contentStatuses = ['draft', 'review', 'pending_publication', 'published', 'offline'] as const

export class ContentHeadingBlockResponseDto {
  @ApiProperty({ enum: ['heading'] }) type!: 'heading'
  @ApiProperty({ enum: [2, 3] }) level!: 2 | 3
  @ApiProperty() text!: string
}

export class ContentParagraphBlockResponseDto {
  @ApiProperty({ enum: ['paragraph'] }) type!: 'paragraph'
  @ApiProperty() text!: string
}

export class ContentImageBlockResponseDto {
  @ApiProperty({ enum: ['image'] }) type!: 'image'
  @ApiProperty() url!: string
  @ApiProperty() alt!: string
  @ApiPropertyOptional() caption?: string
}

export class ContentAttachmentImageBlockResponseDto {
  @ApiProperty({ enum: ['image'] }) type!: 'image'
  @ApiProperty({ format: 'uuid' }) attachmentId!: string
  @ApiProperty() alt!: string
  @ApiPropertyOptional() caption?: string
}

const blocksProperty = {
  type: 'array' as const,
  items: {
    oneOf: [
      { $ref: getSchemaPath(ContentHeadingBlockResponseDto) },
      { $ref: getSchemaPath(ContentParagraphBlockResponseDto) },
      { $ref: getSchemaPath(ContentImageBlockResponseDto) },
    ],
  },
}

export class ContentWorkingRevisionResponseDto {
  @ApiProperty({ minimum: 1 }) revisionNumber!: number
  @ApiProperty() title!: string
  @ApiProperty({ type: String, nullable: true }) summary!: string | null
  @ApiProperty({ type: String, nullable: true }) tag!: string | null
  @ApiProperty({ type: String, nullable: true }) internalTarget!: string | null
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) expiresAt!: string | null
  @ApiProperty({
    type: 'array', items: { oneOf: [
      { $ref: getSchemaPath(ContentHeadingBlockResponseDto) },
      { $ref: getSchemaPath(ContentParagraphBlockResponseDto) },
      { $ref: getSchemaPath(ContentAttachmentImageBlockResponseDto) },
    ] },
  }) blocks!: Array<
    ContentHeadingBlockResponseDto | ContentParagraphBlockResponseDto | ContentAttachmentImageBlockResponseDto
  >
  @ApiProperty({ type: String, nullable: true }) internalNote!: string | null
}

export class AdminContentResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty({ format: 'uuid' }) publicId!: string
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) centerId!: string | null
  @ApiProperty() slug!: string
  @ApiProperty({ enum: contentKinds }) kind!: typeof contentKinds[number]
  @ApiProperty({ enum: contentStatuses }) status!: typeof contentStatuses[number]
  @ApiProperty({ minimum: 1 }) version!: number
  @ApiProperty({ type: () => ContentWorkingRevisionResponseDto, nullable: true })
  workingRevision!: ContentWorkingRevisionResponseDto | null
  @ApiProperty({ type: Number, nullable: true }) publishedRevisionNumber!: number | null
  @ApiProperty({ type: String, nullable: true }) rejectionReason!: string | null
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) publishedAt!: string | null
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) offlineAt!: string | null
  @ApiProperty({ type: String, nullable: true }) offlineReason!: string | null
}

export class PublicContentResponseDto {
  @ApiProperty() slug!: string
  @ApiProperty({ enum: contentKinds }) kind!: typeof contentKinds[number]
  @ApiProperty() title!: string
  @ApiProperty({ type: String, nullable: true }) summary!: string | null
  @ApiProperty({ type: String, nullable: true }) tag!: string | null
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) expiresAt!: string | null
  @ApiProperty(blocksProperty) blocks!: Array<
    ContentHeadingBlockResponseDto | ContentParagraphBlockResponseDto | ContentImageBlockResponseDto
  >
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) publishedAt!: string | null
}

export class PublicContentListResponseDto {
  @ApiProperty({ type: () => [PublicContentResponseDto] }) items!: PublicContentResponseDto[]
}

export const CONTENT_RESPONSE_MODELS = [
  ContentHeadingBlockResponseDto,
  ContentParagraphBlockResponseDto,
  ContentImageBlockResponseDto,
  ContentAttachmentImageBlockResponseDto,
  ContentWorkingRevisionResponseDto,
  AdminContentResponseDto,
  PublicContentResponseDto,
  PublicContentListResponseDto,
] as const

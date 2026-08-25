import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { Type } from 'class-transformer'
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator'

export const publicTimelineKinds = ['activity', 'article', 'notice'] as const
export type PublicTimelineKind = typeof publicTimelineKinds[number]

export class ListPublicTimelineDto {
  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 100, default: 1 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  page?: number

  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 100, default: 12 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  pageSize?: number

  @ApiPropertyOptional({ enum: publicTimelineKinds })
  @IsOptional() @IsIn(publicTimelineKinds)
  kind?: PublicTimelineKind
}

export class PublicTimelineItemDto {
  @ApiProperty({ enum: publicTimelineKinds }) entityType!: PublicTimelineKind
  @ApiProperty() slug!: string
  @ApiProperty() title!: string
  @ApiProperty({ type: String, nullable: true }) summary!: string | null
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) publishedAt!: string | null
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) eventAt!: string | null
  @ApiProperty() available!: boolean
  @ApiProperty({ type: Object, nullable: true, required: false }) media?: Record<string, unknown> | null
  @ApiProperty() to!: string
}

export class PublicTimelineListResponseDto {
  @ApiProperty({ type: () => [PublicTimelineItemDto] }) items!: PublicTimelineItemDto[]
  @ApiProperty() page!: number
  @ApiProperty() pageSize!: number
  @ApiProperty() total!: number
}

export const PUBLIC_TIMELINE_RESPONSE_MODELS = [PublicTimelineItemDto, PublicTimelineListResponseDto] as const

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { IsArray, IsISO8601, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, Validate } from 'class-validator'
import { ContentBlocksValidator } from './content-blocks.validator'

export const contentKinds = ['flash', 'article', 'notice'] as const
export type ContentKindInput = typeof contentKinds[number]

export class CreateContentDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  centerId!: string

  @ApiProperty({ enum: contentKinds })
  @IsIn(contentKinds)
  kind!: ContentKindInput

  @ApiPropertyOptional({ example: 'community-update', description: '可选；留空时由服务端根据标题生成唯一地址' })
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  @MaxLength(120)
  slug?: string

  @ApiProperty({ maxLength: 120 })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  title!: string

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  summary?: string

  @ApiPropertyOptional({ maxLength: 40 })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  tag?: string

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  internalTarget?: string

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601({ strict: true })
  expiresAt?: string

  @ApiPropertyOptional({ type: 'array', items: { type: 'object' }, default: [] })
  @IsOptional()
  @IsArray()
  @Validate(ContentBlocksValidator)
  blocks: unknown[] = []

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  internalNote?: string
}

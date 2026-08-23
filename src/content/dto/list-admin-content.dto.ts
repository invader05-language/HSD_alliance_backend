import { ApiPropertyOptional } from '@nestjs/swagger'
import { Transform, Type } from 'class-transformer'
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator'
import { contentKinds } from './create-content.dto'

export const adminContentStatuses = ['draft', 'review', 'pending_publication', 'published', 'offline'] as const

export class ListAdminContentDto {
  @ApiPropertyOptional({ type: 'integer', default: 1, minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1

  @ApiPropertyOptional({ type: 'integer', default: 20, minimum: 1, maximum: 100 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize: number = 20

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @MaxLength(100)
  q?: string

  @ApiPropertyOptional({ enum: adminContentStatuses })
  @IsOptional()
  @IsIn(adminContentStatuses)
  status?: typeof adminContentStatuses[number]

  @ApiPropertyOptional({ enum: contentKinds })
  @IsOptional()
  @IsIn(contentKinds)
  kind?: typeof contentKinds[number]

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  centerId?: string
}

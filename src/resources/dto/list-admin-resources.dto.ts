import { ApiPropertyOptional } from '@nestjs/swagger'
import { Transform, Type } from 'class-transformer'
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator'

export const adminResourceStatuses = ['draft', 'published', 'offline'] as const
export const adminResourceKinds = ['article', 'pdf', 'docx', 'archive', 'external'] as const
export const adminResourceFormats = ['web', 'pdf', 'docx', 'zip', 'external'] as const
export const adminResourceAccess = ['public', 'member'] as const
export const adminResourceAvailability = ['available', 'unavailable'] as const

export class ListAdminResourcesDto {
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

  @ApiPropertyOptional({ enum: adminResourceStatuses })
  @IsOptional()
  @IsIn(adminResourceStatuses)
  status?: typeof adminResourceStatuses[number]

  @ApiPropertyOptional({ enum: adminResourceKinds })
  @IsOptional()
  @IsIn(adminResourceKinds)
  kind?: typeof adminResourceKinds[number]

  @ApiPropertyOptional({ enum: adminResourceFormats })
  @IsOptional()
  @IsIn(adminResourceFormats)
  format?: typeof adminResourceFormats[number]

  @ApiPropertyOptional({ enum: adminResourceAccess })
  @IsOptional()
  @IsIn(adminResourceAccess)
  access?: typeof adminResourceAccess[number]

  @ApiPropertyOptional({ enum: adminResourceAvailability })
  @IsOptional()
  @IsIn(adminResourceAvailability)
  availability?: typeof adminResourceAvailability[number]

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  centerId?: string
}

import { ApiPropertyOptional } from '@nestjs/swagger'
import { Transform, Type } from 'class-transformer'
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator'
import { uploadKinds } from './upload.dto'

export const uploadStatuses = ['uploading', 'processing', 'ready', 'failed', 'expired'] as const

export class ListAdminUploadsDto {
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

  @ApiPropertyOptional({ enum: uploadStatuses })
  @IsOptional()
  @IsIn(uploadStatuses)
  status?: typeof uploadStatuses[number]

  @ApiPropertyOptional({ enum: uploadKinds })
  @IsOptional()
  @IsIn(uploadKinds)
  kind?: typeof uploadKinds[number]

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  centerId?: string
}

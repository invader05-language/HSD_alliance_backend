import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { Transform } from 'class-transformer'
import { IsBoolean, IsInt, IsOptional, IsString, Length, Min } from 'class-validator'

export type { BatchLifecycleCommand } from '../recruitment-status'

export class RecruitmentBatchCommandDto {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  expectedVersion!: number

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  confirmed?: boolean

  @ApiPropertyOptional({ minLength: 1, maxLength: 500 })
  @IsOptional()
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @Length(1, 500)
  reason?: string
}

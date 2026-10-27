import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { IsBoolean, IsInt, IsOptional, IsString, Matches, MaxLength, Min } from 'class-validator'

export class AdvanceAssessmentDto {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  expectedVersion!: number

  @ApiProperty()
  @IsBoolean()
  confirmed!: boolean

  @ApiPropertyOptional({ pattern: '^sha256:[a-f0-9]{64}$' })
  @IsOptional()
  @Matches(/^sha256:[a-f0-9]{64}$/)
  previewFingerprint?: string

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string
}

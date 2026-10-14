import { RecruitmentRoundOutcome } from '@prisma/client'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator'

export class RecordRoundResultDto {
  @ApiProperty({ minimum: 1, description: 'Compatibility field. Required positive integer; ignored for personal mutation version checks.' })
  @IsInt()
  @Min(1)
  expectedVersion!: number

  @ApiProperty({ minimum: 1, maximum: 3 })
  @IsInt()
  @Min(1)
  @Max(3)
  round!: number

  @ApiProperty({ enum: RecruitmentRoundOutcome })
  @IsEnum(RecruitmentRoundOutcome)
  outcome!: RecruitmentRoundOutcome

  @ApiPropertyOptional({ maxLength: 4000 })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  internalNote?: string
}

import { RecruitmentFinalDecision } from '@prisma/client'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { IsEnum, IsInt, IsOptional, IsUUID, Min } from 'class-validator'

export class DecideAdjustmentDto {
  @ApiProperty({ minimum: 1, description: 'Compatibility field. Required positive integer; ignored for personal mutation version checks.' })
  @IsInt()
  @Min(1)
  expectedVersion!: number

  @ApiProperty({ enum: RecruitmentFinalDecision })
  @IsEnum(RecruitmentFinalDecision)
  decision!: RecruitmentFinalDecision

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  targetCenterId?: string
}

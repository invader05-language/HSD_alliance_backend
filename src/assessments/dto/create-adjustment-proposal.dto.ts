import { ApiProperty } from '@nestjs/swagger'
import { IsInt, IsUUID, Min } from 'class-validator'

export class CreateAdjustmentProposalDto {
  @ApiProperty({ minimum: 1, description: 'Compatibility field. Required positive integer; ignored for personal mutation version checks.' })
  @IsInt()
  @Min(1)
  expectedVersion!: number

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  targetCenterId!: string
}

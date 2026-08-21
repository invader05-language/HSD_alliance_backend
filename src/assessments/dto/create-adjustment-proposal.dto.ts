import { ApiProperty } from '@nestjs/swagger'
import { IsInt, IsUUID, Min } from 'class-validator'

export class CreateAdjustmentProposalDto {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  expectedVersion!: number

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  targetCenterId!: string
}

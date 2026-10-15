import { BaizeDirection } from '@prisma/client'
import { ApiProperty } from '@nestjs/swagger'
import { Equals, IsEnum, IsInt, IsUUID } from 'class-validator'

export class CreateAssessmentTransferDto {
  @ApiProperty({ format: 'uuid', description: 'Active Baize center. Server verifies the center identity.' })
  @IsUUID() targetCenterId!: string

  @ApiProperty({ enum: BaizeDirection })
  @IsEnum(BaizeDirection) baizeDirection!: BaizeDirection

  @ApiProperty({ enum: [1], description: 'Transfer is only permitted before global round-one advancement.' })
  @IsInt() @Equals(1) expectedCurrentRound!: number
}

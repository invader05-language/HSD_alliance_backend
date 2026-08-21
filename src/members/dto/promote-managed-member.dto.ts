import { BaizeDirection } from '@prisma/client'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { IsBoolean, IsEnum, IsIn, IsInt, IsOptional, IsUUID, Min } from 'class-validator'

export class PromoteManagedMemberDto {
  @ApiProperty({ description: 'Explicit confirmation of the identity transition' })
  @IsBoolean()
  confirmed!: boolean

  @ApiProperty({ minimum: 1, description: 'Required optimistic-lock person version' })
  @IsInt()
  @Min(1)
  expectedVersion!: number

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  centerId!: string

  @ApiProperty({ enum: ['REGULAR', 'CORE'] })
  @IsIn(['REGULAR', 'CORE'])
  duty!: 'REGULAR' | 'CORE'

  @ApiPropertyOptional({ enum: BaizeDirection, description: 'Required only for a Baize member' })
  @IsOptional()
  @IsEnum(BaizeDirection)
  baizeDirection?: BaizeDirection
}

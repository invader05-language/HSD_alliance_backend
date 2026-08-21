import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { IsBoolean, IsIn, IsInt, IsOptional, IsUUID, Min } from 'class-validator'

export class CreateMembershipDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  personId!: string

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  centerId!: string

  @ApiProperty({ enum: ['REGULAR', 'CORE'] })
  @IsIn(['REGULAR', 'CORE'])
  duty!: 'REGULAR' | 'CORE'

  @ApiProperty({ minimum: 1, description: 'Current person version read before assigning a center' })
  @IsInt()
  @Min(1)
  expectedPersonVersion!: number
}

export class UpdateMembershipDto {
  @ApiProperty({ minimum: 1, description: 'Current membership version' })
  @IsInt()
  @Min(1)
  expectedVersion!: number

  @ApiPropertyOptional({ enum: ['REGULAR', 'CORE'] })
  @IsOptional()
  @IsIn(['REGULAR', 'CORE'])
  duty?: 'REGULAR' | 'CORE'
}

export class RetireMembershipDto {
  @ApiProperty({ minimum: 1, description: 'Current membership version' })
  @IsInt()
  @Min(1)
  expectedVersion!: number

  @ApiProperty({ type: Boolean, example: true })
  @IsBoolean()
  @IsIn([true])
  confirmed!: true
}

import { Type } from 'class-transformer'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { IsBoolean, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator'

export class AppointOrganizationPositionDto {
  @ApiProperty({ minimum: 1, description: 'Optimistic-lock target account version' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedAccountVersion!: number

  @ApiProperty({ minimum: 1, description: 'Optimistic-lock target membership version' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedMembershipVersion!: number
}

export class RevokeOrganizationPositionDto {
  @ApiProperty({ minimum: 1, description: 'Optimistic-lock active position version' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedPositionVersion!: number

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string
}

export class SetCoreMembershipDto {
  @ApiProperty()
  @IsBoolean()
  core!: boolean

  @ApiProperty({ minimum: 1, description: 'Optimistic-lock target membership version' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedMembershipVersion!: number
}

export class HandoverCenterMinisterDto {
  @ApiProperty({ minimum: 1, description: 'Optimistic-lock outgoing minister position version' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedOutgoingPositionVersion!: number

  @ApiProperty({ minimum: 1, description: 'Optimistic-lock incoming account version' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedIncomingAccountVersion!: number

  @ApiProperty({ minimum: 1, description: 'Optimistic-lock incoming membership version' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedIncomingMembershipVersion!: number

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string
}

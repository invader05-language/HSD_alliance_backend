import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, Min } from 'class-validator'

export class CreateCoreMemberDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  personId!: string

  @ApiProperty({ minimum: 1, description: 'Current active membership version' })
  @IsInt()
  @Min(1)
  expectedMembershipVersion!: number

  @ApiPropertyOptional({ minimum: 1, description: 'Required current core-record version when reactivating a retired relation' })
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedCoreVersion?: number

  @ApiProperty({ example: '项目负责人' })
  @IsString()
  @Length(2, 50)
  roleTitle!: string

  @ApiProperty({ minimum: 0, maximum: 100000 })
  @IsInt()
  @Min(0)
  @Max(100000)
  sortOrder!: number
}

export class UpdateCoreMemberDto {
  @ApiProperty({ minimum: 1, description: 'Current core record version' })
  @IsInt()
  @Min(1)
  expectedVersion!: number

  @ApiPropertyOptional({ example: '项目负责人' })
  @IsOptional()
  @IsString()
  @Length(2, 50)
  roleTitle?: string

  @ApiPropertyOptional({ minimum: 0, maximum: 100000 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100000)
  sortOrder?: number
}

export class RetireCoreMemberDto {
  @ApiProperty({ minimum: 1, description: 'Current core record version' })
  @IsInt()
  @Min(1)
  expectedVersion!: number

  @ApiProperty({ type: Boolean, example: true })
  @IsBoolean()
  @IsIn([true])
  confirmed!: true
}

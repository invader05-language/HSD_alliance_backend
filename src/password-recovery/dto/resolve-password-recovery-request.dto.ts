import { ApiProperty } from '@nestjs/swagger'
import { IsBoolean, IsIn, IsInt, IsString, Length, Min } from 'class-validator'

export class ResolvePasswordRecoveryRequestDto {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  requestVersion!: number

  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  accountVersion!: number

  @ApiProperty({ type: Boolean, default: true })
  @IsBoolean()
  @IsIn([true])
  contactedInPerson!: true

  @ApiProperty({ type: Boolean, default: true })
  @IsBoolean()
  @IsIn([true])
  identityMatched!: true

  @ApiProperty({ type: Boolean, default: true })
  @IsBoolean()
  @IsIn([true])
  organizationMatched!: true

  @ApiProperty({ minLength: 10, maxLength: 500 })
  @IsString()
  @Length(10, 500)
  resolutionReason!: string
}

export class RejectPasswordRecoveryRequestDto {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  requestVersion!: number

  @ApiProperty({ minLength: 10, maxLength: 500 })
  @IsString()
  @Length(10, 500)
  resolutionReason!: string
}

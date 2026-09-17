import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min, MinLength } from 'class-validator'

export class TransferMembershipDto {
  @ApiProperty({ format: 'uuid', description: 'The active center that will own the member after the transfer' })
  @IsUUID()
  targetCenterId!: string

  @ApiProperty({ minimum: 1, description: 'Current center-membership version' })
  @IsInt()
  @Min(1)
  expectedMembershipVersion!: number

  @ApiProperty({ minimum: 1, description: 'Current person version' })
  @IsInt()
  @Min(1)
  expectedPersonVersion!: number

  @ApiProperty({ minLength: 2, maxLength: 200, description: 'Required reason recorded in the audit trail' })
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  reason!: string

  @ApiProperty({ type: Boolean, example: true })
  @IsBoolean()
  @IsIn([true])
  confirmed!: true

  @ApiPropertyOptional({ enum: ['HARMONYOS_DEVELOPMENT', 'BACKEND_ARCHITECTURE', 'AIGC_LARGE_MODEL', 'UI_UX_DESIGN', 'EMBEDDED_DEVELOPMENT'] })
  @IsOptional()
  @IsIn(['HARMONYOS_DEVELOPMENT', 'BACKEND_ARCHITECTURE', 'AIGC_LARGE_MODEL', 'UI_UX_DESIGN', 'EMBEDDED_DEVELOPMENT'])
  baizeDirection?: 'HARMONYOS_DEVELOPMENT' | 'BACKEND_ARCHITECTURE' | 'AIGC_LARGE_MODEL' | 'UI_UX_DESIGN' | 'EMBEDDED_DEVELOPMENT'
}

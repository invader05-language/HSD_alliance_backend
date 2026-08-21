import { ApiProperty } from '@nestjs/swagger'
import { IsBoolean, IsDateString, IsInt, IsString, Matches, MaxLength, Min } from 'class-validator'

export class CreateHonorDto {
  @ApiProperty({ minimum: 0, maximum: 0 }) @IsInt() @Min(0) expectedVersion!: number
  @ApiProperty() @IsString() @Matches(/\S/, { message: 'title must contain non-whitespace characters' }) @MaxLength(200) title!: string
  @ApiProperty() @IsString() @Matches(/\S/, { message: 'type must contain non-whitespace characters' }) @MaxLength(80) type!: string
  @ApiProperty() @IsString() @MaxLength(3000) description!: string
  @ApiProperty({ format: 'date', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }) @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'awardedAt must use YYYY-MM-DD' }) @IsDateString({ strict: true }) awardedAt!: string
  @ApiProperty({ description: 'Private evidence reference; never published.' }) @IsString() @MaxLength(1000) proofReference!: string
  @ApiProperty() @IsBoolean() publicConsent!: boolean
}

export class HonorCommandDto { @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedVersion!: number }
export class UpdateHonorConsentDto extends HonorCommandDto { @ApiProperty() @IsBoolean() publicConsent!: boolean }

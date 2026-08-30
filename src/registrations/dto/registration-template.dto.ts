import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min, ValidateNested } from 'class-validator'
import { Type } from 'class-transformer'
import { REGISTRATION_FIELD_TYPES, type RegistrationFieldType } from '../registration-template'

export class RegistrationTemplateFieldDto {
  @ApiProperty({ pattern: '^[a-z][a-z0-9_-]{1,63}$' }) @IsString() @MaxLength(64) id!: string
  @ApiProperty({ enum: REGISTRATION_FIELD_TYPES }) @IsIn(REGISTRATION_FIELD_TYPES) type!: RegistrationFieldType
  @ApiProperty({ maxLength: 100 }) @IsString() @MaxLength(100) label!: string
  @ApiPropertyOptional({ maxLength: 500 }) @IsOptional() @IsString() @MaxLength(500) helpText?: string
  @ApiProperty() @IsBoolean() required!: boolean
  @ApiProperty({ minimum: 1, maximum: 20 }) @IsInt() @Min(1) @Max(20) order!: number
  @ApiPropertyOptional({ type: [String], maxItems: 100 }) @IsOptional() @IsArray() @IsString({ each: true }) options?: string[]
  @ApiPropertyOptional({ minimum: 0, maximum: 5000 }) @IsOptional() @IsInt() @Min(0) @Max(5000) minLength?: number
  @ApiPropertyOptional({ minimum: 0, maximum: 5000 }) @IsOptional() @IsInt() @Min(0) @Max(5000) maxLength?: number
  @ApiPropertyOptional() @IsOptional() @IsNumber() min?: number
  @ApiPropertyOptional() @IsOptional() @IsNumber() max?: number
  @ApiPropertyOptional({ minimum: 1, maximum: 100 }) @IsOptional() @IsInt() @Min(1) @Max(100) maxItems?: number
}

export class SaveRegistrationTemplateDto {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedVersion!: number
  @ApiProperty({ type: () => [RegistrationTemplateFieldDto] }) @IsArray() @ValidateNested({ each: true }) @Type(() => RegistrationTemplateFieldDto) fields!: RegistrationTemplateFieldDto[]
}

export class PublishRegistrationTemplateDto {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedVersion!: number
}

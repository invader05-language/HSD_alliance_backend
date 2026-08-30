import { ApiProperty } from '@nestjs/swagger'
import { ApiPropertyOptional } from '@nestjs/swagger'
import { IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator'

export class CreateRegistrationDto {
  @ApiProperty({ minimum: 0, maximum: 0 }) @IsInt() @Min(0) expectedVersion!: number
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() templateRevisionId?: string
  @ApiPropertyOptional({ type: Object }) @IsOptional() @IsObject() answers?: Record<string, unknown>
}

export class RegistrationCommandDto {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedVersion!: number
}

export class DecideRegistrationDto extends RegistrationCommandDto {
  @ApiProperty({ enum: ['accepted', 'rejected'] }) @IsIn(['accepted', 'rejected']) status!: 'accepted' | 'rejected'
  @ApiProperty() @IsString() @MaxLength(500) reason!: string
}

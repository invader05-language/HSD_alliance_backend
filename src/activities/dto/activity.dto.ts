import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger'
import { ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, Min } from 'class-validator'

export class CreateActivityDto {
  @ApiProperty({ minimum: 0, maximum: 0 }) @IsInt() @Min(0) expectedVersion!: number
  @ApiProperty({ format: 'uuid' }) @IsUUID() centerId!: string
  @ApiProperty() @IsString() @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) @MaxLength(120) slug!: string
  @ApiProperty() @IsString() @MaxLength(200) title!: string
  @ApiProperty() @IsString() @MaxLength(100) type!: string
  @ApiProperty() @IsString() @MaxLength(20) date!: string
  @ApiProperty() @IsString() @MaxLength(40) time!: string
  @ApiProperty() @IsString() @MaxLength(300) location!: string
  @ApiProperty() @IsString() @MaxLength(1000) summary!: string
  @ApiProperty() @IsString() @MaxLength(5000) content!: string
  @ApiProperty({ type: [String] }) @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) agenda!: string[]
  @ApiPropertyOptional({ format: 'date-time', nullable: true }) @IsOptional() @IsDateString() registrationEndAt?: string
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() coverAttachmentId?: string
  @ApiPropertyOptional({ type: [String], maxItems: 6 }) @IsOptional() @IsArray() @ArrayMaxSize(6) @IsUUID(undefined, { each: true }) detailAttachmentIds?: string[]
}

export class UpdateActivityDto extends PartialType(OmitType(CreateActivityDto, ['expectedVersion'] as const)) {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) declare expectedVersion: number
}

export class ActivityCommandDto {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedVersion!: number
  @ApiPropertyOptional({ description: '允许在截止时间后由管理员手动重新开放报名' }) @IsOptional() @IsBoolean() overrideDeadline?: boolean
}

export class ActivityOfflineDto extends ActivityCommandDto {
  @ApiProperty() @IsString() @MaxLength(500) reason!: string
}

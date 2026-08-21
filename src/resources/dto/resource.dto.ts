import { ApiProperty } from '@nestjs/swagger'
import { IsEnum, IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, Min } from 'class-validator'

export class CreateResourceDto {
  @ApiProperty({ minimum: 0, maximum: 0 }) @IsInt() @Min(0) expectedVersion!: number
  @ApiProperty({ format: 'uuid' }) @IsUUID() centerId!: string
  @ApiProperty() @IsString() @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) @MaxLength(120) slug!: string
  @ApiProperty() @IsString() @MaxLength(200) title!: string
  @ApiProperty() @IsString() @MaxLength(3000) summary!: string
  @ApiProperty({ enum: ['ARTICLE', 'PDF', 'DOCX', 'ARCHIVE', 'EXTERNAL'] }) @IsEnum(['ARTICLE', 'PDF', 'DOCX', 'ARCHIVE', 'EXTERNAL']) kind!: 'ARTICLE' | 'PDF' | 'DOCX' | 'ARCHIVE' | 'EXTERNAL'
  @ApiProperty({ enum: ['WEB', 'PDF', 'DOCX', 'ZIP', 'EXTERNAL'] }) @IsEnum(['WEB', 'PDF', 'DOCX', 'ZIP', 'EXTERNAL']) format!: 'WEB' | 'PDF' | 'DOCX' | 'ZIP' | 'EXTERNAL'
  @ApiProperty({ enum: ['PUBLIC', 'MEMBER'] }) @IsEnum(['PUBLIC', 'MEMBER']) access!: 'PUBLIC' | 'MEMBER'
  @ApiProperty({ enum: ['AVAILABLE', 'UNAVAILABLE'] }) @IsEnum(['AVAILABLE', 'UNAVAILABLE']) availability!: 'AVAILABLE' | 'UNAVAILABLE'
  @ApiProperty() @IsString() @MaxLength(80) versionLabel!: string
  @ApiProperty() @IsString() @MaxLength(100000) content!: string
}

export class CreateResourceVersionDto {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedVersion!: number
  @ApiProperty() @IsString() @MaxLength(80) versionLabel!: string
  @ApiProperty() @IsString() @MaxLength(100000) content!: string
  @ApiProperty({ enum: ['PUBLIC', 'MEMBER'] }) @IsEnum(['PUBLIC', 'MEMBER']) access!: 'PUBLIC' | 'MEMBER'
  @ApiProperty({ enum: ['AVAILABLE', 'UNAVAILABLE'] }) @IsEnum(['AVAILABLE', 'UNAVAILABLE']) availability!: 'AVAILABLE' | 'UNAVAILABLE'
  @ApiProperty({ format: 'uuid', required: false, description: 'Required before publishing a non-article resource; must be an owned ready media attachment.' }) @IsOptional() @IsUUID() attachmentId?: string
}

export class ResourceCommandDto { @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedVersion!: number }

export class ResourceOfflineDto extends ResourceCommandDto { @ApiProperty() @IsString() @MaxLength(500) reason!: string }

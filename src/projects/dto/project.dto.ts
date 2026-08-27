import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger'
import { ArrayMaxSize, ArrayMinSize, IsArray, IsEnum, IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, Min } from 'class-validator'

export const PROJECT_CATEGORY_VALUES = ['CAMPUS_SERVICE', 'AI_APPLICATION', 'SMART_HARDWARE', 'INDUSTRY_DIGITALIZATION'] as const
export type ProjectCategory = typeof PROJECT_CATEGORY_VALUES[number]

export class CreateProjectDto {
  @ApiProperty({ minimum: 0, maximum: 0 }) @IsInt() @Min(0) expectedVersion!: number
  @ApiProperty({ format: 'uuid' }) @IsUUID() centerId!: string
  @ApiProperty() @IsString() @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) @MaxLength(120) slug!: string
  @ApiProperty() @IsString() @MaxLength(200) title!: string
  @ApiProperty() @IsString() @MaxLength(20) year!: string
  @ApiProperty() @IsString() @MaxLength(3000) description!: string
  @ApiProperty() @IsString() @MaxLength(1000) achievement!: string
  @ApiProperty() @IsString() @MaxLength(200) projectStage!: string
  @ApiProperty() @IsString() @MaxLength(2000) challenge!: string
  @ApiProperty() @IsString() @MaxLength(2000) solution!: string
  @ApiProperty({ enum: PROJECT_CATEGORY_VALUES }) @IsEnum(PROJECT_CATEGORY_VALUES) category!: ProjectCategory
  @ApiPropertyOptional({ type: Number, minimum: 1, nullable: true }) @IsOptional() @IsInt() @Min(1) displayOrder?: number | null
  @ApiPropertyOptional({ type: [String], format: 'uuid' }) @IsOptional() @IsArray() @ArrayMaxSize(100) @IsUUID(undefined, { each: true }) memberPersonIds?: string[]
  @ApiPropertyOptional({ type: [String], description: 'Project member names in display order' }) @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @IsString({ each: true }) @MaxLength(120, { each: true }) memberNames?: string[]
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() coverAttachmentId?: string
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(50) @IsUUID(undefined, { each: true }) detailAttachmentIds?: string[]
}

export class UpdateProjectDto extends PartialType(OmitType(CreateProjectDto, ['expectedVersion'] as const)) {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) declare expectedVersion: number
}

export class ProjectCommandDto {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedVersion!: number
}

export class ProjectOfflineDto extends ProjectCommandDto {
  @ApiProperty() @IsString() @MaxLength(500) reason!: string
}

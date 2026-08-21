import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { Type } from 'class-transformer'
import { IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, Matches, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator'

export const portalConfigurationSlots = ['flash', 'news', 'projects', 'activities', 'gallery', 'resources'] as const
export type PortalConfigurationSlotInput = typeof portalConfigurationSlots[number]
export const portalConfigurationEntityTypes = ['flash', 'article', 'notice', 'project', 'activity', 'gallery', 'resource'] as const
export type PortalConfigurationEntityTypeInput = typeof portalConfigurationEntityTypes[number]

export class PortalConfigurationEntryDto {
  @ApiProperty({ enum: portalConfigurationSlots, example: 'news' })
  @IsIn(portalConfigurationSlots)
  slot!: PortalConfigurationSlotInput

  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  position!: number

  @ApiPropertyOptional({ enum: portalConfigurationEntityTypes, example: 'project' })
  @IsOptional()
  @IsIn(portalConfigurationEntityTypes)
  entityType?: PortalConfigurationEntityTypeInput

  @ApiPropertyOptional({ example: 'public-project-source-id' })
  @ValidateIf((entry: PortalConfigurationEntryDto) => !entry.contentSlug)
  @IsString()
  sourceId?: string

  @ApiPropertyOptional({ example: 'community-update', deprecated: true })
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  contentSlug?: string
}

export class PortalVisualDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() attachmentId?: string
  @ApiPropertyOptional({ maxLength: 300 }) @IsOptional() @IsString() @MaxLength(300) alt?: string
}

export class PortalVisualsDto {
  @ApiPropertyOptional({ type: () => PortalVisualDto }) @IsOptional() @ValidateNested() @Type(() => PortalVisualDto) home?: PortalVisualDto
  @ApiPropertyOptional({ type: () => PortalVisualDto }) @IsOptional() @ValidateNested() @Type(() => PortalVisualDto) join?: PortalVisualDto
}

export class SavePortalConfigurationDto {
  @ApiProperty({ minimum: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedVersion?: number

  @ApiProperty({ type: () => [PortalConfigurationEntryDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PortalConfigurationEntryDto)
  entries!: PortalConfigurationEntryDto[]

  @ApiPropertyOptional({ type: () => PortalVisualsDto })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => PortalVisualsDto)
  visuals: PortalVisualsDto = {}
}

export class PublishPortalConfigurationDto {
  @ApiProperty({ minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number

  @ApiProperty({ description: 'Must be true to publish the global portal draft' })
  @IsBoolean()
  confirmed!: boolean
}

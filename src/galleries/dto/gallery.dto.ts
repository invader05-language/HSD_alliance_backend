import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger'
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, Min } from 'class-validator'

export const GALLERY_CATEGORY_CODES = ['event_documentary', 'visual_creation', 'video_work', 'people_stories'] as const
export type GalleryCategoryCode = typeof GALLERY_CATEGORY_CODES[number]

export class CreateGalleryDto {
  @ApiProperty() @IsInt() @Min(0) expectedVersion!: number
  @ApiProperty() @IsUUID() centerId!: string
  @ApiProperty() @IsString() @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) slug!: string
  @ApiProperty() @IsString() @MaxLength(200) title!: string
  @ApiPropertyOptional({ enum: GALLERY_CATEGORY_CODES, default: 'event_documentary' }) @IsOptional() @IsIn(GALLERY_CATEGORY_CODES) category?: GalleryCategoryCode
  @ApiPropertyOptional({ default: '2025' }) @IsOptional() @IsString() @Matches(/^\d{4}$/) year?: string
  @ApiProperty() @IsString() @MaxLength(3000) description!: string
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) team?: string
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() coverAttachmentId?: string
  @ApiPropertyOptional({ type: [String], maxItems: 20 }) @IsOptional() @IsArray() @ArrayMaxSize(20) @IsUUID('4', { each: true }) detailAttachmentIds?: string[]
}
export class UpdateGalleryDto extends PartialType(OmitType(CreateGalleryDto, ['expectedVersion'] as const)) { @ApiProperty() @IsInt() @Min(1) declare expectedVersion: number }
export class GalleryCommandDto { @ApiProperty() @IsInt() @Min(1) expectedVersion!: number }
export class GalleryOfflineDto extends GalleryCommandDto { @ApiProperty() @IsString() @MaxLength(500) reason!: string }

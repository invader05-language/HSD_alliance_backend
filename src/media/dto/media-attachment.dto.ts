import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { IsIn, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min, ValidateIf } from 'class-validator'

export class CreateMediaAttachmentDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() uploadId!: string
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedUploadVersion!: number
  @ApiProperty({ enum: ['content', 'portal_home', 'portal_join', 'project', 'activity', 'gallery', 'resource'] })
  @IsIn(['content', 'portal_home', 'portal_join', 'project', 'activity', 'gallery', 'resource'])
  ownerType!: 'content' | 'portal_home' | 'portal_join' | 'project' | 'activity' | 'gallery' | 'resource'
  @ApiProperty() @IsString() @MaxLength(120) ownerId!: string
  @ApiPropertyOptional({ format: 'uuid', description: 'Ignored for portal_home and portal_join; the server assigns the portal system center' })
  @ValidateIf((input: CreateMediaAttachmentDto) => input.ownerType !== 'portal_home' && input.ownerType !== 'portal_join')
  @IsUUID()
  centerId?: string
  @ApiProperty({ enum: ['cover', 'detail', 'visual'] }) @IsIn(['cover', 'detail', 'visual']) role!: 'cover' | 'detail' | 'visual'
  @ApiProperty({ enum: ['image', 'video'] }) @IsIn(['image', 'video']) kind!: 'image' | 'video'
  @ApiProperty({ maxLength: 200 }) @IsString() @MaxLength(200) title!: string
  @ApiProperty({ maxLength: 500 }) @IsString() @MaxLength(500) caption!: string
  @ApiPropertyOptional({ maxLength: 300 }) @IsOptional() @IsString() @MaxLength(300) alt?: string
  @ApiProperty({ enum: ['landscape', 'portrait', 'wide'] }) @IsIn(['landscape', 'portrait', 'wide']) aspect!: 'landscape' | 'portrait' | 'wide'
  @ApiProperty({ minimum: 0 }) @IsInt() @Min(0) sortOrder!: number
}

export class UpdateMediaAttachmentDto {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedVersion!: number
  @ApiPropertyOptional({ maxLength: 200 }) @IsOptional() @IsString() @MaxLength(200) title?: string
  @ApiPropertyOptional({ maxLength: 500 }) @IsOptional() @IsString() @MaxLength(500) caption?: string
  @ApiPropertyOptional({ maxLength: 300 }) @IsOptional() @IsString() @MaxLength(300) alt?: string
  @ApiPropertyOptional({ enum: ['landscape', 'portrait', 'wide'] }) @IsOptional() @IsIn(['landscape', 'portrait', 'wide']) aspect?: 'landscape' | 'portrait' | 'wide'
  @ApiPropertyOptional({ minimum: 0 }) @IsOptional() @IsInt() @Min(0) sortOrder?: number
}

export class MediaAttachmentResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty({ enum: ['content', 'portal_home', 'portal_join', 'project', 'activity', 'gallery', 'resource'] }) ownerType!: string
  @ApiProperty() ownerId!: string
  @ApiProperty({ format: 'uuid' }) centerId!: string
  @ApiProperty({ enum: ['cover', 'detail', 'visual'] }) role!: string
  @ApiProperty({ enum: ['image', 'video'] }) kind!: string
  @ApiProperty() title!: string
  @ApiProperty() caption!: string
  @ApiPropertyOptional({ type: String, maxLength: 300, nullable: true }) alt?: string | null
  @ApiProperty({ enum: ['landscape', 'portrait', 'wide'] }) aspect!: string
  @ApiProperty({ minimum: 0 }) sortOrder!: number
  @ApiProperty({ enum: ['ready', 'failed'] }) status!: string
  @ApiProperty({ minimum: 1 }) version!: number
  @ApiProperty({ minimum: 1 }) uploadVersion!: number
  @ApiProperty() url!: string
  @ApiProperty({ required: false }) thumbnailUrl?: string
}

export const MEDIA_RESPONSE_MODELS = [MediaAttachmentResponseDto] as const

import { Type } from 'class-transformer'
import { ApiHideProperty, ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { IsArray, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Matches, MaxLength, Min, ValidateNested } from 'class-validator'

export const uploadKinds = ['image', 'video'] as const

export class CreateUploadIntentDto {
  @ApiProperty({ minimum: 0, maximum: 0 }) @IsInt() @Min(0) expectedVersion!: number
  @ApiProperty({ format: 'uuid' }) @IsUUID() centerId!: string
  @ApiProperty({ maxLength: 180 }) @IsString() @MaxLength(180) fileName!: string
  @ApiProperty({ enum: ['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm'] })
  @IsString() mimeType!: string
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) byteSize!: number
  @ApiProperty({ minLength: 64, maxLength: 64 }) @Matches(/^[a-f0-9]{64}$/) checksumSha256!: string
  @ApiProperty({ enum: uploadKinds }) @IsIn(uploadKinds) kind!: typeof uploadKinds[number]
}

export class UploadPartDto {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) partNumber!: number
  @ApiProperty() @IsString() @Length(1, 300) etag!: string
}

export class CompleteUploadDto {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedVersion!: number
  @ApiProperty({ type: () => [UploadPartDto] }) @IsArray() @ValidateNested({ each: true }) @Type(() => UploadPartDto)
  parts!: UploadPartDto[]
  @ApiHideProperty() @IsOptional() @IsString() testContentBase64?: string
}

export class UploadDestinationDto {
  @ApiProperty() url!: string
  @ApiProperty({ type: 'object', additionalProperties: { type: 'string' } }) headers!: Record<string, string>
}

export class UploadResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty({ format: 'uuid' }) centerId!: string
  @ApiProperty({ enum: uploadKinds }) kind!: typeof uploadKinds[number]
  @ApiProperty({ enum: ['uploading', 'processing', 'ready', 'failed', 'expired'] }) status!: string
  @ApiProperty({ minimum: 1 }) version!: number
  @ApiProperty({ format: 'date-time' }) expiresAt!: string
  @ApiProperty({ type: () => UploadDestinationDto, required: false }) upload?: UploadDestinationDto
  @ApiPropertyOptional({ type: String, nullable: true }) failureCode?: string | null
}

export const UPLOAD_RESPONSE_MODELS = [UploadDestinationDto, UploadResponseDto] as const

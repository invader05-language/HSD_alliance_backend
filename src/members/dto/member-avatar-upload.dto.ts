import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, Min } from 'class-validator'

export class CreateMemberAvatarUploadIntentDto {
  @ApiProperty({ minimum: 0, maximum: 0 }) @IsInt() @Min(0) expectedVersion!: number
  @ApiPropertyOptional({ format: 'uuid', description: 'Optional for members; formal members must match their current center. Preparatory members use a server-selected active center.' })
  @IsOptional() @IsUUID() centerId?: string
  @ApiProperty({ maxLength: 180 }) @IsString() @MaxLength(180) fileName!: string
  @ApiProperty({ enum: ['image/jpeg', 'image/png', 'image/webp'] })
  @IsString() @IsIn(['image/jpeg', 'image/png', 'image/webp']) mimeType!: string
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) byteSize!: number
  @ApiProperty({ minLength: 64, maxLength: 64 }) @Matches(/^[a-f0-9]{64}$/) checksumSha256!: string
  @ApiProperty({ enum: ['image'] }) @IsIn(['image']) kind!: 'image'
}

import { BaizeDirection } from '@prisma/client'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { Transform, Type } from 'class-transformer'
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Max,
  Min,
  ValidateNested,
} from 'class-validator'

export class RecruitmentPreferenceInputDto {
  @ApiProperty({ description: 'Public center slug from recruitment discovery; legacy authenticated clients may send a center UUID' })
  @IsString()
  @Length(1, 120)
  centerId!: string

  @ApiProperty({ minimum: 1, maximum: 3 })
  @IsInt()
  @Min(1)
  @Max(3)
  rank!: number
}

export class SubmitApplicationDto {
  @ApiPropertyOptional({ description: 'Opaque public interview slot token; required when the batch has interview slots' })
  @IsOptional()
  @IsString()
  @Length(16, 128)
  interviewSlotId?: string

  @ApiProperty({ minLength: 4, maxLength: 50 })
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @Length(4, 50)
  contact!: string

  @ApiProperty({ type: () => [RecruitmentPreferenceInputDto], minItems: 1, maxItems: 3 })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RecruitmentPreferenceInputDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(3)
  preferences!: RecruitmentPreferenceInputDto[]

  @ApiPropertyOptional({ enum: BaizeDirection })
  @IsOptional()
  @IsEnum(BaizeDirection)
  baizeDirection?: BaizeDirection

  @ApiProperty()
  @IsBoolean()
  acceptsAdjustment!: boolean
}

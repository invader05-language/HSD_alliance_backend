import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsISO8601, IsIn, IsInt, IsOptional, IsString, Length, Min, ValidateNested } from 'class-validator'
import { Type } from 'class-transformer'

export class InterviewSlotInputDto {
  @ApiPropertyOptional({ description: 'Existing opaque public token; omit to create a slot' })
  @IsOptional()
  @IsString()
  @Length(16, 128)
  publicToken?: string

  @ApiProperty({ format: 'date-time' })
  @IsISO8601()
  startAt!: string

  @ApiProperty({ format: 'date-time' })
  @IsISO8601()
  endAt!: string

  @ApiPropertyOptional({ minimum: 1, nullable: true, description: 'Null means unlimited capacity' })
  @IsOptional()
  @IsInt()
  @Min(1)
  capacity?: number | null

  @ApiPropertyOptional({ enum: ['ACTIVE', 'RETIRED'] })
  @IsOptional()
  @IsString()
  @IsIn(['ACTIVE', 'RETIRED'])
  status?: 'ACTIVE' | 'RETIRED'
}

export class ReconcileInterviewSlotsDto {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  expectedBatchVersion!: number

  @ApiProperty({ type: () => [InterviewSlotInputDto], minItems: 1, maxItems: 100 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => InterviewSlotInputDto)
  slots!: InterviewSlotInputDto[]

  @ApiPropertyOptional({ description: 'Required for disruptive changes affecting confirmed applicants' })
  @IsOptional()
  @IsBoolean()
  confirmed?: boolean
}

export class ChangeInterviewSlotDto {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  expectedApplicationVersion!: number

  @ApiProperty({ description: 'Opaque public interview slot token' })
  @IsString()
  @Length(16, 128)
  interviewSlotId!: string
}

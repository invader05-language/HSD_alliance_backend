import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger'
import { IsInt, IsOptional, IsString, Length, Min } from 'class-validator'
import { CreateRecruitmentBatchDto } from './create-recruitment-batch.dto'

export class UpdateRecruitmentBatchDto extends PartialType(CreateRecruitmentBatchDto) {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  expectedVersion!: number

  @ApiPropertyOptional({ minLength: 1, maxLength: 500 })
  @IsOptional()
  @IsString()
  @Length(1, 500)
  reason?: string
}

import { RecruitmentApplicationStatus } from '@prisma/client'
import { Transform, Type } from 'class-transformer'
import { IsEnum, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, Min } from 'class-validator'
import { ApiPropertyOptional } from '@nestjs/swagger'

export class ListRecruitmentApplicationsDto {
  @ApiPropertyOptional({ default: 1, minimum: 1, maximum: 100000 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100_000)
  page: number = 1

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize: number = 20

  @ApiPropertyOptional({ enum: RecruitmentApplicationStatus })
  @IsOptional()
  @IsEnum(RecruitmentApplicationStatus)
  status?: RecruitmentApplicationStatus

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  firstChoiceCenterId?: string

  @ApiPropertyOptional({ minLength: 1, maxLength: 50 })
  @IsOptional()
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @Length(1, 50)
  keyword?: string

  @ApiPropertyOptional({ enum: ['submittedAt.asc', 'submittedAt.desc'], default: 'submittedAt.desc' })
  @IsOptional()
  @IsIn(['submittedAt.asc', 'submittedAt.desc'])
  sort: 'submittedAt.asc' | 'submittedAt.desc' = 'submittedAt.desc'
}

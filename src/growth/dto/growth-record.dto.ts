import { ApiProperty } from '@nestjs/swagger'
import { IsDateString, IsInt, IsString, Matches, MaxLength, Min } from 'class-validator'

export class CreateGrowthRecordDto {
  @ApiProperty({ minimum: 0, maximum: 0 })
  @IsInt()
  @Min(0)
  expectedVersion!: number

  @ApiProperty({ maxLength: 60 })
  @IsString()
  @Matches(/\S/, { message: 'title must contain non-whitespace characters' })
  @MaxLength(60)
  title!: string

  @ApiProperty({ maxLength: 30 })
  @IsString()
  @Matches(/\S/, { message: 'category must contain non-whitespace characters' })
  @MaxLength(30)
  category!: string

  @ApiProperty({ description: 'Private member reflection; never publicly projected.', maxLength: 1000 })
  @IsString()
  @MaxLength(1000)
  reflection!: string

  @ApiProperty({ format: 'date', pattern: '^\\d{4}-\\d{2}-\\d{2}$' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'occurredOn must use YYYY-MM-DD' })
  @IsDateString({ strict: true })
  occurredOn!: string
}

export class UpdateGrowthRecordDto {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  expectedVersion!: number

  @ApiProperty({ maxLength: 60 })
  @IsString()
  @Matches(/\S/, { message: 'title must contain non-whitespace characters' })
  @MaxLength(60)
  title!: string

  @ApiProperty({ maxLength: 30 })
  @IsString()
  @Matches(/\S/, { message: 'category must contain non-whitespace characters' })
  @MaxLength(30)
  category!: string

  @ApiProperty({ description: 'Private member reflection; never publicly projected.', maxLength: 1000 })
  @IsString()
  @MaxLength(1000)
  reflection!: string

  @ApiProperty({ format: 'date', pattern: '^\\d{4}-\\d{2}-\\d{2}$' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'occurredOn must use YYYY-MM-DD' })
  @IsDateString({ strict: true })
  occurredOn!: string
}

export class DeleteGrowthRecordDto {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  expectedVersion!: number
}

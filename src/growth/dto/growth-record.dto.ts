import { ApiProperty } from '@nestjs/swagger'
import { IsDateString, IsInt, IsString, Matches, MaxLength, Min } from 'class-validator'

export class CreateGrowthRecordDto {
  @ApiProperty({ minimum: 0, maximum: 0 })
  @IsInt()
  @Min(0)
  expectedVersion!: number

  @ApiProperty({ maxLength: 200 })
  @IsString()
  @Matches(/\S/, { message: 'title must contain non-whitespace characters' })
  @MaxLength(200)
  title!: string

  @ApiProperty({ maxLength: 80 })
  @IsString()
  @Matches(/\S/, { message: 'category must contain non-whitespace characters' })
  @MaxLength(80)
  category!: string

  @ApiProperty({ description: 'Private member reflection; never publicly projected.', maxLength: 5000 })
  @IsString()
  @MaxLength(5000)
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

  @ApiProperty({ maxLength: 200 })
  @IsString()
  @Matches(/\S/, { message: 'title must contain non-whitespace characters' })
  @MaxLength(200)
  title!: string

  @ApiProperty({ maxLength: 80 })
  @IsString()
  @Matches(/\S/, { message: 'category must contain non-whitespace characters' })
  @MaxLength(80)
  category!: string

  @ApiProperty({ description: 'Private member reflection; never publicly projected.', maxLength: 5000 })
  @IsString()
  @MaxLength(5000)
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

import { ApiProperty } from '@nestjs/swagger'
import { Transform } from 'class-transformer'
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  Equals,
  IsArray,
  IsISO8601,
  IsString,
  IsUUID,
  Length,
} from 'class-validator'

export class CreateRecruitmentBatchDto {
  @ApiProperty({ minLength: 2, maxLength: 80 })
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @Length(2, 80)
  name!: string

  @ApiProperty({ format: 'date-time' })
  @IsISO8601()
  startAt!: string

  @ApiProperty({ format: 'date-time' })
  @IsISO8601()
  endAt!: string

  @ApiProperty({ enum: ['Asia/Shanghai'] })
  @Equals('Asia/Shanghai')
  timezone!: 'Asia/Shanghai'

  @ApiProperty({ type: [String], format: 'uuid', minItems: 1, maxItems: 4, uniqueItems: true })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(4)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  openCenterIds!: string[]

  @ApiProperty({ type: [String], format: 'uuid', maxItems: 20, uniqueItems: true })
  @IsArray()
  @ArrayMaxSize(20)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  responsibleAccountIds!: string[]
}

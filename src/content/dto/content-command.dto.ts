import { ApiProperty } from '@nestjs/swagger'
import { IsBoolean, IsInt, IsOptional, IsString, MaxLength, Min, MinLength } from 'class-validator'

export class ContentCommandDto {
  @ApiProperty({ minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number
}

export class PublishContentDto extends ContentCommandDto {
  @ApiProperty({ description: 'Must be true to publish the selected working revision' })
  @IsBoolean()
  confirmed!: boolean
}

export class ReasonedContentCommandDto extends ContentCommandDto {
  @ApiProperty({ minLength: 1, maxLength: 500 })
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason!: string
}

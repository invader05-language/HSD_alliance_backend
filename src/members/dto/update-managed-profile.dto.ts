import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { IsInt, IsString, Length, MaxLength, Min, ValidateIf } from 'class-validator'

export class UpdateManagedProfileDto {
  @ApiProperty({ minimum: 1, description: 'Required optimistic-lock person version' })
  @IsInt()
  @Min(1)
  expectedVersion!: number

  @ApiPropertyOptional({ example: '陈同学' })
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @Length(2, 50)
  name?: string

  @ApiPropertyOptional({ example: '2027' })
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @Length(1, 20)
  grade?: string

  @ApiPropertyOptional({ example: '软件工程 2 班' })
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @Length(1, 100)
  className?: string

  @ApiPropertyOptional({ example: 'example@school.edu.cn' })
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @Length(1, 100)
  contact?: string

  @ApiPropertyOptional({ example: 'HSD member profile' })
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @MaxLength(1000)
  bio?: string

  @ApiPropertyOptional({ example: 'HSD member biography' })
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @MaxLength(1000)
  biography?: string
}

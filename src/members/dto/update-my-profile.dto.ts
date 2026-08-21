import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { IsBoolean, IsInt, IsString, IsUUID, Length, MaxLength, Min, ValidateIf } from 'class-validator'

export class UpdateMyProfileDto {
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

  @ApiPropertyOptional({ description: 'Opt this safe profile into the public member projection' })
  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  publicProfileEnabled?: boolean

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true, description: 'Internal uploaded media asset identifier. Public responses expose only its public token.' })
  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsUUID()
  avatarAssetId?: string | null
}

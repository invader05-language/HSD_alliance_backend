import { BaizeDirection } from '@prisma/client'
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { IsEnum, IsIn, IsOptional, IsString, IsUUID, Length, Matches } from 'class-validator'

export class CreateManagedMemberDto {
  @ApiProperty({ example: '陈同学' })
  @IsString()
  @Length(2, 50)
  name!: string

  @ApiProperty({ example: '2026001001' })
  @Matches(/^\d{6,20}$/)
  studentId!: string

  @ApiProperty({ example: '2026' })
  @IsString()
  @Length(2, 20)
  grade!: string

  @ApiProperty({ example: '软件工程 1 班' })
  @IsString()
  @Length(2, 100)
  className!: string

  @ApiProperty({ enum: ['preparatory', 'formal-member'] })
  @IsIn(['preparatory', 'formal-member'])
  identity!: 'preparatory' | 'formal-member'

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  centerId?: string

  @ApiPropertyOptional({ enum: ['REGULAR', 'CORE'] })
  @IsOptional()
  @IsIn(['REGULAR', 'CORE'])
  duty?: 'REGULAR' | 'CORE'

  @ApiPropertyOptional({ enum: BaizeDirection, description: 'Required only for a formal Baize member' })
  @IsOptional()
  @IsEnum(BaizeDirection)
  baizeDirection?: BaizeDirection
}

import { ApiProperty } from '@nestjs/swagger'
import { IsString, MaxLength, MinLength } from 'class-validator'

export class PreparatoryMemberImportDto {
  @ApiProperty({
    description: 'UTF-8 CSV with headers: studentId,name,grade,className',
    example: 'studentId,name,grade,className\\n2026000001,张同学,2026,软件工程 1 班',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(1_000_000)
  csv!: string
}

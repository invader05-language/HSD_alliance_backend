import { ApiProperty } from '@nestjs/swagger'
import { IsInt, IsUUID, Min, ValidateIf } from 'class-validator'

export class BindRoundGroupCodeDto {
  @ApiProperty({ minimum: 0 }) @IsInt() @Min(0)
  expectedVersion!: number

  @ApiProperty({ type: String, nullable: true }) @ValidateIf((_, value) => value !== null) @IsUUID()
  uploadId!: string | null
}

import { ApiProperty } from '@nestjs/swagger'
import { IsBoolean, IsInt, Min } from 'class-validator'

export class RecycleCommandDto {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedVersion!: number
}

export class HardDeleteRecycleDto extends RecycleCommandDto {
  @ApiProperty({ description: 'Explicit acknowledgement required for irreversible deletion.' }) @IsBoolean() confirmed!: boolean
}

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { IsBoolean, IsInt, IsOptional, IsString, Length, Min } from 'class-validator'

export type BatchLifecycleCommand =
  | 'publish'
  | 'open-now'
  | 'pause'
  | 'resume'
  | 'close'
  | 'reopen'

export class RecruitmentBatchCommandDto {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  expectedVersion!: number

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  confirmed?: boolean

  @ApiPropertyOptional({ minLength: 1, maxLength: 500 })
  @IsOptional()
  @IsString()
  @Length(1, 500)
  reason?: string
}

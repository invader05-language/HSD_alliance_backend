import { ApiProperty } from '@nestjs/swagger'
import { IsInt, Min } from 'class-validator'
import { SubmitApplicationDto } from './submit-application.dto'

export class UpdateApplicationDto extends SubmitApplicationDto {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  expectedVersion!: number
}

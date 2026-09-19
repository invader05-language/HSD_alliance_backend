import { ApiProperty } from '@nestjs/swagger'
import { Transform } from 'class-transformer'
import { IsString, Length } from 'class-validator'

export class CreatePasswordRecoveryRequestDto {
  @ApiProperty({ minLength: 4, maxLength: 64, description: '学号或成员账号' })
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @Length(4, 64)
  account!: string
}

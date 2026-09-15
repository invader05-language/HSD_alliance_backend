import { ApiProperty } from '@nestjs/swagger'
import { IsNotEmpty, IsString, Length } from 'class-validator'

export class ChangePasswordDto {
  @ApiProperty({ example: 'a-new-password-that-is-long-enough', minLength: 15, maxLength: 128 })
  @IsString()
  @IsNotEmpty()
  @Length(15, 128)
  newPassword!: string
}

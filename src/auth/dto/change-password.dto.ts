import { ApiProperty } from '@nestjs/swagger'
import { IsNotEmpty, IsString, Length } from 'class-validator'
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '../password-policy'

export class ChangePasswordDto {
  @ApiProperty({ example: 'safe-6', minLength: MIN_PASSWORD_LENGTH, maxLength: MAX_PASSWORD_LENGTH })
  @IsString()
  @IsNotEmpty()
  @Length(MIN_PASSWORD_LENGTH, MAX_PASSWORD_LENGTH)
  newPassword!: string
}

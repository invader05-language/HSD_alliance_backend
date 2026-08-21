import { ApiProperty } from '@nestjs/swagger'
import { IsNotEmpty, IsString } from 'class-validator'

export class ChangePasswordDto {
  @ApiProperty({ example: 'a-new-password' })
  @IsString()
  @IsNotEmpty()
  newPassword!: string
}

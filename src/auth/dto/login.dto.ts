import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { IsBoolean, IsNotEmpty, IsOptional, IsString } from 'class-validator'

export class LoginDto {
  @ApiProperty({ example: '2026001001' })
  @IsString()
  @IsNotEmpty()
  account!: string

  @ApiProperty({ example: 'your-password' })
  @IsString()
  @IsNotEmpty()
  password!: string

  @ApiPropertyOptional({ default: false, type: Boolean })
  @IsOptional()
  @IsBoolean()
  rememberMe = false
}

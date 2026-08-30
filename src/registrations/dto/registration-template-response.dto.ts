import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'
import { REGISTRATION_FIELD_TYPES } from '../registration-template'

export class RegistrationTemplateFieldResponseDto {
  @ApiProperty() id!: string
  @ApiProperty({ enum: REGISTRATION_FIELD_TYPES }) type!: string
  @ApiProperty() label!: string
  @ApiPropertyOptional() helpText?: string
  @ApiProperty() required!: boolean
  @ApiProperty() order!: number
  @ApiPropertyOptional({ type: [String] }) options?: string[]
  @ApiPropertyOptional() minLength?: number
  @ApiPropertyOptional() maxLength?: number
  @ApiPropertyOptional() min?: number
  @ApiPropertyOptional() max?: number
  @ApiPropertyOptional() maxItems?: number
}

export class RegistrationTemplateRevisionResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty() revisionNumber!: number
  @ApiProperty({ type: () => [RegistrationTemplateFieldResponseDto] }) fields!: RegistrationTemplateFieldResponseDto[]
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) publishedAt!: string | null
  @ApiProperty({ format: 'date-time' }) createdAt!: string
}

export class RegistrationTemplateResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty() key!: string
  @ApiProperty() version!: number
  @ApiProperty({ type: () => RegistrationTemplateRevisionResponseDto }) workingRevision!: RegistrationTemplateRevisionResponseDto
  @ApiProperty({ type: () => RegistrationTemplateRevisionResponseDto, nullable: true }) publishedRevision!: RegistrationTemplateRevisionResponseDto | null
}

export class ActivityRegistrationFormResponseDto {
  @ApiProperty({ format: 'uuid' }) revisionId!: string
  @ApiProperty() version!: number
  @ApiProperty({ type: () => [RegistrationTemplateFieldResponseDto] }) fields!: RegistrationTemplateFieldResponseDto[]
}

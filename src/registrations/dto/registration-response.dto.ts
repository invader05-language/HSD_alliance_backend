import { ApiProperty } from '@nestjs/swagger'

export class RegistrationResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty({ format: 'uuid' }) activityId!: string
  @ApiProperty({ enum: ['registered', 'accepted', 'rejected', 'cancelled'] }) status!: string
  @ApiProperty() version!: number
  @ApiProperty({ format: 'date-time' }) createdAt!: string
  @ApiProperty({ format: 'date-time' }) updatedAt!: string
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) decidedAt!: string | null
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) cancelledAt!: string | null
  @ApiProperty({ type: String, nullable: true }) decisionReason!: string | null
  @ApiProperty({ required: false }) memberName?: string
}
export class RegistrationListResponseDto { @ApiProperty({ type: () => [RegistrationResponseDto] }) items!: RegistrationResponseDto[] }
export const REGISTRATION_RESPONSE_MODELS = [RegistrationResponseDto, RegistrationListResponseDto] as const

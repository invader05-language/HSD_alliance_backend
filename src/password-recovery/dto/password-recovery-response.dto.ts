import { ApiProperty } from '@nestjs/swagger'

export class PasswordRecoveryAcceptedResponseDto {
  @ApiProperty({ type: Boolean, default: true }) accepted!: true
  @ApiProperty() message!: string
}

export class PasswordRecoveryPendingCountResponseDto {
  @ApiProperty({ minimum: 0 }) count!: number
}

export class PasswordRecoveryTargetSummaryDto {
  @ApiProperty() maskedAccount!: string
  @ApiProperty() name!: string
  @ApiProperty({ type: String, nullable: true }) centerName!: string | null
  @ApiProperty({ enum: ['ENABLED', 'DISABLED'] }) status!: string
  @ApiProperty({ minimum: 1 }) accountVersion!: number
}

export class PasswordRecoveryRequestResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty({ enum: ['PENDING', 'COMPLETED', 'REJECTED'] }) status!: string
  @ApiProperty({ minimum: 1 }) version!: number
  @ApiProperty() requestedAt!: string
  @ApiProperty() lastRequestedAt!: string
  @ApiProperty({ type: () => PasswordRecoveryTargetSummaryDto }) target!: PasswordRecoveryTargetSummaryDto
  @ApiProperty({ type: String, nullable: true }) resolvedAt!: string | null
  @ApiProperty({ type: String, nullable: true }) resolutionReason!: string | null
}

export class PasswordRecoveryRequestListResponseDto {
  @ApiProperty({ minimum: 1 }) page!: number
  @ApiProperty({ minimum: 1 }) pageSize!: number
  @ApiProperty({ minimum: 0 }) total!: number
  @ApiProperty({ type: [PasswordRecoveryRequestResponseDto] }) items!: PasswordRecoveryRequestResponseDto[]
}

export class PasswordRecoveryResetResponseDto {
  @ApiProperty({ enum: ['COMPLETED'] }) status!: 'COMPLETED'
  @ApiProperty() resolvedAt!: string
  @ApiProperty() targetName!: string
  @ApiProperty({ minimum: 0 }) revokedSessionCount!: number
}

export class PasswordRecoveryRejectResponseDto {
  @ApiProperty({ enum: ['REJECTED'] }) status!: 'REJECTED'
  @ApiProperty() resolvedAt!: string
}

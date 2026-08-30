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
  @ApiProperty({ format: 'uuid' }) templateRevisionId!: string
  @ApiProperty({ type: Object }) answers!: Record<string, unknown>
  @ApiProperty({ required: false }) studentId?: string
}
export class RegistrationListResponseDto {
  @ApiProperty({ type: 'integer', minimum: 1 }) page!: number
  @ApiProperty({ type: 'integer', minimum: 1, maximum: 500 }) pageSize!: number
  @ApiProperty({ type: 'integer', minimum: 0 }) total!: number
  @ApiProperty({ type: 'integer', minimum: 0 }) totalPages!: number
  @ApiProperty({ type: () => [RegistrationResponseDto] }) items!: RegistrationResponseDto[]
}

export class MemberActivitySummaryResponseDto {
  @ApiProperty() slug!: string
  @ApiProperty() title!: string
  @ApiProperty() type!: string
  @ApiProperty() date!: string
  @ApiProperty() time!: string
  @ApiProperty() location!: string
  @ApiProperty() summary!: string
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) registrationEndAt!: string | null
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) publishedAt!: string | null
  @ApiProperty({ type: Object, nullable: true }) cover!: Record<string, unknown> | null
  @ApiProperty() available!: boolean
}

export class MemberActivityRegistrationResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty({ format: 'uuid' }) activityId!: string
  @ApiProperty({ enum: ['registered', 'accepted', 'rejected', 'cancelled'] }) status!: string
  @ApiProperty() version!: number
  @ApiProperty({ format: 'date-time' }) createdAt!: string
  @ApiProperty({ format: 'date-time' }) updatedAt!: string
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) decidedAt!: string | null
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) cancelledAt!: string | null
  @ApiProperty({ type: () => MemberActivitySummaryResponseDto }) activity!: MemberActivitySummaryResponseDto
  @ApiProperty({ format: 'uuid' }) templateRevisionId!: string
  @ApiProperty({ type: Object }) answers!: Record<string, unknown>
}

export class MemberActivityRegistrationListResponseDto {
  @ApiProperty({ type: 'integer', minimum: 1 }) page!: number
  @ApiProperty({ type: 'integer', minimum: 1, maximum: 100 }) pageSize!: number
  @ApiProperty({ type: 'integer', minimum: 0 }) total!: number
  @ApiProperty({ type: 'integer', minimum: 0 }) totalPages!: number
  @ApiProperty({ type: () => [MemberActivityRegistrationResponseDto] }) items!: MemberActivityRegistrationResponseDto[]
}

export const REGISTRATION_RESPONSE_MODELS = [RegistrationResponseDto, RegistrationListResponseDto, MemberActivitySummaryResponseDto, MemberActivityRegistrationResponseDto, MemberActivityRegistrationListResponseDto] as const

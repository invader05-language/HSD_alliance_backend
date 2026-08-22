import { ApiProperty } from '@nestjs/swagger'

export class AdminHonorResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty({ description: 'Stable external honor identifier used by recycle routes.' }) publicId!: string
  @ApiProperty({ format: 'uuid' }) personId!: string
  @ApiProperty({ format: 'uuid' }) centerId!: string
  @ApiProperty() memberName!: string
  @ApiProperty() title!: string
  @ApiProperty() type!: string
  @ApiProperty() description!: string
  @ApiProperty({ format: 'date' }) awardedAt!: string
  @ApiProperty({ enum: ['day', 'month', 'year', 'unknown'] }) awardedDatePrecision!: string
  @ApiProperty({ description: 'Human-readable date label that respects source precision.' }) awardedDateLabel!: string
  @ApiProperty() proofReference!: string
  @ApiProperty() publicConsent!: boolean
  @ApiProperty({ enum: ['pending', 'approved', 'rejected'] }) status!: string
  @ApiProperty({ minimum: 1 }) version!: number
  @ApiProperty({ format: 'date-time' }) submittedAt!: string
}
export class AdminHonorListResponseDto { @ApiProperty({ type: () => [AdminHonorResponseDto] }) items!: AdminHonorResponseDto[] }
export const HONOR_RESPONSE_MODELS = [AdminHonorResponseDto, AdminHonorListResponseDto] as const

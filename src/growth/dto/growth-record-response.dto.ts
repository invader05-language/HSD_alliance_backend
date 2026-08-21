import { ApiProperty } from '@nestjs/swagger'

export class GrowthRecordResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty() title!: string
  @ApiProperty() category!: string
  @ApiProperty() reflection!: string
  @ApiProperty({ format: 'date' }) occurredOn!: string
  @ApiProperty({ minimum: 1 }) version!: number
  @ApiProperty({ format: 'date-time' }) createdAt!: string
  @ApiProperty({ format: 'date-time' }) updatedAt!: string
}

export class GrowthRecordListResponseDto {
  @ApiProperty({ type: () => [GrowthRecordResponseDto] }) items!: GrowthRecordResponseDto[]
}

export class DeletedGrowthRecordResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty() deleted!: boolean
  @ApiProperty({ minimum: 2 }) version!: number
}

export const GROWTH_RECORD_RESPONSE_MODELS = [GrowthRecordResponseDto, GrowthRecordListResponseDto, DeletedGrowthRecordResponseDto] as const

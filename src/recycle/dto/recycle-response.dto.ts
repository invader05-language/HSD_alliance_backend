import { ApiProperty } from '@nestjs/swagger'

export class RecycleItemResponseDto {
  @ApiProperty({ description: 'Stable external honor identifier; never an internal UUID.' }) id!: string
  @ApiProperty({ enum: ['honor'] }) type!: 'honor'
  @ApiProperty() title!: string
  @ApiProperty() centerName!: string
  @ApiProperty() deletedAt!: string
  @ApiProperty() retentionEndsAt!: string
  @ApiProperty() version!: number
  @ApiProperty() restoreEligible!: boolean
}
export class RecycleListResponseDto { @ApiProperty({ type: [RecycleItemResponseDto] }) items!: RecycleItemResponseDto[] }
export class RestoredRecycleItemResponseDto {
  @ApiProperty({ description: 'Stable external honor identifier; never an internal UUID.' }) id!: string
  @ApiProperty({ enum: ['honor'] }) type!: 'honor'
  @ApiProperty() title!: string
  @ApiProperty() centerName!: string
  @ApiProperty({ nullable: true, type: String }) deletedAt!: null
  @ApiProperty({ nullable: true, type: String }) retentionEndsAt!: null
  @ApiProperty() version!: number
  @ApiProperty({ oneOf: [{ type: 'boolean', enum: [false] }] }) restoreEligible!: false
}
export class HardDeleteResponseDto { @ApiProperty() deleted!: boolean; @ApiProperty() id!: string }

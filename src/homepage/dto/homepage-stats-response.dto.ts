import { ApiProperty } from '@nestjs/swagger'

export class PublicHomepageStatsResponseDto {
  @ApiProperty({ minimum: 0 }) formalMembers!: number
  @ApiProperty({ minimum: 0 }) coreMembers!: number
  @ApiProperty({ minimum: 0 }) activeCenters!: number
  @ApiProperty({ minimum: 0 }) publishedProjects!: number
}

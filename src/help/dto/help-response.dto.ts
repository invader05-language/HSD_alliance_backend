import { ApiProperty } from '@nestjs/swagger'

export class HelpRevisionResponseDto {
  @ApiProperty() revisionNumber!: number
  @ApiProperty() title!: string
  @ApiProperty() summary!: string
  @ApiProperty() body!: string
}

export class AdminHelpResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string
  @ApiProperty() slug!: string
  @ApiProperty({ enum: ['draft', 'published'] }) status!: string
  @ApiProperty() version!: number
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) publishedAt!: string | null
  @ApiProperty({ type: HelpRevisionResponseDto }) workingRevision!: HelpRevisionResponseDto
}

export class AdminHelpListResponseDto { @ApiProperty({ type: () => [AdminHelpResponseDto] }) items!: AdminHelpResponseDto[] }

export class PublicHelpResponseDto {
  @ApiProperty() slug!: string
  @ApiProperty() title!: string
  @ApiProperty() summary!: string
  @ApiProperty() body!: string
  @ApiProperty({ format: 'date-time' }) publishedAt!: string
}

export class PublicHelpListResponseDto { @ApiProperty({ type: () => [PublicHelpResponseDto] }) items!: PublicHelpResponseDto[] }
export const HELP_RESPONSE_MODELS = [HelpRevisionResponseDto, AdminHelpResponseDto, AdminHelpListResponseDto, PublicHelpResponseDto, PublicHelpListResponseDto] as const

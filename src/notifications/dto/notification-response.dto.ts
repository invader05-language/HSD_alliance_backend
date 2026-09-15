import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger'

export class MemberNotificationDto {
  @ApiProperty() id!: string
  @ApiProperty() type!: string
  @ApiProperty() title!: string
  @ApiProperty() body!: string
  @ApiPropertyOptional({ type: String, nullable: true }) actionPath?: string | null
  @ApiPropertyOptional() metadata?: Record<string, unknown> | null
  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true }) readAt?: string | null
  @ApiProperty() createdAt!: string
}

export class MemberNotificationListDto {
  @ApiProperty() page!: number
  @ApiProperty() pageSize!: number
  @ApiProperty() total!: number
  @ApiProperty({ type: () => [MemberNotificationDto] }) items!: MemberNotificationDto[]
}

export class NotificationUnreadCountDto {
  @ApiProperty() unreadCount!: number
}

export class NotificationActionResponseDto {
  @ApiProperty() ok!: boolean
}

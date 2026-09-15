import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common'
import { ApiCookieAuth, ApiHeader, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger'
import { CurrentAccount } from '../auth/decorators/current-account'
import { SessionGuard, type AuthenticatedAccount } from '../auth/guards/session.guard'
import { ListNotificationsDto } from './dto/list-notifications.dto'
import { MemberNotificationListDto, NotificationActionResponseDto, NotificationUnreadCountDto } from './dto/notification-response.dto'
import { NotificationsService } from './notifications.service'

@ApiTags('Notifications')
@ApiCookieAuth('sessionCookie')
@UseGuards(SessionGuard)
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @ApiOperation({ summary: 'List the authenticated account in-site notifications' })
  @ApiOkResponse({ type: MemberNotificationListDto })
  list(@CurrentAccount() account: AuthenticatedAccount, @Query() query: ListNotificationsDto) {
    return this.notifications.list(account.id, query)
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'Read the authenticated account unread notification count' })
  @ApiOkResponse({ type: NotificationUnreadCountDto })
  unreadCount(@CurrentAccount() account: AuthenticatedAccount) {
    return this.notifications.unreadCount(account.id)
  }

  @Post('read-all')
  @HttpCode(200)
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOperation({ summary: 'Mark all own notifications as read' })
  @ApiOkResponse({ type: NotificationActionResponseDto })
  markAllRead(@CurrentAccount() account: AuthenticatedAccount) {
    return this.notifications.markAllRead(account.id)
  }

  @Post(':notificationId/read')
  @HttpCode(200)
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOperation({ summary: 'Mark one own notification as read' })
  @ApiOkResponse({ type: NotificationActionResponseDto })
  markRead(@CurrentAccount() account: AuthenticatedAccount, @Param('notificationId', ParseUUIDPipe) notificationId: string) {
    return this.notifications.markRead(account.id, notificationId)
  }
}

import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { PrismaService } from '../prisma/prisma.service'
import { ListNotificationsDto } from './dto/list-notifications.dto'

@Injectable()
export class NotificationsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(accountId: string, query: ListNotificationsDto) {
    const where = { recipientAccountId: accountId }
    const [total, rows] = await Promise.all([
      this.prisma.memberNotification.count({ where }),
      this.prisma.memberNotification.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
    ])
    return { page: query.page, pageSize: query.pageSize, total, items: rows.map(notificationResponse) }
  }

  async unreadCount(accountId: string) {
    return { unreadCount: await this.prisma.memberNotification.count({ where: { recipientAccountId: accountId, readAt: null } }) }
  }

  async markRead(accountId: string, notificationId: string) {
    await this.prisma.memberNotification.updateMany({
      where: { id: notificationId, recipientAccountId: accountId, readAt: null },
      data: { readAt: new Date() },
    })
    return { ok: true }
  }

  async markAllRead(accountId: string) {
    await this.prisma.memberNotification.updateMany({
      where: { recipientAccountId: accountId, readAt: null },
      data: { readAt: new Date() },
    })
    return { ok: true }
  }
}

export function notificationResponse(row: {
  id: string
  type: string
  title: string
  body: string
  actionPath: string | null
  metadata: Prisma.JsonValue | null
  readAt: Date | null
  createdAt: Date
}) {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    body: row.body,
    actionPath: row.actionPath,
    metadata: row.metadata,
    readAt: row.readAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  }
}

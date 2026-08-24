import { Injectable } from '@nestjs/common'
import { AccountStatus, AdminLevel, AuditActorType, Prisma } from '@prisma/client'
import { DomainError } from '../common/errors/domain-error'
import { PrismaService } from '../prisma/prisma.service'
import { batchLifecycleActions, mapSafeAuditEvent } from './audit.mapper'
import type { SafeAuditEventListDto } from './dto/audit-response.dto'
import type { ListAuditEventsDto } from './dto/list-audit-events.dto'
import type { ListRecruitmentLifecycleEventsDto } from '../recruitment/dto/list-recruitment-lifecycle-events.dto'

export interface AuditEventInput {
  actorAccountId?: string
  actorType: AuditActorType
  action: string
  targetType: string
  targetId: string
  before?: Prisma.InputJsonValue
  after?: Prisma.InputJsonValue
  reason?: string
  requestId: string
}

@Injectable()
export class AuditService {
  constructor(private readonly prisma?: PrismaService) {}

  async record(tx: Prisma.TransactionClient, event: AuditEventInput): Promise<void> {
    await tx.auditEvent.create({ data: event })
  }

  async listSafeEvents(accountId: string, query: ListAuditEventsDto): Promise<SafeAuditEventListDto> {
    const prisma = this.database()
    const account = await prisma.account.findUnique({
      where: { id: accountId },
      select: { status: true, adminLevel: true, mustChangePassword: true },
    })
    if (!account || account.status !== AccountStatus.ENABLED || account.adminLevel !== AdminLevel.OWNER || account.mustChangePassword) {
      throw new DomainError('OWNER_PERMISSION_REQUIRED', 'Owner permission is required', 403)
    }
    if (query.action && query.actionPrefix) {
      throw new DomainError('AUDIT_FILTER_CONFLICT', 'Exact action and action prefix cannot be combined', 422)
    }

    const effectiveTo = query.to ? new Date(query.to) : new Date()
    const effectiveFrom = query.from ? new Date(query.from) : new Date(effectiveTo.getTime() - 30 * 24 * 60 * 60 * 1_000)
    if (effectiveFrom > effectiveTo) {
      throw new DomainError('AUDIT_TIME_RANGE_INVALID', 'Audit time range is invalid', 422)
    }
    if (effectiveTo.getTime() - effectiveFrom.getTime() > 180 * 24 * 60 * 60 * 1_000) {
      throw new DomainError('AUDIT_TIME_RANGE_TOO_LARGE', 'Audit time range cannot exceed 180 days', 422)
    }

    const where: Prisma.AuditEventWhereInput = {
      createdAt: { gte: effectiveFrom, lte: effectiveTo },
      ...(query.action ? { action: query.action } : {}),
      ...(query.actionPrefix ? { action: { startsWith: query.actionPrefix } } : {}),
      ...(query.targetType ? { targetType: query.targetType } : {}),
      ...(query.targetId ? { targetId: query.targetId } : {}),
      ...(query.actorAccountId ? { actorAccountId: query.actorAccountId } : {}),
    }
    const [total, rows] = await prisma.$transaction([
      prisma.auditEvent.count({ where }),
      prisma.auditEvent.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        select: {
          id: true,
          actorAccountId: true,
          actorType: true,
          action: true,
          targetType: true,
          targetId: true,
          before: true,
          after: true,
          reason: true,
          createdAt: true,
        },
      }),
    ])
    const actorIds = [...new Set(rows.flatMap((row) => row.actorType === AuditActorType.ACCOUNT && row.actorAccountId ? [row.actorAccountId] : []))]
    const accounts = actorIds.length === 0 ? [] : await prisma.account.findMany({
      where: { id: { in: actorIds } },
      select: { id: true, username: true, person: { select: { name: true } } },
    })
    const accountsById = new Map(accounts.map((actor) => [actor.id, actor]))
    return {
      page: query.page,
      pageSize: query.pageSize,
      total,
      items: rows.map((row) => mapSafeAuditEvent(row, accountsById)),
    }
  }

  async listBatchLifecycleEvents(
    batchId: string,
    query: ListRecruitmentLifecycleEventsDto,
  ): Promise<SafeAuditEventListDto> {
    const prisma = this.database()
    const where: Prisma.AuditEventWhereInput = {
      targetType: 'RecruitmentBatch',
      targetId: batchId,
      action: { in: [...batchLifecycleActions] },
    }
    const [total, rows] = await prisma.$transaction([
      prisma.auditEvent.count({ where }),
      prisma.auditEvent.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        select: {
          id: true,
          actorAccountId: true,
          actorType: true,
          action: true,
          targetType: true,
          targetId: true,
          before: true,
          after: true,
          reason: true,
          createdAt: true,
        },
      }),
    ])
    const actorIds = [...new Set(rows.flatMap((row) => row.actorType === AuditActorType.ACCOUNT && row.actorAccountId ? [row.actorAccountId] : []))]
    const accounts = actorIds.length === 0 ? [] : await prisma.account.findMany({
      where: { id: { in: actorIds } },
      select: { id: true, username: true, person: { select: { name: true } } },
    })
    const accountsById = new Map(accounts.map((actor) => [actor.id, actor]))
    return {
      page: query.page,
      pageSize: query.pageSize,
      total,
      items: rows.map((row) => mapSafeAuditEvent(row, accountsById, true)),
    }
  }

  private database(): PrismaService {
    if (!this.prisma) throw new Error('PrismaService is required for audit reads')
    return this.prisma
  }
}

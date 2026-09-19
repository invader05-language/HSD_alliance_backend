import { createHmac } from 'node:crypto'
import { Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { PasswordRecoveryRequestStatus, Prisma } from '@prisma/client'
import { DomainError } from '../common/errors/domain-error'
import { PrismaService } from '../prisma/prisma.service'
import type { AdminPasswordRecoveryQueryDto } from './dto/admin-password-recovery-query.dto'

export const PASSWORD_RECOVERY_MESSAGE = '若账号存在，联盟总负责人将在完成身份核验后处理。请勿重复提交。'
const WINDOW_MS = 15 * 60 * 1_000
const MAX_ATTEMPTS_PER_WINDOW = 5
const MIN_RESPONSE_MS = 400

export interface PasswordRecoveryRequestContext {
  now: Date
  ipAddress?: string
}

@Injectable()
export class PasswordRecoveryService {
  private readonly ipHashKey: Buffer

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    const configured = config.get<string>('PASSWORD_RECOVERY_IP_HASH_KEY')
    const fallback = config.get<string>('NODE_ENV') === 'production' ? undefined : 'local-development-password-recovery-key-32-bytes'
    const key = configured ?? fallback
    if (!key || Buffer.byteLength(key, 'utf8') < 32) {
      throw new Error('PASSWORD_RECOVERY_IP_HASH_KEY must contain at least 32 bytes')
    }
    this.ipHashKey = Buffer.from(key, 'utf8')
  }

  async submitPublic(accountInput: string, context: PasswordRecoveryRequestContext): Promise<{ accepted: true; message: string }> {
    const startedAt = Date.now()
    try {
      const ipHash = this.hashIp(context.ipAddress ?? 'unknown')
      const now = context.now
      await this.prisma.$transaction(async (tx) => {
        await this.consumeRateLimit(tx, ipHash, now)
        const normalized = accountInput.trim()
        const target = await tx.account.findFirst({
          where: {
            status: 'ENABLED',
            OR: [{ username: normalized }, { person: { studentId: normalized } }],
          },
          select: { id: true },
        })
        if (!target) return

        const pending = await tx.passwordRecoveryRequest.findFirst({
          where: { targetAccountId: target.id, status: PasswordRecoveryRequestStatus.PENDING },
          select: { id: true, version: true },
        })
        if (pending) {
          await tx.passwordRecoveryRequest.update({
            where: { id: pending.id },
            data: { lastRequestedAt: now, requestIpHash: ipHash, version: { increment: 1 } },
          })
          return
        }
        try {
          await tx.passwordRecoveryRequest.create({
            data: { targetAccountId: target.id, requestIpHash: ipHash, requestedAt: now, lastRequestedAt: now },
          })
        } catch (error) {
          if (!isUniqueConstraintError(error)) throw error
          const raced = await tx.passwordRecoveryRequest.findFirst({
            where: { targetAccountId: target.id, status: PasswordRecoveryRequestStatus.PENDING },
            select: { id: true },
          })
          if (raced) {
            await tx.passwordRecoveryRequest.update({
              where: { id: raced.id },
              data: { lastRequestedAt: now, requestIpHash: ipHash, version: { increment: 1 } },
            })
          }
        }
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
      return { accepted: true, message: PASSWORD_RECOVERY_MESSAGE }
    } finally {
      const remaining = MIN_RESPONSE_MS - (Date.now() - startedAt)
      if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining))
    }
  }

  async pendingCount(actorAccountId: string): Promise<number> {
    await this.assertOwner(actorAccountId)
    return this.prisma.passwordRecoveryRequest.count({ where: { status: PasswordRecoveryRequestStatus.PENDING } })
  }

  async list(actorAccountId: string, query: AdminPasswordRecoveryQueryDto) {
    await this.assertOwner(actorAccountId)
    const where: Prisma.PasswordRecoveryRequestWhereInput = {
      status: query.status,
      ...(query.search ? {
        OR: [
          { targetAccount: { username: { contains: query.search, mode: 'insensitive' } } },
          { targetAccount: { person: { name: { contains: query.search, mode: 'insensitive' } } } },
          { targetAccount: { person: { studentId: { contains: query.search, mode: 'insensitive' } } } },
        ],
      } : {}),
    }
    const [total, items] = await this.prisma.$transaction([
      this.prisma.passwordRecoveryRequest.count({ where }),
      this.prisma.passwordRecoveryRequest.findMany({
        where,
        orderBy: [{ lastRequestedAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        include: { targetAccount: { include: { person: { include: { membership: { include: { center: true } } } } } } },
      }),
    ])
    return { page: query.page, pageSize: query.pageSize, total, items: items.map(mapRequest) }
  }

  async detail(actorAccountId: string, requestId: string) {
    await this.assertOwner(actorAccountId)
    const request = await this.prisma.passwordRecoveryRequest.findUnique({
      where: { id: requestId },
      include: { targetAccount: { include: { person: { include: { membership: { include: { center: true } } } } } } },
    })
    if (!request) throw new DomainError('PASSWORD_RECOVERY_REQUEST_NOT_FOUND', '密码恢复申请不存在', 404)
    return mapRequest(request)
  }

  async reject(actorAccountId: string, requestId: string, requestVersion: number, reason: string) {
    await this.assertOwner(actorAccountId)
    const resolvedAt = new Date()
    try {
      const updated = await this.prisma.passwordRecoveryRequest.updateMany({
        where: { id: requestId, status: PasswordRecoveryRequestStatus.PENDING, version: requestVersion },
        data: { status: PasswordRecoveryRequestStatus.REJECTED, version: { increment: 1 }, resolvedAt, resolvedByAccountId: actorAccountId, resolutionReason: reason.trim() },
      })
      if (updated.count !== 1) throw new DomainError('PASSWORD_RECOVERY_REQUEST_CONFLICT', '申请已被其他操作处理，请刷新后重试', 409)
      return { status: 'REJECTED' as const, resolvedAt: resolvedAt.toISOString() }
    } catch (error) {
      if (error instanceof DomainError) throw error
      throw error
    }
  }

  hashIp(ipAddress: string): string {
    return createHmac('sha256', this.ipHashKey).update(ipAddress).digest('hex')
  }

  private async consumeRateLimit(tx: Prisma.TransactionClient, ipHash: string, now: Date): Promise<void> {
    const windowStartedAt = new Date(Math.floor(now.getTime() / WINDOW_MS) * WINDOW_MS)
    const current = await tx.passwordRecoveryRateLimit.findUnique({ where: { ipHash_windowStartedAt: { ipHash, windowStartedAt } } })
    if (current && current.attemptCount >= MAX_ATTEMPTS_PER_WINDOW) {
      throw new DomainError('PASSWORD_RECOVERY_RATE_LIMITED', '请求过于频繁，请稍后再试', 429)
    }
    if (current) {
      await tx.passwordRecoveryRateLimit.update({ where: { id: current.id }, data: { attemptCount: { increment: 1 }, updatedAt: now } })
    } else {
      await tx.passwordRecoveryRateLimit.create({ data: { ipHash, windowStartedAt, attemptCount: 1, updatedAt: now } })
    }
  }

  async assertOwner(accountId: string): Promise<void> {
    const actor = await this.prisma.account.findUnique({ where: { id: accountId }, select: { status: true, adminLevel: true, mustChangePassword: true } })
    if (!actor || actor.status !== 'ENABLED' || actor.adminLevel !== 'OWNER' || actor.mustChangePassword) {
      throw new DomainError('OWNER_PERMISSION_REQUIRED', 'Owner permission is required', 403)
    }
  }
}

type RequestWithTarget = {
  id: string
  status: string
  version: number
  requestedAt: Date
  lastRequestedAt: Date
  resolvedAt: Date | null
  resolutionReason: string | null
  targetAccount: {
    username: string
    status: string
    version: number
    person: { name: string; membership: { center: { name: string } } | null }
  }
}

const maskAccount = (account: string): string => account.length <= 4 ? `${account.slice(0, 1)}***` : `${account.slice(0, 2)}***${account.slice(-2)}`

export const mapRequest = (request: RequestWithTarget) => ({
  id: request.id,
  status: request.status,
  version: request.version,
  requestedAt: request.requestedAt.toISOString(),
  lastRequestedAt: request.lastRequestedAt.toISOString(),
  resolvedAt: request.resolvedAt?.toISOString() ?? null,
  resolutionReason: request.resolutionReason,
  target: {
    maskedAccount: maskAccount(request.targetAccount.username),
    name: request.targetAccount.person.name,
    centerName: request.targetAccount.person.membership?.center.name ?? null,
    status: request.targetAccount.status,
    accountVersion: request.targetAccount.version,
  },
})

const isUniqueConstraintError = (error: unknown): boolean => error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'

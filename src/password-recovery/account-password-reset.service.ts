import { Injectable, Optional } from '@nestjs/common'
import { AccountStatus, AdminLevel, AuditActorType, PasswordRecoveryRequestStatus, Prisma } from '@prisma/client'
import { AuditService } from '../audit/audit.service'
import { INITIAL_PASSWORD } from '../auth/password-policy'
import { LoginPolicyService } from '../auth/login-policy.service'
import { PasswordService } from '../auth/password.service'
import { SessionService } from '../auth/session.service'
import { DomainError } from '../common/errors/domain-error'
import { PrismaService } from '../prisma/prisma.service'
import type { ResolvePasswordRecoveryRequestDto } from './dto/resolve-password-recovery-request.dto'

@Injectable()
export class AccountPasswordResetService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    @Optional() private readonly policy?: LoginPolicyService,
  ) {}

  async reset(actorAccountId: string, requestId: string, input: ResolvePasswordRecoveryRequestDto) {
    if (!input.contactedInPerson || !input.identityMatched || !input.organizationMatched) {
      throw new DomainError('PASSWORD_RECOVERY_IDENTITY_CONFIRMATION_REQUIRED', '完成身份、组织关系和线下核验后才能重置', 422)
    }
    const resolvedAt = new Date()
    try {
      return await this.prisma.$transaction(async (tx) => {
        const actor = await tx.account.findUnique({ where: { id: actorAccountId }, select: { id: true, username: true, status: true, adminLevel: true, mustChangePassword: true } })
        if (!actor || actor.status !== AccountStatus.ENABLED || actor.adminLevel !== AdminLevel.OWNER || actor.mustChangePassword) {
          throw new DomainError('OWNER_PERMISSION_REQUIRED', 'Owner permission is required', 403)
        }
        const request = await tx.passwordRecoveryRequest.findUnique({
          where: { id: requestId },
          include: { targetAccount: { include: { person: true } } },
        })
        if (!request) throw new DomainError('PASSWORD_RECOVERY_REQUEST_NOT_FOUND', '密码恢复申请不存在', 404)
        if (request.status !== PasswordRecoveryRequestStatus.PENDING || request.version !== input.requestVersion) {
          throw new DomainError('PASSWORD_RECOVERY_REQUEST_CONFLICT', '申请已被其他操作处理，请刷新后重试', 409)
        }
        if (request.targetAccountId === actor.id) throw new DomainError('PASSWORD_RECOVERY_SELF_RESET_FORBIDDEN', '不能重置当前负责人自己的密码', 403)
        const target = request.targetAccount
        if (target.status !== AccountStatus.ENABLED) throw new DomainError('PASSWORD_RECOVERY_TARGET_DISABLED', '目标账号已停用', 409)
        if (target.version !== input.accountVersion) throw new DomainError('PASSWORD_RECOVERY_ACCOUNT_CONFLICT', '目标账号资料已变化，请刷新后重试', 409)

        const before = {
          status: target.status,
          version: target.version,
          mustChangePassword: target.mustChangePassword,
          failedLoginCount: target.failedLoginCount,
          locked: Boolean(target.lockedUntil),
        }
        const passwordHash = await this.passwords.hash(INITIAL_PASSWORD)
        const updated = await tx.account.updateMany({
          where: { id: target.id, version: input.accountVersion, status: AccountStatus.ENABLED },
          data: { passwordHash, mustChangePassword: true, failedLoginCount: 0, lockedUntil: null, version: { increment: 1 } },
        })
        if (updated.count !== 1) throw new DomainError('PASSWORD_RECOVERY_ACCOUNT_CONFLICT', '目标账号资料已变化，请刷新后重试', 409)
        if (this.policy?.isV2Enabled()) await this.policy.clearAccount(target.username, tx)
        else if (process.env.AUTH_LOGIN_POLICY === 'v2') {
          throw new DomainError('AUTH_LOGIN_POLICY_UNAVAILABLE', 'Login is temporarily unavailable. Please try again.', 503)
        }
        const revokedSessionCount = await tx.session.count({ where: { accountId: target.id, revokedAt: null } })
        await this.sessions.revokeAll(target.id, resolvedAt, tx)
        const completed = await tx.passwordRecoveryRequest.updateMany({
          where: { id: request.id, status: PasswordRecoveryRequestStatus.PENDING, version: input.requestVersion },
          data: { status: PasswordRecoveryRequestStatus.COMPLETED, version: { increment: 1 }, resolvedAt, resolvedByAccountId: actor.id, resolutionReason: input.resolutionReason.trim() },
        })
        if (completed.count !== 1) throw new DomainError('PASSWORD_RECOVERY_REQUEST_CONFLICT', '申请已被其他操作处理，请刷新后重试', 409)
        await this.audit.record(tx, {
          actorAccountId: actor.id,
          actorType: AuditActorType.ACCOUNT,
          action: 'account.password.reset',
          targetType: 'account',
          targetId: target.id,
          before,
          after: { status: target.status, version: target.version + 1, mustChangePassword: true, failedLoginCount: 0, locked: false },
          reason: input.resolutionReason.trim(),
          requestId: `password-recovery:${request.id}`,
        })
        return { status: 'COMPLETED' as const, resolvedAt: resolvedAt.toISOString(), targetName: target.person.name, revokedSessionCount }
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
    } catch (error) {
      if (error instanceof DomainError) throw error
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') {
        throw new DomainError('PASSWORD_RECOVERY_REQUEST_CONFLICT', '申请已被其他操作处理，请刷新后重试', 409)
      }
      throw error
    }
  }
}

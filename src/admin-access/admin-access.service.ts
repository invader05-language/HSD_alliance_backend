import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { AuditService } from '../audit/audit.service'
import { accountCapabilities } from '../auth/account-capabilities'
import { DomainError } from '../common/errors/domain-error'
import { PrismaService } from '../prisma/prisma.service'
import { SessionService } from '../auth/session.service'
import {
  ChangeAdminQualificationDto,
  ChangeCenterLeadershipDto,
  DemoteOwnerDto,
  GrantAdminQualificationDto,
  ListAdminAccountsDto,
  OwnerRoleQualificationDto,
} from './dto/change-admin-qualification.dto'

type Command = 'grant' | 'revoke' | 'enable' | 'disable'

interface OwnerActor {
  id: string
  requestId: string
}

interface LeadershipActor extends OwnerActor {
  adminLevel: string
  adminCenterId: string | null
}

const authorityProjectionSelect = {
  id: true,
  personId: true,
  status: true,
  adminLevel: true,
  adminCenterId: true,
  version: true,
} as const

const qualificationSelect = {
  id: true,
  username: true,
  status: true,
  adminLevel: true,
  adminCenterId: true,
  mustChangePassword: true,
  lastLoginAt: true,
  version: true,
  createdAt: true,
  updatedAt: true,
  person: {
    select: {
      id: true,
      name: true,
      studentId: true,
      grade: true,
      className: true,
      organizationPositions: {
        where: { type: 'CENTER_MINISTER', revokedAt: null },
        orderBy: { appointedAt: 'desc' },
        take: 1,
        select: {
          appointedAt: true,
          appointedBy: { select: { person: { select: { name: true } } } },
        },
      },
    },
  },
  adminCenter: { select: { id: true, slug: true, name: true, active: true } },
} as const

@Injectable()
export class AdminAccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  async list(input: ListAdminAccountsDto) {
    const search = input.search?.trim()
    const where: Prisma.AccountWhereInput = {
      ...(input.status ? { status: input.status } : {}),
      ...(input.adminLevel ? { adminLevel: input.adminLevel } : {}),
      ...(input.centerId ? { adminCenterId: input.centerId } : {}),
      ...(search ? {
        OR: [
          { username: { contains: search, mode: 'insensitive' } },
          { person: { is: { name: { contains: search, mode: 'insensitive' } } } },
          { person: { is: { studentId: { contains: search, mode: 'insensitive' } } } },
        ],
      } : {}),
    }
    const [total, accounts] = await this.prisma.$transaction([
      this.prisma.account.count({ where }),
      this.prisma.account.findMany({
        where,
        select: qualificationSelect,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      }),
    ])
    return {
      page: input.page,
      pageSize: input.pageSize,
      total,
      items: accounts.map(({ person, ...account }) => ({
        ...account,
        person: {
          id: person.id,
          name: person.name,
          studentId: person.studentId,
          grade: person.grade,
          className: person.className,
        },
        qualification: person.organizationPositions[0]
          ? {
              appointedAt: person.organizationPositions[0].appointedAt.toISOString(),
              appointedBy: person.organizationPositions[0].appointedBy.person.name,
            }
          : null,
      })),
    }
  }

  async command(actor: OwnerActor, accountId: string, command: Command, input: ChangeAdminQualificationDto | GrantAdminQualificationDto) {
    if (input.confirmed !== true) {
      throw new DomainError('CONFIRMATION_REQUIRED', 'This administrator qualification change requires confirmation', 422)
    }
    if (!actor.requestId.trim()) {
      throw new DomainError('REQUEST_ID_REQUIRED', 'An account action requires a request ID', 400)
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
      await this.lockAccountsInOrder(tx, actor.id, accountId)
      const currentActor = await tx.account.findUnique({
        where: { id: actor.id },
        select: { id: true, status: true, adminLevel: true },
      })
      if (!currentActor || currentActor.status !== 'ENABLED' || currentActor.adminLevel !== 'OWNER') {
        throw new DomainError('OWNER_PERMISSION_REQUIRED', 'Owner permission is required', 403)
      }
      const target = await tx.account.findUnique({ where: { id: accountId }, select: qualificationSelect })
      if (!target) throw new DomainError('ACCOUNT_NOT_FOUND', 'Account does not exist', 404)
      if (input.expectedVersion !== target.version) {
        throw new DomainError('ACCOUNT_VERSION_CONFLICT', 'The account qualification has changed; refresh and retry', 409)
      }
      if (target.id === actor.id && (command === 'revoke' || command === 'disable')) {
        throw new DomainError('OWNER_SELF_CHANGE_FORBIDDEN', 'An owner cannot revoke or disable itself', 409)
      }
      if (target.adminLevel === 'OWNER' && command === 'grant') {
        throw new DomainError('OWNER_QUALIFICATION_PROTECTED', 'Owner qualification cannot be replaced by an administrator grant', 409)
      }

      const leadership = await tx.centerLeadership.findUnique({ where: { personId: target.person.id } })
      if (leadership && command === 'grant' && (input as GrantAdminQualificationDto).adminCenterId !== leadership.centerId) {
        throw new DomainError('LEADERSHIP_SCOPE_PROTECTED', 'Leadership can only retain its own center scope', 409)
      }

      const next = await this.nextQualification(tx, target, command, input)
      if (this.removesEnabledOwner(target, next)) {
        const owners = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM accounts WHERE admin_level = 'OWNER' AND status = 'ENABLED' FOR UPDATE
        `
        assertEnabledOwnerRetained(true, owners.length)
      }

      const update = await tx.account.update({
        where: { id: target.id },
        data: { adminLevel: next.adminLevel, adminCenterId: next.adminCenterId, status: next.status, version: { increment: 1 } },
        select: qualificationSelect,
      })
      if (leadership && command === 'revoke') {
        await tx.centerLeadership.delete({ where: { id: leadership.id } })
      }
      if (command === 'revoke' || command === 'disable') {
        await this.sessions.revokeAll(target.id, new Date(), tx)
      }
      await this.audit.record(tx, {
        actorAccountId: actor.id,
        actorType: 'ACCOUNT',
        action: `administrator.qualification.${actionPastTense(command)}`,
        targetType: 'account',
        targetId: target.id,
        before: auditQualification(target),
        after: auditQualification(update),
        requestId: actor.requestId,
      })
      return update
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
    } catch (error) {
      const concurrencyError = toQualificationConcurrencyError(error)
      if (concurrencyError) throw concurrencyError
      throw error
    }
  }

  async promoteOwner(actor: OwnerActor, accountId: string, input: OwnerRoleQualificationDto) {
    this.assertConfirmedCommand(actor, input, 'owner promotion')
    return this.withQualificationConcurrencyGuard(async () => this.prisma.$transaction(async (tx) => {
      await this.lockAccountsInOrder(tx, actor.id, accountId)
      await this.assertLiveOwner(tx, actor.id)
      const target = await tx.account.findUnique({ where: { id: accountId }, select: authorityProjectionSelect })
      if (!target) throw new DomainError('ACCOUNT_NOT_FOUND', 'Account does not exist', 404)
      this.assertExpectedAccountVersion(input.expectedVersion, target.version)
      if (target.adminLevel === 'OWNER') {
        throw new DomainError('OWNER_QUALIFICATION_ALREADY_GRANTED', 'Account is already a global owner', 409)
      }

      const priorLeadership = await tx.centerLeadership.findUnique({ where: { personId: target.personId } })
      if (priorLeadership) await tx.centerLeadership.delete({ where: { id: priorLeadership.id } })
      const updated = await tx.account.update({
        where: { id: target.id },
        data: { adminLevel: 'OWNER', adminCenterId: null, version: { increment: 1 } },
        select: authorityProjectionSelect,
      })
      await this.audit.record(tx, {
        actorAccountId: actor.id,
        actorType: 'ACCOUNT',
        action: 'owner.qualification.promoted',
        targetType: 'account',
        targetId: target.id,
        before: authorityAudit(target),
        after: authorityAudit(updated),
        requestId: actor.requestId,
      })
      return authorityResponse(updated, null)
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }))
  }

  async demoteOwner(actor: OwnerActor, accountId: string, input: DemoteOwnerDto) {
    this.assertConfirmedCommand(actor, input, 'owner demotion')
    return this.withQualificationConcurrencyGuard(async () => this.prisma.$transaction(async (tx) => {
      await this.lockAccountsInOrder(tx, actor.id, accountId)
      await this.assertLiveOwner(tx, actor.id)
      const target = await tx.account.findUnique({ where: { id: accountId }, select: authorityProjectionSelect })
      if (!target) throw new DomainError('ACCOUNT_NOT_FOUND', 'Account does not exist', 404)
      this.assertExpectedAccountVersion(input.expectedVersion, target.version)
      if (target.id === actor.id) {
        throw new DomainError('OWNER_SELF_CHANGE_FORBIDDEN', 'An owner cannot demote itself', 409)
      }
      if (target.adminLevel !== 'OWNER') {
        throw new DomainError('OWNER_QUALIFICATION_REQUIRED', 'Account is not a global owner', 409)
      }
      const center = await this.requireActiveCenter(tx, input.adminCenterId)
      const owners = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM accounts WHERE admin_level = 'OWNER' AND status = 'ENABLED' FOR UPDATE
      `
      assertEnabledOwnerRetained(this.removesEnabledOwner(target, { adminLevel: 'ADMIN', status: target.status }), owners.length)

      const priorLeadership = await tx.centerLeadership.findUnique({ where: { personId: target.personId } })
      if (priorLeadership) await tx.centerLeadership.delete({ where: { id: priorLeadership.id } })
      const updated = await tx.account.update({
        where: { id: target.id },
        data: { adminLevel: 'ADMIN', adminCenterId: center.id, version: { increment: 1 } },
        select: authorityProjectionSelect,
      })
      await this.sessions.revokeAll(updated.id, new Date(), tx)
      await this.audit.record(tx, {
        actorAccountId: actor.id,
        actorType: 'ACCOUNT',
        action: 'owner.qualification.demoted',
        targetType: 'account',
        targetId: target.id,
        before: authorityAudit(target),
        after: authorityAudit(updated),
        requestId: actor.requestId,
      })
      return authorityResponse(updated, null)
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }))
  }

  async assignLeadership(actor: LeadershipActor, centerId: string, personId: string, input: ChangeCenterLeadershipDto) {
    this.assertConfirmedCommand(actor, input, 'center leadership assignment')
    return this.withQualificationConcurrencyGuard(async () => this.prisma.$transaction(async (tx) => {
      await this.lockCenter(tx, centerId)
      await this.lockAccountsInOrder(tx, actor.id, actor.id)
      const initialActor = await tx.account.findUnique({ where: { id: actor.id }, select: authorityProjectionSelect })
      this.assertLiveLeadershipScope(initialActor, centerId)
      const candidateAccount = await tx.account.findUnique({ where: { personId }, select: authorityProjectionSelect })
      if (!candidateAccount) throw new DomainError('LEADERSHIP_ACCOUNT_REQUIRED', 'Center leaders must have a managed account', 422)
      await this.lockAccountsInOrder(tx, actor.id, candidateAccount.id)
      const currentActor = await tx.account.findUnique({ where: { id: actor.id }, select: authorityProjectionSelect })
      this.assertLiveLeadershipScope(currentActor, centerId)
      const center = await this.requireActiveCenter(tx, centerId)
      const target = await tx.account.findUnique({ where: { id: candidateAccount.id }, select: authorityProjectionSelect })
      if (!target) throw new DomainError('LEADERSHIP_ACCOUNT_REQUIRED', 'Center leaders must have a managed account', 422)
      this.assertExpectedAccountVersion(input.expectedAccountVersion, target.version)
      if (target.adminLevel === 'OWNER') {
        throw new DomainError('OWNER_LEADERSHIP_ASSIGNMENT_FORBIDDEN', 'A global owner cannot also hold a scoped center leadership record', 409)
      }
      await this.assertLeadershipMembership(tx, personId, center.id)

      const existingForPerson = await tx.centerLeadership.findUnique({ where: { personId } })
      if (existingForPerson && existingForPerson.centerId !== center.id) {
        throw new DomainError('LEADERSHIP_ALREADY_ASSIGNED', 'A person may lead only one center at a time', 409)
      }
      const previous = await tx.centerLeadership.findUnique({ where: { centerId: center.id } })
      if (previous?.personId === personId) {
        throw new DomainError('CENTER_LEADERSHIP_ALREADY_ASSIGNED', 'This person is already the center leader', 409)
      }
      if (previous) await this.revokePreviousLeaderProjection(tx, actor, previous)

      if (previous) await tx.centerLeadership.delete({ where: { id: previous.id } })
      const leadership = await tx.centerLeadership.create({
        data: { centerId: center.id, personId, appointedByAccountId: actor.id },
        select: { centerId: true, personId: true },
      })
      const updated = await tx.account.update({
        where: { id: target.id },
        data: { adminLevel: 'ADMIN', adminCenterId: center.id, version: { increment: 1 } },
        select: authorityProjectionSelect,
      })
      await this.audit.record(tx, {
        actorAccountId: actor.id,
        actorType: 'ACCOUNT',
        action: 'center.leadership.assigned',
        targetType: 'center',
        targetId: center.id,
        before: { personId: previous?.personId ?? null },
        after: { personId: leadership.personId, accountId: updated.id, adminLevel: updated.adminLevel, adminCenterId: updated.adminCenterId, version: updated.version },
        requestId: actor.requestId,
      })
      return authorityResponse(updated, leadership)
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }))
  }

  async revokeLeadership(actor: LeadershipActor, centerId: string, personId: string, input: ChangeCenterLeadershipDto) {
    this.assertConfirmedCommand(actor, input, 'center leadership revocation')
    return this.withQualificationConcurrencyGuard(async () => this.prisma.$transaction(async (tx) => {
      await this.lockCenter(tx, centerId)
      await this.lockAccountsInOrder(tx, actor.id, actor.id)
      const initialActor = await tx.account.findUnique({ where: { id: actor.id }, select: authorityProjectionSelect })
      this.assertLiveLeadershipScope(initialActor, centerId)
      const leadership = await tx.centerLeadership.findUnique({ where: { centerId } })
      if (!leadership || leadership.personId !== personId) {
        throw new DomainError('CENTER_LEADERSHIP_NOT_FOUND', 'Center leadership record does not exist', 404)
      }
      const candidateAccount = await tx.account.findUnique({ where: { personId }, select: authorityProjectionSelect })
      if (!candidateAccount) throw new DomainError('LEADERSHIP_ACCOUNT_REQUIRED', 'Center leaders must have a managed account', 422)
      await this.lockAccountsInOrder(tx, actor.id, candidateAccount.id)
      const currentActor = await tx.account.findUnique({ where: { id: actor.id }, select: authorityProjectionSelect })
      this.assertLiveLeadershipScope(currentActor, centerId)
      const target = await tx.account.findUnique({ where: { id: candidateAccount.id }, select: authorityProjectionSelect })
      if (!target) throw new DomainError('LEADERSHIP_ACCOUNT_REQUIRED', 'Center leaders must have a managed account', 422)
      this.assertExpectedAccountVersion(input.expectedAccountVersion, target.version)
      if (target.adminLevel === 'OWNER') {
        throw new DomainError('OWNER_LEADERSHIP_STATE_INVALID', 'A global owner cannot be revoked through center leadership', 409)
      }

      await tx.centerLeadership.delete({ where: { id: leadership.id } })
      const updated = await tx.account.update({
        where: { id: target.id },
        data: { adminLevel: 'MEMBER', adminCenterId: null, version: { increment: 1 } },
        select: authorityProjectionSelect,
      })
      await this.sessions.revokeAll(updated.id, new Date(), tx)
      await this.audit.record(tx, {
        actorAccountId: actor.id,
        actorType: 'ACCOUNT',
        action: 'center.leadership.revoked',
        targetType: 'center',
        targetId: centerId,
        before: { personId, accountId: target.id, adminLevel: target.adminLevel, adminCenterId: target.adminCenterId, version: target.version },
        after: authorityAudit(updated),
        requestId: actor.requestId,
      })
      return authorityResponse(updated, null)
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }))
  }

  private async lockAccountsInOrder(tx: Prisma.TransactionClient, actorId: string, targetId: string): Promise<void> {
    for (const id of [...new Set([actorId, targetId])].sort()) {
      await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${id}::uuid FOR UPDATE`
    }
  }

  private async lockCenter(tx: Prisma.TransactionClient, centerId: string): Promise<void> {
    await tx.$queryRaw`SELECT id FROM centers WHERE id = ${centerId}::uuid FOR UPDATE`
  }

  private assertConfirmedCommand(
    actor: { requestId: string },
    input: { confirmed?: boolean },
    action: string,
  ): void {
    if (input.confirmed !== true) {
      throw new DomainError('CONFIRMATION_REQUIRED', `This ${action} requires confirmation`, 422)
    }
    if (!actor.requestId.trim()) {
      throw new DomainError('REQUEST_ID_REQUIRED', 'An account action requires a request ID', 400)
    }
  }

  private assertExpectedAccountVersion(expectedVersion: number, actualVersion: number): void {
    if (expectedVersion !== actualVersion) {
      throw new DomainError('ACCOUNT_VERSION_CONFLICT', 'The account qualification has changed; refresh and retry', 409)
    }
  }

  private async assertLiveOwner(tx: Prisma.TransactionClient, accountId: string): Promise<void> {
    const actor = await tx.account.findUnique({ where: { id: accountId }, select: authorityProjectionSelect })
    if (!actor || actor.status !== 'ENABLED' || actor.adminLevel !== 'OWNER') {
      throw new DomainError('OWNER_PERMISSION_REQUIRED', 'Owner permission is required', 403)
    }
  }

  private assertLiveLeadershipScope(
    actor: { status: string; adminLevel: string; adminCenterId: string | null } | null,
    centerId: string,
  ): void {
    if (!actor || actor.status !== 'ENABLED') {
      throw new DomainError('FORBIDDEN', 'Administrator access is required', 403)
    }
    if (actor.adminLevel === 'OWNER') return
    if (actor.adminLevel !== 'ADMIN') {
      throw new DomainError('FORBIDDEN', 'Administrator access is required', 403)
    }
    if (!actor.adminCenterId) {
      throw new DomainError('ADMIN_CENTER_SCOPE_REQUIRED', 'Administrator access requires a center scope', 403)
    }
    if (actor.adminCenterId !== centerId) {
      throw new DomainError('CENTER_SCOPE_FORBIDDEN', 'Administrator may manage leadership only in the assigned center', 403)
    }
  }

  private async requireActiveCenter(tx: Prisma.TransactionClient, centerId: string) {
    const center = await tx.center.findUnique({ where: { id: centerId }, select: { id: true, active: true } })
    if (!center) throw new DomainError('ADMIN_CENTER_NOT_FOUND', 'Administrator center does not exist', 404)
    if (!center.active) throw new DomainError('ADMIN_CENTER_INACTIVE', 'Administrator center must be active', 422)
    return center
  }

  private async assertLeadershipMembership(tx: Prisma.TransactionClient, personId: string, centerId: string): Promise<void> {
    const person = await tx.person.findUnique({
      where: { id: personId },
      select: { status: true, membership: { select: { centerId: true, endedAt: true } } },
    })
    if (
      !person
      || person.status !== 'FORMAL_MEMBER'
      || person.membership?.centerId !== centerId
      || person.membership?.endedAt !== null
    ) {
      throw new DomainError('LEADERSHIP_CENTER_MEMBERSHIP_REQUIRED', 'Center leaders must be active formal members of the managed center', 403)
    }
  }

  private async revokePreviousLeaderProjection(
    tx: Prisma.TransactionClient,
    actor: OwnerActor,
    leadership: { centerId: string; personId: string },
  ): Promise<void> {
    const account = await tx.account.findUnique({ where: { personId: leadership.personId }, select: authorityProjectionSelect })
    if (!account) return
    await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${account.id}::uuid FOR UPDATE`
    const current = await tx.account.findUnique({ where: { id: account.id }, select: authorityProjectionSelect })
    if (!current || current.adminLevel === 'OWNER') return
    const updated = await tx.account.update({
      where: { id: current.id },
      data: { adminLevel: 'MEMBER', adminCenterId: null, version: { increment: 1 } },
      select: authorityProjectionSelect,
    })
    await this.sessions.revokeAll(current.id, new Date(), tx)
    await this.audit.record(tx, {
      actorAccountId: actor.id,
      actorType: 'ACCOUNT',
      action: 'center.leadership.replaced',
      targetType: 'account',
      targetId: current.id,
      before: leadershipAuthorityAudit(current, leadership),
      after: leadershipAuthorityAudit(updated, null),
      reason: 'replaced_by_new_center_leader',
      requestId: actor.requestId,
    })
  }

  private async withQualificationConcurrencyGuard<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation()
    } catch (error) {
      const concurrencyError = toQualificationConcurrencyError(error)
      if (concurrencyError) throw concurrencyError
      throw error
    }
  }

  private async nextQualification(
    tx: Prisma.TransactionClient,
    target: { adminLevel: 'MEMBER' | 'ADMIN' | 'OWNER'; adminCenterId: string | null; status: 'ENABLED' | 'DISABLED' },
    command: Command,
    input: ChangeAdminQualificationDto | GrantAdminQualificationDto,
  ) {
    if (command === 'grant') {
      const centerId = (input as GrantAdminQualificationDto).adminCenterId
      const center = await tx.center.findUnique({ where: { id: centerId }, select: { id: true, active: true } })
      if (!center) throw new DomainError('ADMIN_CENTER_NOT_FOUND', 'Administrator center does not exist', 404)
      if (!center.active) throw new DomainError('ADMIN_CENTER_INACTIVE', 'Administrator center must be active', 422)
      return { adminLevel: 'ADMIN' as const, adminCenterId: center.id, status: target.status }
    }
    if (command === 'revoke') return { adminLevel: 'MEMBER' as const, adminCenterId: null, status: target.status }
    if (command === 'enable') return { adminLevel: target.adminLevel, adminCenterId: target.adminCenterId, status: 'ENABLED' as const }
    return { adminLevel: target.adminLevel, adminCenterId: target.adminCenterId, status: 'DISABLED' as const }
  }

  private removesEnabledOwner(
    current: { adminLevel: 'MEMBER' | 'ADMIN' | 'OWNER'; status: 'ENABLED' | 'DISABLED' },
    next: { adminLevel: 'MEMBER' | 'ADMIN' | 'OWNER'; status: 'ENABLED' | 'DISABLED' },
  ): boolean {
    return current.adminLevel === 'OWNER' && current.status === 'ENABLED'
      && (next.adminLevel !== 'OWNER' || next.status !== 'ENABLED')
  }
}

const auditQualification = (account: { adminLevel: string; adminCenterId: string | null; status: string; version: number }) => ({
  adminLevel: account.adminLevel,
  adminCenterId: account.adminCenterId,
  status: account.status,
  version: account.version,
})

const authorityAudit = (account: {
  adminLevel: string
  adminCenterId: string | null
  status: string
  version: number
}) => ({
  adminLevel: account.adminLevel,
  adminCenterId: account.adminCenterId,
  status: account.status,
  version: account.version,
})

const leadershipAuthorityAudit = (
  account: {
    id: string
    personId: string
    adminLevel: string
    adminCenterId: string | null
    status: string
    version: number
  },
  leadership: { centerId: string; personId: string } | null,
) => ({
  accountId: account.id,
  personId: account.personId,
  ...authorityAudit(account),
  capabilities: accountCapabilities(account),
  leadership: leadership ? { centerId: leadership.centerId, personId: leadership.personId } : null,
})

const authorityResponse = (
  account: { id: string; adminLevel: string; adminCenterId: string | null; version: number },
  leadership: { centerId: string; personId: string } | null,
) => ({
  id: account.id,
  adminLevel: account.adminLevel,
  adminCenterId: account.adminCenterId,
  version: account.version,
  capabilities: accountCapabilities(account),
  leadership,
})

const actionPastTense = (command: Command): string => ({ grant: 'granted', revoke: 'revoked', enable: 'enabled', disable: 'disabled' })[command]

export const assertEnabledOwnerRetained = (removesEnabledOwner: boolean, enabledOwnerCount: number): void => {
  if (removesEnabledOwner && enabledOwnerCount <= 1) {
    throw new DomainError('LAST_ENABLED_OWNER_REQUIRED', 'At least one enabled owner account is required', 409)
  }
}

export const toQualificationConcurrencyError = (error: unknown): DomainError | undefined => {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    const databaseCode = typeof error.meta?.code === 'string' ? error.meta.code : undefined
    if (error.code === 'P2034' || (error.code === 'P2010' && (databaseCode === '40P01' || databaseCode === '40001'))) {
      return new DomainError('ACCOUNT_CONCURRENCY_CONFLICT', 'The qualification change conflicted with another update; refresh and retry', 409)
    }
  }
  return undefined
}

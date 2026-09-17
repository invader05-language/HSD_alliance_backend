import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { AuditService } from '../audit/audit.service'
import { DomainError } from '../common/errors/domain-error'
import { PrismaService } from '../prisma/prisma.service'
import { CreateCoreMemberDto, RetireCoreMemberDto, UpdateCoreMemberDto } from './dto/core-member.dto'
import { CreateMembershipDto, RetireMembershipDto, UpdateMembershipDto } from './dto/create-membership.dto'
import { TransferMembershipDto } from './dto/transfer-membership.dto'

export interface OrganizationActor {
  id: string
  adminLevel: string
  adminCenterId: string | null
  requestId: string
}

const membershipResponseSelect = {
  id: true,
  personId: true,
  centerId: true,
  duty: true,
  source: true,
  version: true,
  joinedAt: true,
  endedAt: true,
  center: { select: { id: true, slug: true, name: true } },
} as const

const coreResponseSelect = {
  id: true,
  personId: true,
  roleTitle: true,
  sortOrder: true,
  version: true,
  retiredAt: true,
  createdAt: true,
  updatedAt: true,
} as const

@Injectable()
export class OrganizationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async listCenters(actor: Omit<OrganizationActor, 'requestId'>) {
    const currentActor = await this.prisma.account.findUnique({
      where: { id: actor.id },
      select: { id: true, personId: true, status: true, adminLevel: true, adminCenterId: true, version: true },
    })
    if (!currentActor || currentActor.status !== 'ENABLED'
      || (currentActor.adminLevel !== 'OWNER' && currentActor.adminLevel !== 'ADMIN')) {
      throw new DomainError('FORBIDDEN', 'Administrator access is required', 403)
    }
    if (currentActor.adminLevel === 'ADMIN' && !currentActor.adminCenterId) {
      throw new DomainError('CENTER_SCOPE_FORBIDDEN', 'Administrator has no active center scope', 403)
    }
    const items = await this.prisma.center.findMany({
      where: {
        active: true,
        ...(currentActor.adminLevel === 'ADMIN' ? { id: currentActor.adminCenterId! } : {}),
      },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        slug: true,
        name: true,
        active: true,
        organizationPositions: {
          where: { revokedAt: null },
          orderBy: [{ appointedAt: 'asc' }, { id: 'asc' }],
          select: { id: true, personId: true, type: true, centerId: true, projectId: true, version: true, appointedAt: true },
        },
      },
    })
    return {
      currentPermission: {
        accountId: currentActor.id,
        personId: currentActor.personId,
        adminLevel: currentActor.adminLevel,
        adminCenterId: currentActor.adminCenterId,
        version: currentActor.version,
      },
      items: items.map(({ organizationPositions, ...center }) => ({
        ...center,
        positions: organizationPositions,
      })),
    }
  }

  async createMembership(actor: OrganizationActor, input: CreateMembershipDto) {
    this.requireRequestId(actor)
    return this.prisma.$transaction(async (tx) => {
      const currentActor = await this.resolveLiveActor(tx, actor.id)
      await this.lockPerson(tx, input.personId)
      const person = await tx.person.findUnique({
        where: { id: input.personId },
        select: { id: true, status: true, version: true, baizeDirection: true },
      })
      if (!person) throw new DomainError('MEMBER_NOT_FOUND', 'Member does not exist', 404)
      if (person.version !== input.expectedPersonVersion) {
        throw new DomainError('PERSON_VERSION_CONFLICT', 'Member data changed; refresh and retry', 409)
      }
      if (person.status !== 'FORMAL_MEMBER') {
        throw new DomainError('FORMAL_MEMBER_REQUIRED', 'Only formal members can be assigned to a center', 422)
      }
      const existing = await tx.centerMembership.findUnique({ where: { personId: person.id }, select: { id: true } })
      if (existing) throw new DomainError('MEMBERSHIP_ALREADY_EXISTS', 'Member already has a center membership', 409)
      const center = await this.requireActiveCenter(tx, input.centerId)
      this.assertCenterScope(currentActor, center.id)
      this.assertBaizeDirectionForCenter(center.slug, person.baizeDirection)

      const membership = await tx.centerMembership.create({
        data: { personId: person.id, centerId: center.id, duty: input.duty, source: 'DIRECT_ENTRY' },
        select: membershipResponseSelect,
      })
      await this.upsertPublicProjection(tx, person.id, membership.id, center.id)
      if (input.duty === 'CORE') {
        await tx.person.update({ where: { id: person.id }, data: { publicProfileEnabled: true, version: { increment: 1 } } })
      }
      await this.audit.record(tx, {
        actorAccountId: actor.id,
        actorType: 'ACCOUNT',
        action: 'organization.membership.created',
        targetType: 'center_membership',
        targetId: membership.id,
        after: membershipAudit(membership),
        requestId: actor.requestId,
      })
      return membership
    })
  }

  async updateMembership(actor: OrganizationActor, personId: string, input: UpdateMembershipDto) {
    this.requireRequestId(actor)
    return this.prisma.$transaction(async (tx) => {
      const currentActor = await this.resolveLiveActor(tx, actor.id)
      await this.lockPerson(tx, personId)
      const before = await tx.centerMembership.findUnique({ where: { personId }, select: membershipResponseSelect })
      if (!before || before.endedAt) throw new DomainError('ACTIVE_MEMBERSHIP_NOT_FOUND', 'Active center membership does not exist', 404)
      if (before.version !== input.expectedVersion) {
        throw new DomainError('MEMBERSHIP_VERSION_CONFLICT', 'Membership changed; refresh and retry', 409)
      }
      this.assertCenterScope(currentActor, before.centerId)
      const core = await tx.coreMemberRelation.findUnique({ where: { personId }, select: { retiredAt: true } })
      if (input.duty === 'REGULAR' && core?.retiredAt === null) {
        throw new DomainError('CORE_MEMBER_DUTY_PROTECTED', 'Retire the core role before changing this member to regular duty', 409)
      }
      const updated = await tx.centerMembership.update({
        where: { id: before.id },
        data: {
          ...(input.duty ? { duty: input.duty } : {}),
          version: { increment: 1 },
        },
        select: membershipResponseSelect,
      })
      if (input.duty === 'CORE') {
        await tx.person.update({ where: { id: personId }, data: { publicProfileEnabled: true, version: { increment: 1 } } })
      }
      await this.audit.record(tx, {
        actorAccountId: actor.id,
        actorType: 'ACCOUNT',
        action: 'organization.membership.updated',
        targetType: 'center_membership',
        targetId: updated.id,
        before: membershipAudit(before),
        after: membershipAudit(updated),
        requestId: actor.requestId,
      })
      return updated
    })
  }

  async transferMembership(actor: OrganizationActor, personId: string, input: TransferMembershipDto) {
    this.requireRequestId(actor)
    if (input.confirmed !== true) throw new DomainError('CONFIRMATION_REQUIRED', 'Center transfer requires confirmation', 422)
    const reason = input.reason.trim()
    if (reason.length < 2) throw new DomainError('TRANSFER_REASON_REQUIRED', 'A transfer reason is required', 422)

    return this.prisma.$transaction(async (tx) => {
      const currentActor = await this.resolveLiveActor(tx, actor.id)
      await this.lockPerson(tx, personId)
      const person = await tx.person.findUnique({
        where: { id: personId },
        select: {
          id: true,
          status: true,
          version: true,
          baizeDirection: true,
          avatarAssetId: true,
          account: { select: { id: true, adminLevel: true, adminCenterId: true } },
        },
      })
      if (!person) throw new DomainError('MEMBER_NOT_FOUND', 'Member does not exist', 404)
      if (person.status !== 'FORMAL_MEMBER') throw new DomainError('FORMAL_MEMBER_REQUIRED', 'Only formal members can be transferred', 422)
      if (person.version !== input.expectedPersonVersion) throw new DomainError('PERSON_VERSION_CONFLICT', 'Member data changed; refresh and retry', 409)
      const before = await tx.centerMembership.findUnique({ where: { personId }, select: membershipResponseSelect })
      if (!before || before.endedAt) throw new DomainError('ACTIVE_MEMBERSHIP_NOT_FOUND', 'Active center membership does not exist', 404)
      if (before.version !== input.expectedMembershipVersion) throw new DomainError('MEMBERSHIP_VERSION_CONFLICT', 'Membership changed; refresh and retry', 409)
      this.assertCenterScope(currentActor, before.centerId)
      const target = await this.requireActiveCenter(tx, input.targetCenterId)
      if (target.id === before.centerId) throw new DomainError('TRANSFER_TARGET_SAME_CENTER', 'The target center is the current center', 422)
      this.assertCenterScope(currentActor, target.id)

      if (person.account?.adminLevel === 'ADMIN' && person.account.adminCenterId) {
        throw new DomainError('SCOPED_ADMIN_TRANSFER_BLOCKED', 'A center-scoped administrator must be reassigned before transfer', 409)
      }
      const minister = await tx.organizationPosition.findFirst({ where: { personId, type: 'CENTER_MINISTER', revokedAt: null }, select: { id: true } })
      if (minister) throw new DomainError('CENTER_MINISTER_TRANSFER_BLOCKED', 'Reassign the active center-minister position before transfer', 409)
      const projectLead = await tx.organizationPosition.findFirst({ where: { personId, type: 'PROJECT_LEAD', revokedAt: null }, select: { project: { select: { centerId: true } } } })
      if (projectLead?.project && projectLead.project.centerId !== target.id) {
        throw new DomainError('PROJECT_LEAD_TRANSFER_BLOCKED', 'Reassign project leadership before transferring across centers', 409)
      }
      this.assertBaizeDirectionForCenter(target.slug, input.baizeDirection ?? (target.slug === 'baize-development' ? person.baizeDirection : null))

      await this.synchronizeAvatarCenter(tx, personId, before.centerId, target.id, person.avatarAssetId)
      const updated = await tx.centerMembership.update({
        where: { id: before.id },
        data: { centerId: target.id, source: 'ADJUSTMENT', version: { increment: 1 } },
        select: membershipResponseSelect,
      })
      await tx.person.update({
        where: { id: personId },
        data: { baizeDirection: target.slug === 'baize-development' ? (input.baizeDirection ?? person.baizeDirection) : null, version: { increment: 1 } },
      })
      await this.upsertPublicProjection(tx, personId, updated.id, target.id)
      if (person.account) {
        await tx.memberNotification.upsert({
          where: { dedupeKey: `organization.membership.transferred:${updated.id}:${updated.version}` },
          create: {
            recipientAccountId: person.account.id,
            type: 'ORGANIZATION_MEMBERSHIP_TRANSFERRED',
            title: '所属中心已调整',
            body: `你的所属中心已从${before.center.name}调整为${target.name}。`,
            actionPath: '/member/profile',
            metadata: { fromCenterId: before.centerId, toCenterId: target.id, reason },
            dedupeKey: `organization.membership.transferred:${updated.id}:${updated.version}`,
          },
          update: {},
        })
      }
      await this.audit.record(tx, {
        actorAccountId: actor.id,
        actorType: 'ACCOUNT',
        action: 'organization.membership.transferred',
        targetType: 'center_membership',
        targetId: updated.id,
        before: membershipAudit(before),
        after: membershipAudit(updated),
        reason,
        requestId: actor.requestId,
      })
      return updated
    })
  }

  async retireMembership(actor: OrganizationActor, personId: string, input: RetireMembershipDto) {
    this.requireRequestId(actor)
    if (input.confirmed !== true) throw new DomainError('CONFIRMATION_REQUIRED', 'Retiring a membership requires confirmation', 422)
    return this.prisma.$transaction(async (tx) => {
      const currentActor = await this.resolveLiveActor(tx, actor.id)
      await this.lockPerson(tx, personId)
      const before = await tx.centerMembership.findUnique({ where: { personId }, select: membershipResponseSelect })
      if (!before || before.endedAt) throw new DomainError('ACTIVE_MEMBERSHIP_NOT_FOUND', 'Active center membership does not exist', 404)
      if (before.version !== input.expectedVersion) {
        throw new DomainError('MEMBERSHIP_VERSION_CONFLICT', 'Membership changed; refresh and retry', 409)
      }
      this.assertCenterScope(currentActor, before.centerId)
      const person = await tx.person.findUnique({ where: { id: personId }, select: { baizeDirection: true } })
      if (!person) throw new DomainError('MEMBER_NOT_FOUND', 'Member does not exist', 404)
      const retiredAt = new Date()
      const updated = await tx.centerMembership.update({
        where: { id: before.id },
        data: { endedAt: retiredAt, version: { increment: 1 } },
        select: membershipResponseSelect,
      })
      const core = await tx.coreMemberRelation.findUnique({ where: { personId }, select: coreResponseSelect })
      if (core?.retiredAt === null) {
        await tx.coreMemberRelation.update({
          where: { id: core.id },
          data: { retiredAt, version: { increment: 1 } },
        })
      }
      if (before.center.slug === 'baize-development' && person.baizeDirection !== null) {
        await tx.person.update({ where: { id: personId }, data: { baizeDirection: null, version: { increment: 1 } } })
      }
      await this.audit.record(tx, {
        actorAccountId: actor.id,
        actorType: 'ACCOUNT',
        action: 'organization.membership.retired',
        targetType: 'center_membership',
        targetId: updated.id,
        before: membershipAudit(before),
        after: membershipAudit(updated),
        requestId: actor.requestId,
      })
      return { personId, retired: true, membership: updated }
    })
  }

  async listCoreMembers(actor: Omit<OrganizationActor, 'requestId'>) {
    const currentActor = await this.prisma.account.findUnique({
      where: { id: actor.id },
      select: { status: true, adminLevel: true, adminCenterId: true },
    })
    if (!currentActor) throw new DomainError('FORBIDDEN', 'Administrator access is required', 403)
    this.assertCenterScope(currentActor, currentActor.adminCenterId ?? undefined, true)
    const records = await this.prisma.coreMemberRelation.findMany({
      where: {
        retiredAt: null,
        person: {
          is: {
            membership: {
              is: currentActor.adminLevel === 'OWNER'
                ? { endedAt: null }
                : { endedAt: null, centerId: currentActor.adminCenterId! },
            },
          },
        },
      },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: {
        ...coreResponseSelect,
        person: { select: { name: true, membership: { select: { center: { select: { id: true, slug: true, name: true } } } } } },
      },
    })
    return {
      items: records.map(({ person, ...record }) => ({ ...record, name: person.name, center: person.membership?.center ?? null })),
    }
  }

  async createCoreMember(actor: OrganizationActor, input: CreateCoreMemberDto) {
    this.requireRequestId(actor)
    return this.prisma.$transaction(async (tx) => {
      const currentActor = await this.resolveLiveActor(tx, actor.id)
      await this.lockPerson(tx, input.personId)
      const membership = await this.requireActiveFormalMembership(tx, input.personId)
      this.assertCenterScope(currentActor, membership.centerId)
      if (membership.version !== input.expectedMembershipVersion) {
        throw new DomainError('MEMBERSHIP_VERSION_CONFLICT', 'Membership changed; refresh and retry', 409)
      }
      const existing = await tx.coreMemberRelation.findUnique({ where: { personId: input.personId }, select: coreResponseSelect })
      if (existing?.retiredAt === null) throw new DomainError('CORE_MEMBER_ALREADY_EXISTS', 'Active core member record already exists', 409)
      if (existing && input.expectedCoreVersion === undefined) {
        throw new DomainError('CORE_MEMBER_VERSION_REQUIRED', 'The retired core member version is required for reactivation', 400)
      }
      if (existing && input.expectedCoreVersion !== existing.version) {
        throw new DomainError('CORE_MEMBER_VERSION_CONFLICT', 'Core member record changed; refresh and retry', 409)
      }
      const record = existing
        ? await tx.coreMemberRelation.update({
          where: { id: existing.id },
          data: { roleTitle: input.roleTitle, sortOrder: input.sortOrder, retiredAt: null, version: { increment: 1 } },
          select: coreResponseSelect,
        })
        : await tx.coreMemberRelation.create({
          data: { personId: input.personId, createdByAccountId: actor.id, roleTitle: input.roleTitle, sortOrder: input.sortOrder },
          select: coreResponseSelect,
        })
      if (membership.duty !== 'CORE') {
        await tx.centerMembership.update({ where: { id: membership.id }, data: { duty: 'CORE', version: { increment: 1 } } })
      }
      await tx.person.update({ where: { id: input.personId }, data: { publicProfileEnabled: true, version: { increment: 1 } } })
      await this.audit.record(tx, {
        actorAccountId: actor.id,
        actorType: 'ACCOUNT',
        action: existing ? 'organization.core-member.reactivated' : 'organization.core-member.created',
        targetType: 'core_member',
        targetId: record.id,
        after: coreAudit(record),
        requestId: actor.requestId,
      })
      return record
    })
  }

  async updateCoreMember(actor: OrganizationActor, personId: string, input: UpdateCoreMemberDto) {
    this.requireRequestId(actor)
    return this.prisma.$transaction(async (tx) => {
      const currentActor = await this.resolveLiveActor(tx, actor.id)
      await this.lockPerson(tx, personId)
      const membership = await this.requireActiveFormalMembership(tx, personId)
      this.assertCenterScope(currentActor, membership.centerId)
      const before = await tx.coreMemberRelation.findUnique({ where: { personId }, select: coreResponseSelect })
      if (!before || before.retiredAt) throw new DomainError('ACTIVE_CORE_MEMBER_NOT_FOUND', 'Active core member record does not exist', 404)
      if (before.version !== input.expectedVersion) {
        throw new DomainError('CORE_MEMBER_VERSION_CONFLICT', 'Core member record changed; refresh and retry', 409)
      }
      const updated = await tx.coreMemberRelation.update({
        where: { id: before.id },
        data: {
          ...(input.roleTitle !== undefined ? { roleTitle: input.roleTitle } : {}),
          ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
          version: { increment: 1 },
        },
        select: coreResponseSelect,
      })
      await this.audit.record(tx, {
        actorAccountId: actor.id,
        actorType: 'ACCOUNT',
        action: 'organization.core-member.updated',
        targetType: 'core_member',
        targetId: updated.id,
        before: coreAudit(before),
        after: coreAudit(updated),
        requestId: actor.requestId,
      })
      return updated
    })
  }

  async retireCoreMember(actor: OrganizationActor, personId: string, input: RetireCoreMemberDto) {
    this.requireRequestId(actor)
    if (input.confirmed !== true) throw new DomainError('CONFIRMATION_REQUIRED', 'Retiring a core record requires confirmation', 422)
    return this.prisma.$transaction(async (tx) => {
      const currentActor = await this.resolveLiveActor(tx, actor.id)
      await this.lockPerson(tx, personId)
      const membership = await this.requireActiveFormalMembership(tx, personId)
      this.assertCenterScope(currentActor, membership.centerId)
      const before = await tx.coreMemberRelation.findUnique({ where: { personId }, select: coreResponseSelect })
      if (!before || before.retiredAt) throw new DomainError('ACTIVE_CORE_MEMBER_NOT_FOUND', 'Active core member record does not exist', 404)
      if (before.version !== input.expectedVersion) {
        throw new DomainError('CORE_MEMBER_VERSION_CONFLICT', 'Core member record changed; refresh and retry', 409)
      }
      const updated = await tx.coreMemberRelation.update({
        where: { id: before.id },
        data: { retiredAt: new Date(), version: { increment: 1 } },
        select: coreResponseSelect,
      })
      if (membership.duty === 'CORE') {
        await tx.centerMembership.update({ where: { id: membership.id }, data: { duty: 'REGULAR', version: { increment: 1 } } })
      }
      await this.audit.record(tx, {
        actorAccountId: actor.id,
        actorType: 'ACCOUNT',
        action: 'organization.core-member.retired',
        targetType: 'core_member',
        targetId: updated.id,
        before: coreAudit(before),
        after: coreAudit(updated),
        requestId: actor.requestId,
      })
      return { personId, retired: true, coreMember: updated }
    })
  }

  private requireRequestId(actor: OrganizationActor): void {
    if (!actor.requestId.trim()) throw new DomainError('REQUEST_ID_REQUIRED', 'A management action requires a request ID', 400)
  }

  private async resolveLiveActor(tx: Prisma.TransactionClient, accountId: string) {
    await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${accountId}::uuid FOR UPDATE`
    const actor = await tx.account.findUnique({
      where: { id: accountId },
      select: { personId: true, status: true, adminLevel: true, adminCenterId: true },
    })
    if (!actor || actor.status !== 'ENABLED' || actor.adminLevel !== 'OWNER') {
      throw new DomainError('OWNER_PERMISSION_REQUIRED', 'Owner permission is required', 403)
    }
    const ownerPosition = await tx.organizationPosition.findFirst({
      where: { personId: actor.personId, type: 'ALLIANCE_OWNER', revokedAt: null },
      select: { id: true },
    })
    if (!ownerPosition) throw new DomainError('OWNER_PERMISSION_REQUIRED', 'Owner permission is required', 403)
    return actor
  }

  private assertCenterScope(
    actor: { status: string; adminLevel: string; adminCenterId: string | null },
    centerId: string | undefined,
    allowScopeValidationOnly = false,
  ): void {
    if (actor.status !== 'ENABLED' || (actor.adminLevel !== 'OWNER' && actor.adminLevel !== 'ADMIN')) {
      throw new DomainError('FORBIDDEN', 'Administrator access is required', 403)
    }
    if (actor.adminLevel === 'OWNER') return
    if (!actor.adminCenterId) throw new DomainError('ADMIN_CENTER_SCOPE_REQUIRED', 'Administrator access requires a center scope', 403)
    if (!allowScopeValidationOnly && actor.adminCenterId !== centerId) {
      throw new DomainError('CENTER_SCOPE_FORBIDDEN', 'Administrator may manage only the assigned center', 403)
    }
  }

  private async requireActiveCenter(tx: Prisma.TransactionClient, centerId: string) {
    const center = await tx.center.findUnique({ where: { id: centerId }, select: { id: true, slug: true, name: true, active: true } })
    if (!center) throw new DomainError('CENTER_NOT_FOUND', 'Center does not exist', 404)
    if (!center.active) throw new DomainError('CENTER_INACTIVE', 'Center is inactive', 422)
    return center
  }

  private assertBaizeDirectionForCenter(centerSlug: string, direction: unknown): void {
    if (centerSlug === 'baize-development' && !direction) {
      throw new DomainError('BAIZE_DIRECTION_REQUIRED', 'Baize members must choose a direction', 422)
    }
    if (centerSlug !== 'baize-development' && direction) {
      throw new DomainError('BAIZE_DIRECTION_NOT_ALLOWED', 'Only Baize members can have a Baize direction', 422)
    }
  }

  private async requireActiveFormalMembership(tx: Prisma.TransactionClient, personId: string) {
    const [person, membership] = await Promise.all([
      tx.person.findUnique({ where: { id: personId }, select: { status: true } }),
      tx.centerMembership.findUnique({ where: { personId }, select: membershipResponseSelect }),
    ])
    if (!person || person.status !== 'FORMAL_MEMBER' || !membership || membership.endedAt) {
      throw new DomainError('ACTIVE_FORMAL_MEMBERSHIP_REQUIRED', 'An active formal center membership is required', 422)
    }
    return membership
  }

  private async lockPerson(tx: Prisma.TransactionClient, personId: string): Promise<void> {
    await tx.$queryRaw`SELECT id FROM people WHERE id = ${personId}::uuid FOR UPDATE`
  }

  private async upsertPublicProjection(tx: Prisma.TransactionClient, personId: string, membershipId: string, centerId: string): Promise<void> {
    const existing = await tx.publicMemberProjection.findUnique({ where: { personId }, select: { id: true } })
    if (existing) {
      await tx.publicMemberProjection.update({ where: { id: existing.id }, data: { membershipId, centerId } })
      return
    }
    await tx.publicMemberProjection.create({ data: { personId, membershipId, centerId, publishedAt: new Date() } })
  }

  private async synchronizeAvatarCenter(tx: Prisma.TransactionClient, personId: string, oldCenterId: string, targetCenterId: string, avatarAssetId: string | null): Promise<void> {
    if (!avatarAssetId) return
    const asset = await tx.mediaAsset.findUnique({
      where: { id: avatarAssetId },
      select: {
        id: true,
        centerId: true,
        status: true,
        uploadId: true,
        upload: { select: { centerId: true, status: true } },
        attachments: { select: { id: true }, take: 1 },
        avatarForPeople: { where: { id: { not: personId } }, select: { id: true }, take: 1 },
      },
    })
    if (!asset || asset.centerId !== oldCenterId || asset.upload.centerId !== oldCenterId || asset.status !== 'READY' || asset.upload.status !== 'READY' || asset.attachments.length || asset.avatarForPeople.length) {
      throw new DomainError('AVATAR_TRANSFER_UNSAFE', 'The member avatar is shared or not ready for center transfer', 409)
    }
    await tx.mediaAsset.update({ where: { id: asset.id }, data: { centerId: targetCenterId } })
    await tx.upload.update({ where: { id: asset.uploadId }, data: { centerId: targetCenterId } })
  }
}

const membershipAudit = (membership: {
  personId: string
  centerId: string
  duty: string
  source: string
  version: number
  endedAt: Date | null
}) => ({
  personId: membership.personId,
  centerId: membership.centerId,
  duty: membership.duty,
  source: membership.source,
  version: membership.version,
  endedAt: membership.endedAt?.toISOString() ?? null,
})

const coreAudit = (record: {
  personId: string
  roleTitle: string
  sortOrder: number
  version: number
  retiredAt: Date | null
}) => ({
  personId: record.personId,
  roleTitle: record.roleTitle,
  sortOrder: record.sortOrder,
  version: record.version,
  retiredAt: record.retiredAt?.toISOString() ?? null,
})

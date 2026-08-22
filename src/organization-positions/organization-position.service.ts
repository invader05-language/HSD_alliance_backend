import { Injectable } from '@nestjs/common'
import {
  AccountStatus,
  AdminLevel,
  MemberDuty,
  OrganizationPositionType,
  PersonStatus,
  Prisma,
} from '@prisma/client'
import { AuditService } from '../audit/audit.service'
import { SessionService } from '../auth/session.service'
import { DomainError } from '../common/errors/domain-error'
import { PrismaService } from '../prisma/prisma.service'
import type {
  HandoverCenterMinisterInput,
  OrganizationPositionActor,
  PermissionProjection,
  PositionAppointmentInput,
  PositionRevocationInput,
  SetCoreMembershipInput,
} from './organization-position.types'

const positionSelect = {
  id: true,
  personId: true,
  type: true,
  centerId: true,
  projectId: true,
  version: true,
  appointedByAccountId: true,
  appointedAt: true,
  revokedByAccountId: true,
  revokedAt: true,
  reason: true,
} as const

const accountSelect = {
  id: true,
  personId: true,
  status: true,
  adminLevel: true,
  adminCenterId: true,
  version: true,
} as const

const targetSelect = {
  id: true,
  status: true,
  version: true,
  account: { select: accountSelect },
  membership: {
    select: { id: true, personId: true, centerId: true, duty: true, version: true, endedAt: true },
  },
} as const

type LockedTarget = Prisma.PersonGetPayload<{ select: typeof targetSelect }>
type PositionRecord = Prisma.OrganizationPositionGetPayload<{ select: typeof positionSelect }>

@Injectable()
export class OrganizationPositionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  async appointAllianceOwner(
    actor: OrganizationPositionActor,
    personId: string,
    input: PositionAppointmentInput,
  ): Promise<PositionRecord> {
    this.assertRequestId(actor)
    return this.inTransaction(async (tx) => {
      const target = await this.lockCommandScope(tx, actor.id, personId)
      this.assertAppointmentCandidate(target, input, false)
      await this.assertNoActivePosition(tx, personId, OrganizationPositionType.ALLIANCE_OWNER)

      const enabledOwners = await this.enabledPositionCount(tx, OrganizationPositionType.ALLIANCE_OWNER)
      if (enabledOwners >= 2) {
        throw new DomainError('ALLIANCE_OWNER_LIMIT_REACHED', 'At most two enabled alliance owners are allowed', 409)
      }

      await this.ensureCoreMembership(tx, actor, target)

      const position = await tx.organizationPosition.create({
        data: { personId, type: OrganizationPositionType.ALLIANCE_OWNER, appointedByAccountId: actor.id },
        select: positionSelect,
      })
      const beforeProjection = permissionProjection(target.account!)
      const projection = await this.syncPermissionProjection(tx, personId)
      await this.sessions.revokeAll(target.account!.id, new Date(), tx)
      await this.recordPositionAudit(tx, actor, 'organization.position.alliance-owner.appointed', personId, null, position, beforeProjection, projection)
      return position
    })
  }

  async revokeAllianceOwner(
    actor: OrganizationPositionActor,
    personId: string,
    input: PositionRevocationInput,
  ): Promise<PositionRecord> {
    this.assertRequestId(actor)
    return this.inTransaction(async (tx) => {
      const target = await this.lockCommandScope(tx, actor.id, personId)
      if (target.account?.id === actor.id) {
        throw new DomainError('OWNER_SELF_REVOCATION_FORBIDDEN', 'An alliance owner cannot revoke its own position', 409)
      }
      const current = await this.requireActivePosition(tx, personId, OrganizationPositionType.ALLIANCE_OWNER)
      this.assertPositionVersion(input.expectedPositionVersion, current.version)

      if (target.account?.status === AccountStatus.ENABLED) {
        const enabledOwners = await this.enabledPositionCount(tx, OrganizationPositionType.ALLIANCE_OWNER)
        if (enabledOwners <= 1) {
          throw new DomainError('LAST_ENABLED_ALLIANCE_OWNER_REQUIRED', 'At least one enabled alliance owner is required', 409)
        }
      }

      const beforeProjection = permissionProjection(target.account!)
      const revoked = await this.revokePosition(tx, current, actor.id, input.reason)
      const projection = await this.syncPermissionProjection(tx, personId)
      await this.sessions.revokeAll(target.account!.id, new Date(), tx)
      await this.recordPositionAudit(tx, actor, 'organization.position.alliance-owner.revoked', personId, current, revoked, beforeProjection, projection, input.reason)
      return revoked
    })
  }

  async appointCenterMinister(
    actor: OrganizationPositionActor,
    centerId: string,
    personId: string,
    input: PositionAppointmentInput,
  ): Promise<PositionRecord> {
    this.assertRequestId(actor)
    return this.inTransaction(async (tx) => {
      const target = await this.lockCommandScope(tx, actor.id, personId, centerId)
      this.assertAppointmentCandidate(target, input, false)
      await this.assertActiveCenter(tx, centerId)
      if (target.membership!.centerId !== centerId) {
        throw new DomainError('MINISTER_CENTER_MISMATCH', 'A minister must serve the member current center', 422)
      }
      await this.assertNoMinisterPosition(tx, personId, centerId)

      await this.ensureCoreMembership(tx, actor, target)

      const position = await tx.organizationPosition.create({
        data: { personId, type: OrganizationPositionType.CENTER_MINISTER, centerId, appointedByAccountId: actor.id },
        select: positionSelect,
      })
      const beforeProjection = permissionProjection(target.account!)
      const projection = await this.syncPermissionProjection(tx, personId)
      await this.sessions.revokeAll(target.account!.id, new Date(), tx)
      await this.recordPositionAudit(tx, actor, 'organization.position.center-minister.appointed', personId, null, position, beforeProjection, projection)
      return position
    })
  }

  async revokeCenterMinister(
    actor: OrganizationPositionActor,
    centerId: string,
    personId: string,
    input: PositionRevocationInput,
  ): Promise<PositionRecord> {
    this.assertRequestId(actor)
    return this.inTransaction(async (tx) => {
      const target = await this.lockCommandScope(tx, actor.id, personId, centerId)
      const current = await this.requireActivePosition(tx, personId, OrganizationPositionType.CENTER_MINISTER, centerId)
      this.assertPositionVersion(input.expectedPositionVersion, current.version)
      const center = await tx.center.findUnique({ where: { id: centerId }, select: { active: true } })
      if (center?.active && target.account?.status === AccountStatus.ENABLED) {
        const enabledMinisters = await this.enabledPositionCount(tx, OrganizationPositionType.CENTER_MINISTER, centerId)
        if (enabledMinisters <= 1) {
          throw new DomainError('LAST_ENABLED_CENTER_MINISTER_REQUIRED', 'An active center requires an enabled minister', 409)
        }
      }

      const beforeProjection = permissionProjection(target.account!)
      const revoked = await this.revokePosition(tx, current, actor.id, input.reason)
      const projection = await this.syncPermissionProjection(tx, personId)
      await this.sessions.revokeAll(target.account!.id, new Date(), tx)
      await this.recordPositionAudit(tx, actor, 'organization.position.center-minister.revoked', personId, current, revoked, beforeProjection, projection, input.reason)
      return revoked
    })
  }

  async handoverCenterMinister(
    actor: OrganizationPositionActor,
    centerId: string,
    outgoingPersonId: string,
    incomingPersonId: string,
    input: HandoverCenterMinisterInput,
  ): Promise<{ outgoing: PositionRecord; incoming: PositionRecord }> {
    this.assertRequestId(actor)
    if (outgoingPersonId === incomingPersonId) {
      throw new DomainError('MINISTER_HANDOVER_TARGET_REQUIRED', 'Minister handover requires a different successor', 422)
    }
    return this.inTransaction(async (tx) => {
      await this.lockGovernance(tx, centerId)
      const targets = await this.lockPeopleAndAccounts(tx, actor.id, [outgoingPersonId, incomingPersonId])
      const outgoingTarget = targets.get(outgoingPersonId)!
      const incomingTarget = targets.get(incomingPersonId)!
      await this.requireLiveOwner(tx, actor.id)
      const outgoing = await this.requireActivePosition(tx, outgoingPersonId, OrganizationPositionType.CENTER_MINISTER, centerId)
      this.assertPositionVersion(input.expectedOutgoingPositionVersion, outgoing.version)
      this.assertAppointmentCandidate(incomingTarget, {
        expectedAccountVersion: input.expectedIncomingAccountVersion,
        expectedMembershipVersion: input.expectedIncomingMembershipVersion,
      }, false)
      await this.assertActiveCenter(tx, centerId)
      if (incomingTarget.membership!.centerId !== centerId) {
        throw new DomainError('MINISTER_CENTER_MISMATCH', 'A minister must serve the member current center', 422)
      }
      await this.assertNoMinisterPosition(tx, incomingPersonId, centerId)

      await this.ensureCoreMembership(tx, actor, incomingTarget)

      const incoming = await tx.organizationPosition.create({
        data: { personId: incomingPersonId, type: OrganizationPositionType.CENTER_MINISTER, centerId, appointedByAccountId: actor.id },
        select: positionSelect,
      })
      const incomingBeforeProjection = permissionProjection(incomingTarget.account!)
      const outgoingBeforeProjection = permissionProjection(outgoingTarget.account!)
      const revoked = await this.revokePosition(tx, outgoing, actor.id, input.reason ?? 'minister_handover')
      const [incomingProjection, outgoingProjection] = await Promise.all([
        this.syncPermissionProjection(tx, incomingPersonId),
        this.syncPermissionProjection(tx, outgoingPersonId),
      ])
      const now = new Date()
      await this.sessions.revokeAll(incomingTarget.account!.id, now, tx)
      await this.sessions.revokeAll(outgoingTarget.account!.id, now, tx)
      await this.recordPositionAudit(tx, actor, 'organization.position.center-minister.handover-in', incomingPersonId, null, incoming, incomingBeforeProjection, incomingProjection)
      await this.recordPositionAudit(tx, actor, 'organization.position.center-minister.handover-out', outgoingPersonId, outgoing, revoked, outgoingBeforeProjection, outgoingProjection, input.reason)
      return { outgoing: revoked, incoming }
    })
  }

  async setCoreMembership(
    actor: OrganizationPositionActor,
    personId: string,
    input: SetCoreMembershipInput,
  ) {
    this.assertRequestId(actor)
    return this.inTransaction(async (tx) => {
      const target = await this.lockCommandScope(tx, actor.id, personId)
      this.assertFormalEnabledTarget(target)
      this.assertMembershipVersion(input.expectedMembershipVersion, target.membership!.version)
      if (!input.core) {
        const protectedPosition = await tx.organizationPosition.findFirst({
          where: {
            personId,
            revokedAt: null,
            type: { in: [OrganizationPositionType.ALLIANCE_OWNER, OrganizationPositionType.CENTER_MINISTER, OrganizationPositionType.PROJECT_LEAD] },
          },
          select: { id: true },
        })
        if (protectedPosition) {
          throw new DomainError('CORE_REQUIRED_BY_ACTIVE_POSITION', 'Active organization positions must remain core members', 409)
        }
      }

      if (input.core) {
        const result = await this.applyCoreMembership(tx, actor, target, 'organization.membership.core-granted')
        return tx.centerMembership.findUniqueOrThrow({
          where: { id: result.membershipId },
          select: { id: true, personId: true, centerId: true, duty: true, version: true, endedAt: true },
        })
      }

      const coreRelationBefore = await tx.coreMemberRelation.findUnique({ where: { personId } })
      const updated = target.membership!.duty === MemberDuty.REGULAR
        ? target.membership!
        : await tx.centerMembership.update({
          where: { id: target.membership!.id },
          data: { duty: MemberDuty.REGULAR, version: { increment: 1 } },
          select: { id: true, personId: true, centerId: true, duty: true, version: true, endedAt: true },
        })
      let coreRelation = coreRelationBefore
      if (coreRelationBefore && !coreRelationBefore.retiredAt) {
        coreRelation = await tx.coreMemberRelation.update({
          where: { id: coreRelationBefore.id },
          data: { retiredAt: new Date(), version: { increment: 1 } },
        })
      }
      await this.audit.record(tx, {
        actorAccountId: actor.id,
        actorType: 'ACCOUNT',
        action: 'organization.membership.core-revoked',
        targetType: 'person',
        targetId: personId,
        before: {
          membership: membershipAudit(target.membership!),
          coreMemberRelation: coreRelationAudit(coreRelationBefore),
        },
        after: {
          membership: membershipAudit(updated),
          coreMemberRelation: coreRelationAudit(coreRelation),
        },
        requestId: actor.requestId,
      })
      return updated
    })
  }

  async grantProjectLead(
    actor: OrganizationPositionActor,
    projectId: string,
    personId: string,
    input: PositionAppointmentInput,
  ): Promise<PositionRecord> {
    this.assertRequestId(actor)
    return this.inTransaction(async (tx) => {
      const target = await this.lockCommandScope(tx, actor.id, personId, undefined, projectId)
      this.assertAppointmentCandidate(target, input, false)
      await this.assertActiveProject(tx, projectId)
      await this.assertNoActiveProjectLead(tx, projectId)
      await this.ensureCoreMembership(tx, actor, target)
      const position = await tx.organizationPosition.create({
        data: { personId, type: OrganizationPositionType.PROJECT_LEAD, projectId, appointedByAccountId: actor.id },
        select: positionSelect,
      })
      const projection = permissionProjection(target.account!)
      await this.recordPositionAudit(tx, actor, 'organization.position.project-lead.granted', personId, null, position, projection, projection)
      return position
    })
  }

  async revokeProjectLead(
    actor: OrganizationPositionActor,
    projectId: string,
    personId: string,
    input: PositionRevocationInput,
  ): Promise<PositionRecord> {
    this.assertRequestId(actor)
    return this.inTransaction(async (tx) => {
      const target = await this.lockCommandScope(tx, actor.id, personId, undefined, projectId)
      const current = await this.requireActivePosition(tx, personId, OrganizationPositionType.PROJECT_LEAD, undefined, projectId)
      this.assertPositionVersion(input.expectedPositionVersion, current.version)
      const revoked = await this.revokePosition(tx, current, actor.id, input.reason)
      const projection = permissionProjection(target.account!)
      await this.recordPositionAudit(tx, actor, 'organization.position.project-lead.revoked', personId, current, revoked, projection, projection, input.reason)
      return revoked
    })
  }

  async syncPermissionProjection(tx: Prisma.TransactionClient, personId: string): Promise<PermissionProjection> {
    const target = await tx.person.findUnique({
      where: { id: personId },
      select: {
        id: true,
        membership: { select: { centerId: true, endedAt: true } },
        account: { select: accountSelect },
        organizationPositions: {
          where: { revokedAt: null, type: { in: [OrganizationPositionType.ALLIANCE_OWNER, OrganizationPositionType.CENTER_MINISTER] } },
          select: { type: true, centerId: true },
        },
      },
    })
    if (!target) throw new DomainError('PERSON_NOT_FOUND', 'Person does not exist', 404)
    if (!target.account) throw new DomainError('POSITION_ACCOUNT_REQUIRED', 'Organization positions require a managed account', 422)

    const owner = target.organizationPositions.some((position) => position.type === OrganizationPositionType.ALLIANCE_OWNER)
    const minister = target.organizationPositions.find((position) => position.type === OrganizationPositionType.CENTER_MINISTER)
    let adminLevel: AdminLevel = AdminLevel.MEMBER
    let adminCenterId: string | null = null
    if (owner) {
      adminLevel = AdminLevel.OWNER
    } else if (minister) {
      if (!target.membership || target.membership.endedAt || minister.centerId !== target.membership.centerId) {
        throw new DomainError('MINISTER_PROJECTION_MEMBERSHIP_INVALID', 'Minister permission scope must match an active membership', 409)
      }
      adminLevel = AdminLevel.ADMIN
      adminCenterId = target.membership.centerId
    }

    const account = target.account.adminLevel === adminLevel && target.account.adminCenterId === adminCenterId
      ? target.account
      : await tx.account.update({
        where: { id: target.account.id },
        data: { adminLevel, adminCenterId, version: { increment: 1 } },
        select: accountSelect,
      })
    return {
      accountId: account.id,
      personId,
      adminLevel: account.adminLevel,
      adminCenterId: account.adminCenterId,
      version: account.version,
    }
  }

  private async lockCommandScope(
    tx: Prisma.TransactionClient,
    actorAccountId: string,
    personId: string,
    centerId?: string,
    projectId?: string,
  ): Promise<LockedTarget> {
    await this.lockGovernance(tx, centerId, projectId)
    const targets = await this.lockPeopleAndAccounts(tx, actorAccountId, [personId])
    await this.requireLiveOwner(tx, actorAccountId)
    return targets.get(personId)!
  }

  private async lockGovernance(tx: Prisma.TransactionClient, centerId?: string, projectId?: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('hsd:organization-positions'))`
    if (centerId) {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM centers WHERE id = ${centerId}::uuid FOR UPDATE`
      if (rows.length === 0) throw new DomainError('CENTER_NOT_FOUND', 'Center does not exist', 404)
    }
    if (projectId) {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM projects WHERE id = ${projectId}::uuid FOR UPDATE`
      if (rows.length === 0) throw new DomainError('PROJECT_NOT_FOUND', 'Project does not exist', 404)
    }
  }

  private async lockPeopleAndAccounts(
    tx: Prisma.TransactionClient,
    actorAccountId: string,
    personIds: string[],
  ): Promise<Map<string, LockedTarget>> {
    const uniquePersonIds = [...new Set(personIds)].sort()
    const accountIds: string[] = [actorAccountId]
    for (const personId of uniquePersonIds) {
      const account = await tx.account.findUnique({ where: { personId }, select: { id: true } })
      if (account) accountIds.push(account.id)
    }
    for (const accountId of [...new Set(accountIds)].sort()) {
      await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${accountId}::uuid FOR UPDATE`
    }
    for (const personId of uniquePersonIds) {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM people WHERE id = ${personId}::uuid FOR UPDATE`
      if (rows.length === 0) throw new DomainError('PERSON_NOT_FOUND', 'Person does not exist', 404)
      await tx.$queryRaw`SELECT id FROM center_memberships WHERE person_id = ${personId}::uuid FOR UPDATE`
      await tx.$queryRaw`SELECT id FROM organization_positions WHERE person_id = ${personId}::uuid AND revoked_at IS NULL FOR UPDATE`
    }
    const people = await tx.person.findMany({ where: { id: { in: uniquePersonIds } }, select: targetSelect })
    return new Map(people.map((person) => [person.id, person]))
  }

  private async requireLiveOwner(tx: Prisma.TransactionClient, actorAccountId: string): Promise<void> {
    const actor = await tx.account.findUnique({
      where: { id: actorAccountId },
      select: { status: true, adminLevel: true },
    })
    const activeOwnerPosition = actor ? await tx.organizationPosition.findFirst({
      where: {
        person: { account: { is: { id: actorAccountId } } },
        type: OrganizationPositionType.ALLIANCE_OWNER,
        revokedAt: null,
      },
      select: { id: true },
    }) : null
    if (!actor || actor.status !== AccountStatus.ENABLED || actor.adminLevel !== AdminLevel.OWNER || !activeOwnerPosition) {
      throw new DomainError('OWNER_PERMISSION_REQUIRED', 'Live alliance-owner permission is required', 403)
    }
  }

  private assertAppointmentCandidate(target: LockedTarget, input: PositionAppointmentInput, coreRequired: boolean): void {
    this.assertFormalEnabledTarget(target)
    this.assertAccountVersion(input.expectedAccountVersion, target.account!.version)
    this.assertMembershipVersion(input.expectedMembershipVersion, target.membership!.version)
    if (coreRequired && target.membership!.duty !== MemberDuty.CORE) {
      throw new DomainError('CORE_MEMBERSHIP_REQUIRED', 'This organization position requires core membership', 422)
    }
  }

  private assertFormalEnabledTarget(target: LockedTarget): void {
    if (target.status !== PersonStatus.FORMAL_MEMBER || !target.membership || target.membership.endedAt) {
      throw new DomainError('ACTIVE_FORMAL_MEMBERSHIP_REQUIRED', 'An active formal membership is required', 422)
    }
    if (!target.account) {
      throw new DomainError('POSITION_ACCOUNT_REQUIRED', 'Organization positions require a managed account', 422)
    }
    if (target.account.status !== AccountStatus.ENABLED) {
      throw new DomainError('ENABLED_ACCOUNT_REQUIRED', 'The target account must be enabled', 422)
    }
  }

  private async assertActiveCenter(tx: Prisma.TransactionClient, centerId: string): Promise<void> {
    const center = await tx.center.findUnique({ where: { id: centerId }, select: { active: true } })
    if (!center) throw new DomainError('CENTER_NOT_FOUND', 'Center does not exist', 404)
    if (!center.active) throw new DomainError('CENTER_INACTIVE', 'A minister can only serve an active center', 422)
  }

  private async assertNoActivePosition(
    tx: Prisma.TransactionClient,
    personId: string,
    type: OrganizationPositionType,
  ): Promise<void> {
    const position = await tx.organizationPosition.findFirst({ where: { personId, type, revokedAt: null }, select: { id: true } })
    if (position) throw new DomainError('POSITION_ALREADY_ACTIVE', 'This organization position is already active', 409)
  }

  private async assertNoMinisterPosition(tx: Prisma.TransactionClient, personId: string, centerId: string): Promise<void> {
    const position = await tx.organizationPosition.findFirst({
      where: { personId, type: OrganizationPositionType.CENTER_MINISTER, revokedAt: null },
      select: { centerId: true },
    })
    if (!position) return
    if (position.centerId === centerId) {
      throw new DomainError('POSITION_ALREADY_ACTIVE', 'This organization position is already active', 409)
    }
    throw new DomainError('MINISTER_ALREADY_ASSIGNED', 'A member cannot serve as minister in another center', 409)
  }

  private async requireActivePosition(
    tx: Prisma.TransactionClient,
    personId: string,
    type: OrganizationPositionType,
    centerId?: string,
    projectId?: string,
  ): Promise<PositionRecord> {
    const position = await tx.organizationPosition.findFirst({
      where: { personId, type, revokedAt: null, ...(centerId ? { centerId } : {}), ...(projectId ? { projectId } : {}) },
      select: positionSelect,
    })
    if (!position) throw new DomainError('ACTIVE_POSITION_NOT_FOUND', 'The active organization position does not exist', 404)
    return position
  }

  private async assertActiveProject(tx: Prisma.TransactionClient, projectId: string): Promise<void> {
    const project = await tx.project.findUnique({ where: { id: projectId }, select: { status: true } })
    if (!project) throw new DomainError('PROJECT_NOT_FOUND', 'Project does not exist', 404)
    if (project.status === 'OFFLINE') throw new DomainError('PROJECT_INACTIVE', 'An offline project cannot have a new project lead', 422)
  }

  private async assertNoActiveProjectLead(tx: Prisma.TransactionClient, projectId: string): Promise<void> {
    const position = await tx.organizationPosition.findFirst({
      where: { projectId, type: OrganizationPositionType.PROJECT_LEAD, revokedAt: null },
      select: { id: true },
    })
    if (position) throw new DomainError('PROJECT_LEAD_ALREADY_ASSIGNED', 'This project already has an active project lead', 409)
  }

  private async enabledPositionCount(
    tx: Prisma.TransactionClient,
    type: OrganizationPositionType,
    centerId?: string,
  ): Promise<number> {
    return tx.organizationPosition.count({
      where: {
        type,
        revokedAt: null,
        ...(centerId ? { centerId } : {}),
        person: { account: { is: { status: AccountStatus.ENABLED } } },
      },
    })
  }

  private async ensureCoreMembership(
    tx: Prisma.TransactionClient,
    actor: OrganizationPositionActor,
    target: LockedTarget,
  ): Promise<{ membershipChanged: boolean; membershipVersion: number }> {
    this.assertFormalEnabledTarget(target)
    const result = await this.applyCoreMembership(tx, actor, target, 'organization.membership.core-auto-granted')
    return { membershipChanged: result.membershipChanged, membershipVersion: result.membershipVersion }
  }

  private async applyCoreMembership(
    tx: Prisma.TransactionClient,
    actor: OrganizationPositionActor,
    target: LockedTarget,
    auditAction: string,
  ): Promise<{ membershipId: string; membershipChanged: boolean; membershipVersion: number }> {
    const coreRelationBefore = await tx.coreMemberRelation.findUnique({ where: { personId: target.id } })
    const membershipChanged = target.membership!.duty !== MemberDuty.CORE
    const updated = membershipChanged
      ? await tx.centerMembership.update({
        where: { id: target.membership!.id },
        data: { duty: MemberDuty.CORE, version: { increment: 1 } },
        select: { id: true, personId: true, centerId: true, duty: true, version: true, endedAt: true },
      })
      : target.membership!
    let coreRelation = coreRelationBefore
    if (!coreRelationBefore) {
      coreRelation = await tx.coreMemberRelation.create({ data: { personId: target.id, createdByAccountId: actor.id } })
    } else if (coreRelationBefore.retiredAt) {
      coreRelation = await tx.coreMemberRelation.update({
        where: { id: coreRelationBefore.id },
        data: { retiredAt: null, version: { increment: 1 } },
      })
    }
    if (membershipChanged || !coreRelationBefore || Boolean(coreRelationBefore.retiredAt)) {
      await tx.person.update({ where: { id: target.id }, data: { publicProfileEnabled: true, version: { increment: 1 } } })
      await this.audit.record(tx, {
        actorAccountId: actor.id,
        actorType: 'ACCOUNT',
        action: auditAction,
        targetType: 'person',
        targetId: target.id,
        before: {
          membership: membershipAudit(target.membership!),
          coreMemberRelation: coreRelationAudit(coreRelationBefore),
        },
        after: {
          membership: membershipAudit(updated),
          coreMemberRelation: coreRelationAudit(coreRelation),
        },
        requestId: actor.requestId,
      })
    }
    return { membershipId: updated.id, membershipChanged, membershipVersion: updated.version }
  }

  private async revokePosition(
    tx: Prisma.TransactionClient,
    position: PositionRecord,
    actorAccountId: string,
    reason?: string,
  ): Promise<PositionRecord> {
    const result = await tx.organizationPosition.updateMany({
      where: { id: position.id, version: position.version, revokedAt: null },
      data: {
        revokedAt: new Date(),
        revokedByAccountId: actorAccountId,
        reason: reason?.trim() || null,
        version: { increment: 1 },
      },
    })
    if (result.count !== 1) this.throwPositionVersionConflict()
    return tx.organizationPosition.findUniqueOrThrow({ where: { id: position.id }, select: positionSelect })
  }

  private assertAccountVersion(expected: number, actual: number): void {
    if (expected !== actual) {
      throw new DomainError('ACCOUNT_VERSION_CONFLICT', 'The target account changed; refresh and retry', 409)
    }
  }

  private assertMembershipVersion(expected: number, actual: number): void {
    if (expected !== actual) {
      throw new DomainError('MEMBERSHIP_VERSION_CONFLICT', 'The target membership changed; refresh and retry', 409)
    }
  }

  private assertPositionVersion(expected: number, actual: number): void {
    if (expected !== actual) this.throwPositionVersionConflict()
  }

  private throwPositionVersionConflict(): never {
    throw new DomainError('POSITION_VERSION_CONFLICT', 'The organization position changed; refresh and retry', 409)
  }

  private assertRequestId(actor: OrganizationPositionActor): void {
    if (!actor.requestId?.trim()) {
      throw new DomainError('REQUEST_ID_REQUIRED', 'An organization position command requires a request ID', 400)
    }
  }

  private async recordPositionAudit(
    tx: Prisma.TransactionClient,
    actor: OrganizationPositionActor,
    action: string,
    personId: string,
    before: PositionRecord | null,
    after: PositionRecord,
    beforeProjection: PermissionProjection,
    afterProjection: PermissionProjection,
    reason?: string,
  ): Promise<void> {
    await this.audit.record(tx, {
      actorAccountId: actor.id,
      actorType: 'ACCOUNT',
      action,
      targetType: 'person',
      targetId: personId,
      before: {
        position: before ? positionAudit(before) : null,
        permissionProjection: permissionProjectionAudit(beforeProjection),
      },
      after: {
        position: positionAudit(after),
        permissionProjection: permissionProjectionAudit(afterProjection),
      },
      reason: reason?.trim() || undefined,
      requestId: actor.requestId,
    })
  }

  private async inTransaction<T>(operation: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    try {
      return await this.prisma.$transaction(operation, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
    } catch (error) {
      const concurrencyError = toPositionConcurrencyError(error)
      if (concurrencyError) throw concurrencyError
      throw error
    }
  }
}

const positionAudit = (position: PositionRecord): Prisma.InputJsonObject => ({
  id: position.id,
  personId: position.personId,
  type: position.type,
  centerId: position.centerId,
  projectId: position.projectId,
  version: position.version,
  appointedByAccountId: position.appointedByAccountId,
  appointedAt: position.appointedAt.toISOString(),
  revokedByAccountId: position.revokedByAccountId,
  revokedAt: position.revokedAt?.toISOString() ?? null,
  reason: position.reason,
})

const membershipAudit = (membership: {
  id: string
  personId: string
  centerId: string
  duty: MemberDuty
  version: number
  endedAt: Date | null
}): Prisma.InputJsonObject => ({
  id: membership.id,
  personId: membership.personId,
  centerId: membership.centerId,
  duty: membership.duty,
  version: membership.version,
  endedAt: membership.endedAt?.toISOString() ?? null,
})

const coreRelationAudit = (relation: {
  id: string
  personId: string
  roleTitle: string
  sortOrder: number
  version: number
  retiredAt: Date | null
} | null): Prisma.InputJsonObject | null => relation
  ? {
      id: relation.id,
      personId: relation.personId,
      roleTitle: relation.roleTitle,
      sortOrder: relation.sortOrder,
      version: relation.version,
      retiredAt: relation.retiredAt?.toISOString() ?? null,
    }
  : null

const permissionProjection = (account: {
  id: string
  personId: string
  adminLevel: AdminLevel
  adminCenterId: string | null
  version: number
}): PermissionProjection => ({
  accountId: account.id,
  personId: account.personId,
  adminLevel: account.adminLevel,
  adminCenterId: account.adminCenterId,
  version: account.version,
})

const permissionProjectionAudit = (projection: PermissionProjection): Prisma.InputJsonObject => ({
  accountId: projection.accountId,
  personId: projection.personId,
  adminLevel: projection.adminLevel,
  adminCenterId: projection.adminCenterId,
  version: projection.version,
})

export const toPositionConcurrencyError = (error: unknown): DomainError | undefined => {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return undefined
  const databaseCode = typeof error.meta?.code === 'string' ? error.meta.code : undefined
  if (error.code === 'P2002') {
    return new DomainError('POSITION_ALREADY_ACTIVE', 'This organization position is already active', 409)
  }
  if (error.code === 'P2034' || (error.code === 'P2010' && (databaseCode === '40P01' || databaseCode === '40001'))) {
    return new DomainError('POSITION_CONCURRENCY_CONFLICT', 'The organization position command conflicted; refresh and retry', 409)
  }
  return undefined
}

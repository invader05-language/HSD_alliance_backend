import { Injectable } from '@nestjs/common'
import { BaizeDirection, Prisma } from '@prisma/client'
import { AuditService } from '../audit/audit.service'
import { PasswordService } from '../auth/password.service'
import { INITIAL_PASSWORD } from '../auth/password-policy'
import { DomainError } from '../common/errors/domain-error'
import { PrismaService } from '../prisma/prisma.service'
import { CreateManagedMemberDto } from './dto/create-managed-member.dto'
import { UpdateManagedProfileDto } from './dto/update-managed-profile.dto'
import { UpdateMyProfileDto } from './dto/update-my-profile.dto'
import { PromoteManagedMemberDto } from './dto/promote-managed-member.dto'
import { publicMember, safeAvatar } from './public-member.mapper'

const PROVISIONING_TRANSACTION_MAX_ATTEMPTS = 3
const BAIZE_DIRECTIONS = new Set(Object.values(BaizeDirection))
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export interface ProvisioningActor {
  id: string
  requestId?: string
}

export interface ManagedMemberResult {
  personId: string
  accountId: string
  username: string
  mustChangePassword: boolean
}

export interface AdminMemberActor extends ProvisioningActor {
  adminLevel: string
  adminCenterId: string | null
}

export interface ImportedPreparatoryMemberInput {
  name: string
  studentId: string
  grade: string
  className: string
}

const publicMemberWhere = {
  status: 'FORMAL_MEMBER' as const,
  publicMemberProjection: {
    is: { membership: { is: { endedAt: null, center: { is: { active: true } } } } },
  },
}

export const memberProjection = {
  id: true,
  name: true,
  grade: true,
  className: true,
  bio: true,
  avatarAssetId: true,
  avatarApproved: true,
  avatarAsset: { select: { publicToken: true } },
  baizeDirection: true,
  publicMemberProjection: {
    select: { publicId: true, publicToken: true, membership: { select: { duty: true, center: { select: { id: true, slug: true, name: true } } } } },
  },
  organizationPositions: {
    where: { revokedAt: null },
    select: { type: true, centerId: true },
    orderBy: [{ type: 'asc' as const }, { appointedAt: 'asc' as const }, { id: 'asc' as const }],
  },
  honors: {
    where: { status: 'APPROVED' as const, publicConsent: true, deletedAt: null },
    select: { publicId: true, title: true, type: true, description: true, awardedAt: true, awardedDatePrecision: true },
    orderBy: { awardedAt: 'desc' as const },
  },
} satisfies Prisma.PersonSelect

const profileProjection = {
  id: true,
  name: true,
  studentId: true,
  grade: true,
  className: true,
  contact: true,
  bio: true,
  status: true,
  baizeDirection: true,
  avatarAssetId: true,
  avatarApproved: true,
  avatarAsset: { select: { publicToken: true } },
  publicProfileEnabled: true,
  version: true,
  membership: { select: { duty: true, version: true, center: { select: { id: true, slug: true, name: true } } } },
} as const

const managedProfileProjection = {
  ...profileProjection,
  organizationPositions: {
    where: { revokedAt: null },
    orderBy: [{ appointedAt: 'asc' }, { id: 'asc' }],
    select: { id: true, personId: true, type: true, centerId: true, projectId: true, version: true, appointedAt: true },
  },
  coreRelation: {
    select: {
      id: true,
      personId: true,
      roleTitle: true,
      sortOrder: true,
      version: true,
      retiredAt: true,
      createdAt: true,
      updatedAt: true,
    },
  },
  account: { select: { id: true, username: true, status: true, adminLevel: true, adminCenterId: true, mustChangePassword: true, version: true } },
} satisfies Prisma.PersonSelect

@Injectable()
export class MembersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly audit: AuditService,
  ) {}

  async createManagedMember(
    actor: ProvisioningActor,
    input: CreateManagedMemberDto,
    requireLiveAdminScope = false,
    auditAction = 'account.provisioned',
  ): Promise<ManagedMemberResult> {
    const requestId = actor.requestId?.trim()
    if (!requestId) {
      throw new DomainError('REQUEST_ID_REQUIRED', 'An account action requires a request ID', 400)
    }
    const normalizedInput: CreateManagedMemberDto = {
      ...input,
      baizeDirection: input.baizeDirection?.trim() === '' ? undefined : input.baizeDirection,
    }
    const passwordHash = await this.passwords.hash(INITIAL_PASSWORD)

    try {
      return await this.runWithTransactionAdmissionRetry((markTransactionStarted) =>
        this.prisma.$transaction(async (tx) => {
        markTransactionStarted()
        if (requireLiveAdminScope) {
          await this.assertLiveAdminProvisioningScope(tx, actor, normalizedInput)
        }
        const center = await this.validateProvisioningInput(tx, normalizedInput)
        const person = await tx.person.create({
          data: {
            name: normalizedInput.name,
            studentId: normalizedInput.studentId,
            grade: normalizedInput.grade,
            className: normalizedInput.className,
            status: normalizedInput.identity === 'formal-member' ? 'FORMAL_MEMBER' : 'PREPARATORY',
            baizeDirection: normalizedInput.baizeDirection,
            publicProfileEnabled: normalizedInput.identity === 'formal-member' && normalizedInput.duty === 'CORE',
          },
        })
        const account = await tx.account.create({
          data: {
            personId: person.id,
            username: normalizedInput.studentId,
            passwordHash,
            mustChangePassword: true,
          },
        })

        if (center) {
          const membership = await tx.centerMembership.create({
            data: { personId: person.id, centerId: center.id, duty: normalizedInput.duty ?? 'REGULAR', source: 'DIRECT_ENTRY' },
          })
          if (person.status === 'FORMAL_MEMBER') {
            await tx.publicMemberProjection.create({
              data: {
                personId: person.id,
                membershipId: membership.id,
                centerId: center.id,
                publishedAt: new Date(),
              },
            })
          }
          if (normalizedInput.duty === 'CORE') {
            await tx.coreMemberRelation.create({
              data: { personId: person.id, createdByAccountId: actor.id },
            })
          }
        }

        await this.audit.record(tx, {
          actorAccountId: actor.id,
          actorType: 'ACCOUNT',
          action: auditAction,
          targetType: 'person',
          targetId: person.id,
          after: {
            personId: person.id,
            accountId: account.id,
            username: account.username,
            status: person.status,
            centerId: center?.id ?? null,
            duty: center ? normalizedInput.duty ?? 'REGULAR' : null,
          },
          requestId,
        })

          return { personId: person.id, accountId: account.id, username: account.username, mustChangePassword: account.mustChangePassword }
        }),
      )
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new DomainError('ACCOUNT_ALREADY_EXISTS', 'Student ID or username already exists', 409, { studentId: 'Student ID already exists' })
      }
      throw error
    }
  }

  private async runWithTransactionAdmissionRetry<T>(operation: (markTransactionStarted: () => void) => Promise<T>): Promise<T> {
    for (let attempt = 1; attempt <= PROVISIONING_TRANSACTION_MAX_ATTEMPTS; attempt += 1) {
      let transactionStarted = false
      try {
        return await operation(() => { transactionStarted = true })
      } catch (error) {
        if (transactionStarted || !isTransactionAdmissionTimeout(error)) throw error
        if (attempt === PROVISIONING_TRANSACTION_MAX_ATTEMPTS) {
          throw new DomainError('MEMBER_PROVISIONING_BUSY', 'Member provisioning is temporarily busy. Please try again.', 503)
        }
        await delay(attempt * 50)
      }
    }
    throw new DomainError('MEMBER_PROVISIONING_BUSY', 'Member provisioning is temporarily busy. Please try again.', 503)
  }

  async createManagedMemberAsAdmin(actor: AdminMemberActor, input: CreateManagedMemberDto): Promise<ManagedMemberResult> {
    return this.createManagedMember(actor, input, true)
  }

  async createImportedPreparatoryMember(
    actor: AdminMemberActor,
    input: ImportedPreparatoryMemberInput,
  ): Promise<ManagedMemberResult> {
    return this.createManagedMember(
      actor,
      { ...input, identity: 'preparatory' },
      true,
      'member.imported',
    )
  }

  async getMyProfile(personId: string) {
    const person = await this.prisma.person.findUnique({
      where: { id: personId },
      select: profileProjection,
    })
    if (!person) throw new DomainError('MEMBER_NOT_FOUND', 'Member profile does not exist', 404)
    return profileResponse(person)
  }

  async updateMyProfile(accountId: string, personId: string, requestId: string, input: UpdateMyProfileDto) {
    return this.updateProfile({ id: accountId, requestId }, personId, input)
  }

  async updateManagedProfile(actor: AdminMemberActor, personId: string, input: UpdateManagedProfileDto) {
    return this.updateProfile(actor, personId, input, true)
  }

  async promoteManagedMemberToFormal(
    actor: AdminMemberActor,
    personId: string,
    input: PromoteManagedMemberDto,
  ) {
    const requestId = actor.requestId?.trim()
    if (!requestId) throw new DomainError('REQUEST_ID_REQUIRED', 'A member promotion requires a request ID', 400)
    if (input.confirmed !== true) throw new DomainError('CONFIRMATION_REQUIRED', 'Member promotion requires confirmation', 422)

    const person = await this.prisma.$transaction(async (tx) => {
      await this.assertLiveAdminProvisioningScope(tx, actor, { identity: 'formal-member', centerId: input.centerId })
      await tx.$queryRaw`SELECT id FROM people WHERE id = ${personId}::uuid FOR UPDATE`
      const before = await tx.person.findUnique({ where: { id: personId }, select: profileProjection })
      if (!before) throw new DomainError('MEMBER_NOT_FOUND', 'Member profile does not exist', 404)
      if (before.status !== 'PREPARATORY') {
        throw new DomainError('PREPARATORY_MEMBER_REQUIRED', 'Only a preparatory member can be promoted', 409)
      }
      if (before.version !== input.expectedVersion) {
        throw new DomainError('VERSION_CONFLICT', 'Member profile changed; refresh and retry', 409)
      }
      if (before.membership) throw new DomainError('MEMBERSHIP_ALREADY_EXISTS', 'Member already has a center membership', 409)

      const center = await this.validateProvisioningInput(tx, {
        identity: 'formal-member',
        centerId: input.centerId,
        duty: input.duty,
        baizeDirection: input.baizeDirection,
      })
      if (!center) throw new DomainError('CENTER_REQUIRED', 'A formal member must have a center', 400)

      const promoted = await tx.person.update({
        where: { id: personId },
        data: {
          status: 'FORMAL_MEMBER',
          baizeDirection: input.baizeDirection ?? null,
          ...(input.duty === 'CORE' ? { publicProfileEnabled: true } : {}),
          version: { increment: 1 },
        },
        select: { id: true, status: true, version: true },
      })
      const membership = await tx.centerMembership.create({
        data: { personId, centerId: center.id, duty: input.duty, source: 'DIRECT_ENTRY' },
      })
      await tx.publicMemberProjection.create({
        data: { personId, membershipId: membership.id, centerId: center.id, publishedAt: new Date() },
      })
      if (input.duty === 'CORE') {
        await tx.coreMemberRelation.create({ data: { personId, createdByAccountId: actor.id } })
      }
      await this.audit.record(tx, {
        actorAccountId: actor.id,
        actorType: 'ACCOUNT',
        action: 'member.promoted-to-formal',
        targetType: 'person',
        targetId: personId,
        before: { status: before.status, version: before.version, membership: null },
        after: {
          status: promoted.status,
          version: promoted.version,
          centerId: center.id,
          duty: input.duty,
          membershipVersion: membership.version,
        },
        requestId,
      })
      return tx.person.findUniqueOrThrow({ where: { id: personId }, select: managedProfileProjection })
    })

    return managedProfileResponse(person)
  }

  private async updateProfile(
    actor: ProvisioningActor,
    personId: string,
    input: ProfileUpdateInput,
    enforceAdminScope = false,
  ) {
    const requestId = actor.requestId?.trim()
    if (!requestId) throw new DomainError('REQUEST_ID_REQUIRED', 'A profile mutation requires a request ID', 400)
    const person = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM people WHERE id = ${personId}::uuid FOR UPDATE`
      const before = await tx.person.findUnique({
        where: { id: personId },
        select: {
          ...profileProjection,
          membership: { select: { centerId: true, endedAt: true } },
        },
      })
      if (!before) throw new DomainError('MEMBER_NOT_FOUND', 'Member profile does not exist', 404)
      if (enforceAdminScope) await this.assertLiveProfileAdminScope(tx, actor, before)
      if (before.version !== input.expectedVersion) {
        throw new DomainError('VERSION_CONFLICT', 'Member profile changed; refresh and retry', 409)
      }
      const biography = input.biography !== undefined ? input.biography : input.bio
      const avatarUpdate = !enforceAdminScope && input.avatarAssetId !== undefined
        ? await this.validateMemberAvatarAsset(tx, actor.id, personId, input.avatarAssetId, before)
        : undefined
      const updated = await tx.person.update({
        where: { id: personId },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.grade !== undefined ? { grade: input.grade } : {}),
          ...(input.className !== undefined ? { className: input.className } : {}),
          ...(input.contact !== undefined ? { contact: input.contact } : {}),
          ...(biography !== undefined ? { bio: biography } : {}),
          ...(!enforceAdminScope && input.publicProfileEnabled !== undefined
            ? { publicProfileEnabled: input.publicProfileEnabled }
            : {}),
          ...(avatarUpdate ?? {}),
          version: { increment: 1 },
        },
        select: profileProjection,
      })
      await this.audit.record(tx, {
        actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'member.profile.updated', targetType: 'person', targetId: personId,
        before: profileAudit(before), after: profileAudit(updated), requestId,
      })
      return updated
    })
    return profileResponse(person)
  }

  async removeMyAvatar(accountId: string, personId: string, requestId: string) {
    const normalizedRequestId = requestId?.trim()
    if (!normalizedRequestId) throw new DomainError('REQUEST_ID_REQUIRED', 'A profile mutation requires a request ID', 400)
    const person = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM people WHERE id = ${personId}::uuid FOR UPDATE`
      const before = await tx.person.findUnique({ where: { id: personId }, select: profileProjection })
      if (!before) throw new DomainError('MEMBER_NOT_FOUND', 'Member profile does not exist', 404)
      const account = await tx.account.findUnique({ where: { id: accountId }, select: { personId: true, status: true, adminLevel: true, mustChangePassword: true } })
      if (!account || account.personId !== personId || account.status !== 'ENABLED' || !['MEMBER', 'ADMIN', 'OWNER'].includes(account.adminLevel) || account.mustChangePassword) {
        throw new DomainError('FORBIDDEN', 'Member avatar permission is required', 403)
      }
      if (!before.avatarAssetId && !before.avatarApproved) return before
      const updated = await tx.person.update({
        where: { id: personId },
        data: { avatarAssetId: null, avatarApproved: false, version: { increment: 1 } },
        select: profileProjection,
      })
      await this.audit.record(tx, {
        actorAccountId: accountId, actorType: 'ACCOUNT', action: 'member.avatar.removed', targetType: 'person', targetId: personId,
        before: profileAudit(before), after: profileAudit(updated), requestId: normalizedRequestId,
      })
      return updated
    })
    return profileResponse(person)
  }

  private async validateMemberAvatarAsset(
    tx: Prisma.TransactionClient,
    accountId: string,
    personId: string,
    avatarAssetId: string | null,
    person: {
      status: string
      membership: { centerId: string; endedAt: Date | null } | null
    },
  ) {
    if (avatarAssetId === null) return { avatarAssetId: null, avatarApproved: false }
    const asset = await tx.mediaAsset.findFirst({
      where: {
        id: avatarAssetId,
        purpose: null,
        kind: 'IMAGE',
        status: 'READY',
        upload: { is: { createdByAccountId: accountId, kind: 'IMAGE', status: 'READY' } },
      },
      select: { id: true, centerId: true },
    })
    if (!asset) throw new DomainError('AVATAR_ASSET_NOT_FOUND', 'Avatar upload not found', 404)
    if (person.status === 'FORMAL_MEMBER' && person.membership && !person.membership.endedAt && person.membership.centerId !== asset.centerId) {
      throw new DomainError('AVATAR_CENTER_MISMATCH', 'Avatar upload does not belong to the member center', 422)
    }
    return { avatarAssetId: asset.id, avatarApproved: person.status === 'FORMAL_MEMBER' }
  }

  async listPublicMembers() {
    const people = await this.prisma.person.findMany({ where: publicMemberWhere, select: memberProjection, orderBy: { createdAt: 'asc' } })
    return { items: people.map(publicMember) }
  }

  async getPublicMember(publicId: string) {
    const identifier = publicId.trim()
    const person = await this.prisma.person.findFirst({
      where: {
        ...publicMemberWhere,
        publicMemberProjection: {
          is: {
            ...(UUID_PATTERN.test(identifier)
              ? { OR: [{ publicToken: identifier }, { publicId: identifier }] }
              : { publicToken: identifier }),
            membership: { is: { endedAt: null, center: { is: { active: true } } } },
          },
        },
      },
      select: memberProjection,
    })
    if (!person) throw new DomainError('PUBLIC_MEMBER_NOT_FOUND', 'Public member does not exist', 404)
    return publicMember(person)
  }

  async listPublicCoreMembers() {
    const people = await this.prisma.person.findMany({
      where: {
        ...publicMemberWhere,
        membership: { is: { endedAt: null, duty: 'CORE', center: { is: { active: true } } } },
      },
      select: memberProjection,
      orderBy: { createdAt: 'asc' },
    })
    return {
      items: people.map(publicMember),
    }
  }

  async listManagedMembers(actor: Omit<AdminMemberActor, 'requestId'>) {
    this.assertAdminScope(actor)
    const people = await this.prisma.person.findMany({
      where: actor.adminLevel === 'OWNER'
        ? {}
        : { status: 'FORMAL_MEMBER', membership: { is: { centerId: actor.adminCenterId!, endedAt: null } } },
      select: managedProfileProjection,
      orderBy: { createdAt: 'asc' },
    })
    return {
      items: people.map(managedProfileResponse),
    }
  }

  private async assertLiveProfileAdminScope(
    tx: Prisma.TransactionClient,
    actor: ProvisioningActor,
    target: { status: string; membership: { centerId: string; endedAt: Date | null } | null },
  ): Promise<void> {
    await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${actor.id}::uuid FOR UPDATE`
    const currentActor = await tx.account.findUnique({
      where: { id: actor.id },
      select: { status: true, adminLevel: true, adminCenterId: true },
    })
    if (!currentActor || currentActor.status !== 'ENABLED' || currentActor.adminLevel !== 'OWNER') {
      throw new DomainError('OWNER_PERMISSION_REQUIRED', 'Owner permission is required', 403)
    }
  }

  private assertAdminProvisioningScope(
    actor: AdminMemberActor,
    input: Pick<CreateManagedMemberDto, 'identity' | 'centerId'>,
  ): void {
    this.assertAdminScope(actor)
    if (actor.adminLevel === 'OWNER') return
    if (input.identity !== 'formal-member' || input.centerId !== actor.adminCenterId) {
      throw new DomainError('CENTER_SCOPE_FORBIDDEN', 'Administrator may only provision formal members in the assigned center', 403)
    }
  }

  private async assertLiveAdminProvisioningScope(
    tx: Prisma.TransactionClient,
    actor: ProvisioningActor,
    input: Pick<CreateManagedMemberDto, 'identity' | 'centerId'>,
  ): Promise<void> {
    await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${actor.id}::uuid FOR UPDATE`
    const currentActor = await tx.account.findUnique({
      where: { id: actor.id },
      select: { id: true, status: true, adminLevel: true, adminCenterId: true },
    })
    if (!currentActor || currentActor.status !== 'ENABLED' || currentActor.adminLevel !== 'OWNER') {
      throw new DomainError('OWNER_PERMISSION_REQUIRED', 'Owner permission is required', 403)
    }
  }

  private assertAdminScope(actor: Omit<AdminMemberActor, 'requestId'>): void {
    if (actor.adminLevel === 'OWNER') return
    if (actor.adminLevel !== 'ADMIN' || !actor.adminCenterId) {
      throw new DomainError('ADMIN_CENTER_SCOPE_REQUIRED', 'Administrator must have an assigned center', 403)
    }
  }

  private async validateProvisioningInput(
    tx: Prisma.TransactionClient,
    input: Pick<CreateManagedMemberDto, 'identity' | 'centerId' | 'duty' | 'baizeDirection'>,
  ) {
    if (input.identity === 'preparatory') {
      if (input.centerId || input.duty) {
        throw new DomainError('CENTER_NOT_ALLOWED_FOR_PREPARATORY', 'Preparatory members cannot have a center membership', 422)
      }
      if (input.baizeDirection) {
        throw new DomainError('BAIZE_DIRECTION_NOT_ALLOWED', 'Preparatory members cannot have a Baize direction', 422)
      }
      return null
    }

    if (!input.centerId) {
      throw new DomainError('CENTER_REQUIRED', 'A formal member must have a center', 400)
    }
    const center = await tx.center.findUnique({ where: { id: input.centerId } })
    if (!center) {
      throw new DomainError('CENTER_NOT_FOUND', 'Center does not exist', 404)
    }
    if (!center.active) {
      throw new DomainError('CENTER_INACTIVE', 'Center is inactive', 422)
    }

    const isBaize = center.slug === 'baize-development'
    if (!isBaize && input.baizeDirection) {
      throw new DomainError('BAIZE_DIRECTION_NOT_ALLOWED', 'Only Baize members can have a Baize direction', 422)
    }
    if (isBaize && !input.baizeDirection) {
      throw new DomainError('BAIZE_DIRECTION_REQUIRED', 'Baize members must choose a direction', 422)
    }
    if (isBaize && input.baizeDirection && !BAIZE_DIRECTIONS.has(input.baizeDirection)) {
      throw new DomainError('BAIZE_DIRECTION_INVALID', 'Baize direction is invalid', 422)
    }
    return center
  }
}

type ProfileUpdateInput = UpdateManagedProfileDto & Pick<
  UpdateMyProfileDto,
  'publicProfileEnabled' | 'avatarAssetId'
>

const profileResponse = <T extends {
  bio: string | null
  avatarAssetId: string | null
  avatarApproved: boolean
  avatarAsset: { publicToken: string } | null
}>(person: T) => {
  const { bio, avatarAssetId, avatarApproved, avatarAsset, ...profile } = person
  return {
    ...profile,
    bio,
    biography: bio,
    avatar: safeAvatar(person.avatarAsset, avatarApproved),
  }
}

const managedProfileResponse = <T extends {
  bio: string | null
  avatarAssetId: string | null
  avatarApproved: boolean
  avatarAsset: { publicToken: string } | null
  coreRelation: unknown
  organizationPositions: Array<unknown>
}>(person: T) => {
  const { coreRelation, organizationPositions, ...profile } = person
  return { ...profileResponse(profile), coreMember: coreRelation, positions: organizationPositions }
}

const profileAudit = (person: {
  name: string
  grade: string
  className: string
  contact: string | null
  bio: string | null
  avatarAssetId: string | null
  avatarApproved: boolean
  avatarAsset: { publicToken: string } | null
  publicProfileEnabled: boolean
  version: number
}) => ({
  name: person.name,
  grade: person.grade,
  className: person.className,
  contact: person.contact,
  bio: person.bio,
  biography: person.bio,
  avatar: safeAvatar(person.avatarAsset, person.avatarApproved),
  publicProfileEnabled: person.publicProfileEnabled,
  version: person.version,
})

const isTransactionAdmissionTimeout = (error: unknown): boolean => {
  if (typeof error !== 'object' || error === null) return false
  const candidate = error as { code?: unknown; meta?: { error?: unknown } }
  return candidate.code === 'P2028'
    && candidate.meta?.error === 'Unable to start a transaction in the given time.'
}

const delay = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds))

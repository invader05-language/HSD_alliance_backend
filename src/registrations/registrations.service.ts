import { Injectable } from '@nestjs/common'
import { ActivityRegistrationStatus, Prisma } from '@prisma/client'
import { AuditService } from '../audit/audit.service'
import { requireLiveAdmin, requireLiveAdminScope } from '../auth/live-admin'
import { DomainError } from '../common/errors/domain-error'
import { PrismaService } from '../prisma/prisma.service'
import type { CreateRegistrationDto, DecideRegistrationDto, RegistrationCommandDto } from './dto/registration.dto'
import type { ListMemberActivityRegistrationsDto } from './dto/list-member-activity-registrations.dto'

interface Actor { id: string; requestId: string }

@Injectable()
export class RegistrationsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  register(actor: Actor, slug: string, input: CreateRegistrationDto) {
    return this.withDuplicateConflict(() => this.prisma.$transaction(async (tx) => {
      if (input.expectedVersion !== 0) throw this.versionConflict()
      const activity = await tx.activity.findFirst({ where: { slug, status: 'PUBLISHED', registrationOpen: true }, include: { publishedRevision: true } })
      if (!activity?.publishedRevision || activity.publishedRevision.registrationEndAt <= new Date()) throw new DomainError('ACTIVITY_REGISTRATION_CLOSED', 'Activity registration is closed', 409)
      const registration = await tx.activityRegistration.create({ data: { activityId: activity.id, accountId: actor.id } })
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'activity.registration.created', targetType: 'ActivityRegistration', targetId: registration.id, after: { activityId: activity.id, status: registration.status, version: registration.version }, requestId: actor.requestId })
      return this.response(registration)
    }))
  }

  cancel(actor: Actor, registrationId: string, input: RegistrationCommandDto) {
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, registrationId)
      const registration = await tx.activityRegistration.findFirst({ where: { id: registrationId, accountId: actor.id } })
      if (!registration) throw new DomainError('ACTIVITY_REGISTRATION_NOT_FOUND', 'Registration not found', 404)
      if (registration.version !== input.expectedVersion) throw this.versionConflict()
      if (registration.status === ActivityRegistrationStatus.CANCELLED) throw new DomainError('ACTIVITY_REGISTRATION_CANCELLED', 'Registration is already cancelled', 409)
      const changed = await tx.activityRegistration.update({ where: { id: registration.id }, data: { status: 'CANCELLED', cancelledAt: new Date(), version: { increment: 1 } } })
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'activity.registration.cancelled', targetType: 'ActivityRegistration', targetId: registration.id, before: { status: registration.status, version: registration.version }, after: { status: changed.status, version: changed.version }, requestId: actor.requestId })
      return this.response(changed)
    })
  }

  decide(actor: Actor, registrationId: string, input: DecideRegistrationDto) {
    return this.prisma.$transaction(async (tx) => {
      const currentActor = await requireLiveAdmin(tx, actor.id)
      await this.lock(tx, registrationId)
      const registration = await tx.activityRegistration.findUnique({ where: { id: registrationId }, include: { activity: true } })
      if (!registration) throw new DomainError('ACTIVITY_REGISTRATION_NOT_FOUND', 'Registration not found', 404)
      requireLiveAdminScope(currentActor, registration.activity.centerId, () => this.scopeError())
      if (registration.version !== input.expectedVersion) throw this.versionConflict()
      if (registration.status === ActivityRegistrationStatus.CANCELLED) throw new DomainError('ACTIVITY_REGISTRATION_CANCELLED', 'Cancelled registration cannot be decided', 409)
      const status = input.status === 'accepted' ? ActivityRegistrationStatus.ACCEPTED : ActivityRegistrationStatus.REJECTED
      const changed = await tx.activityRegistration.update({ where: { id: registration.id }, data: { status, decisionReason: input.reason.trim(), decidedByAccountId: actor.id, decidedAt: new Date(), version: { increment: 1 } } })
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'activity.registration.decided', targetType: 'ActivityRegistration', targetId: registration.id, reason: input.reason.trim(), before: { status: registration.status, version: registration.version }, after: { status: changed.status, version: changed.version }, requestId: actor.requestId })
      return this.response(changed)
    })
  }

  async mine(actorId: string, slug: string) {
    const registration = await this.prisma.activityRegistration.findFirst({ where: { accountId: actorId, activity: { slug } } })
    if (!registration) throw new DomainError('ACTIVITY_REGISTRATION_NOT_FOUND', 'Registration not found', 404)
    return this.response(registration)
  }

  async listMine(actorId: string, query: ListMemberActivityRegistrationsDto) {
    const where: Prisma.ActivityRegistrationWhereInput = {
      accountId: actorId,
      ...(query.status ? { status: query.status.toUpperCase() as ActivityRegistrationStatus } : {}),
    }
    const [total, registrations] = await this.prisma.$transaction([
      this.prisma.activityRegistration.count({ where }),
      this.prisma.activityRegistration.findMany({
        where,
        include: { activity: { include: { publishedRevision: true } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
    ])
    return {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: Math.ceil(total / query.pageSize),
      items: registrations.map((registration) => this.memberResponse(registration)),
    }
  }

  async listForAdmin(actorId: string, activityId: string) {
    return this.prisma.$transaction(async (tx) => {
      const actor = await requireLiveAdmin(tx, actorId)
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "activities" WHERE "id" = ${activityId}::uuid FOR UPDATE`)
      const activity = await tx.activity.findUnique({ where: { id: activityId } })
      if (!activity) throw new DomainError('ACTIVITY_NOT_FOUND', 'Activity not found', 404)
      requireLiveAdminScope(actor, activity.centerId, () => this.scopeError())
      const registrations = await tx.activityRegistration.findMany({ where: { activityId }, include: { account: { include: { person: true } } }, orderBy: { createdAt: 'asc' } })
      return { items: registrations.map((item) => ({ ...this.response(item), memberName: item.account.person.name })) }
    })
  }

  private response(registration: any) { return { id: registration.id, activityId: registration.activityId, status: registration.status.toLowerCase(), version: registration.version, createdAt: registration.createdAt.toISOString(), updatedAt: registration.updatedAt.toISOString(), decidedAt: registration.decidedAt?.toISOString() ?? null, cancelledAt: registration.cancelledAt?.toISOString() ?? null, decisionReason: registration.decisionReason ?? null } }
  private memberResponse(registration: any) {
    const activity = registration.activity
    const revision = activity.publishedRevision
    const snapshot = this.objectSnapshot(revision?.publicSnapshot)
    return {
      id: registration.id,
      activityId: registration.activityId,
      status: registration.status.toLowerCase(),
      version: registration.version,
      createdAt: registration.createdAt.toISOString(),
      updatedAt: registration.updatedAt.toISOString(),
      decidedAt: registration.decidedAt?.toISOString() ?? null,
      cancelledAt: registration.cancelledAt?.toISOString() ?? null,
      activity: {
        slug: activity.slug,
        title: this.stringValue(snapshot?.title, revision?.title),
        type: this.stringValue(snapshot?.type, revision?.type),
        date: this.stringValue(snapshot?.date, revision?.date),
        time: this.stringValue(snapshot?.time, revision?.time),
        location: this.stringValue(snapshot?.location, revision?.location),
        summary: this.stringValue(snapshot?.summary, revision?.summary),
        registrationEndAt: revision?.registrationEndAt?.toISOString() ?? null,
        publishedAt: activity.publishedAt?.toISOString() ?? null,
        cover: this.objectSnapshot(snapshot?.cover),
        available: activity.status === 'PUBLISHED' && Boolean(revision?.publicSnapshot),
      },
    }
  }
  private objectSnapshot(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
  }
  private stringValue(...values: unknown[]) {
    return values.find((value): value is string => typeof value === 'string') ?? ''
  }
  private async withDuplicateConflict<T>(operation: () => Promise<T>): Promise<T> { try { return await operation() } catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new DomainError('ACTIVITY_REGISTRATION_DUPLICATE', 'Member is already registered for this activity', 409); throw error } }
  private lock(tx: Prisma.TransactionClient, id: string) { return tx.$queryRaw(Prisma.sql`SELECT "id" FROM "activity_registrations" WHERE "id" = ${id}::uuid FOR UPDATE`) }
  private scopeError() { return new DomainError('ACTIVITY_CENTER_SCOPE_REQUIRED', 'Activity is outside the administrator center scope', 403) }
  private versionConflict() { return new DomainError('ACTIVITY_REGISTRATION_VERSION_CONFLICT', 'Registration changed; refresh and retry', 409) }
}

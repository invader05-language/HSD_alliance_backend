import { Injectable } from '@nestjs/common'
import { ActivityRegistrationStatus, Prisma } from '@prisma/client'
import { AuditService } from '../audit/audit.service'
import { requireLiveAdmin, requireLiveAdminScope } from '../auth/live-admin'
import { DomainError } from '../common/errors/domain-error'
import { PrismaService } from '../prisma/prisma.service'
import type { CreateRegistrationDto, DecideRegistrationDto, RegistrationCommandDto } from './dto/registration.dto'
import type { ListMemberActivityRegistrationsDto } from './dto/list-member-activity-registrations.dto'
import type { ListActivityRegistrationsDto } from './dto/list-activity-registrations.dto'
import { isActivityRegistrationOpen } from '../activities/activity-registration'
import { RegistrationTemplateService } from './registration-template.service'
import { validateRegistrationAnswers, type RegistrationAnswers } from './registration-template'

interface Actor { id: string; requestId: string }

@Injectable()
export class RegistrationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly templates: RegistrationTemplateService,
  ) {}

  register(actor: Actor, slug: string, input: CreateRegistrationDto) {
    return this.withDuplicateConflict(() => this.prisma.$transaction(async (tx) => {
      if (input.expectedVersion !== 0) throw this.versionConflict()
      const activity = await tx.activity.findFirst({ where: { slug, status: 'PUBLISHED', registrationOpen: true }, include: { publishedRevision: true, registrationTemplateRevision: true } })
      if (!activity || !isActivityRegistrationOpen(activity, new Date())) throw new DomainError('ACTIVITY_REGISTRATION_CLOSED', 'Activity registration is closed', 409)
      const revisionId = activity.registrationTemplateRevision?.id
      if (!revisionId) throw new DomainError('ACTIVITY_REGISTRATION_TEMPLATE_UNAVAILABLE', 'Registration template is not available', 409)
      if (input.templateRevisionId && input.templateRevisionId !== revisionId) throw new DomainError('ACTIVITY_REGISTRATION_TEMPLATE_CHANGED', 'Registration form changed; refresh and retry', 409)
      const revision = await this.templates.getRevision(tx, revisionId)
      const answers = (input.answers ?? {}) as RegistrationAnswers
      validateRegistrationAnswers(revision.fields, answers)
      const account = await tx.account.findUnique({ where: { id: actor.id }, include: { person: true } })
      if (!account) throw new DomainError('FORBIDDEN', 'Account not found', 403)
      const existing = await tx.activityRegistration.findUnique({ where: { activityId_accountId: { activityId: activity.id, accountId: actor.id } } })
      let registration
      if (existing) {
        if (existing.status !== ActivityRegistrationStatus.CANCELLED) throw new DomainError('ACTIVITY_REGISTRATION_DUPLICATE', 'Member is already registered for this activity', 409)
        registration = await tx.activityRegistration.update({
          where: { id: existing.id },
          data: {
            status: ActivityRegistrationStatus.REGISTERED,
            templateRevisionId: revisionId,
            answers: answers as Prisma.InputJsonValue,
            memberNameSnapshot: account.person.name,
            studentIdSnapshot: account.person.studentId,
            cancelledAt: null,
            decisionReason: null,
            decidedAt: null,
            decidedByAccountId: null,
            version: { increment: 1 },
          },
        })
      } else {
        registration = await tx.activityRegistration.create({ data: { activityId: activity.id, accountId: actor.id, templateRevisionId: revisionId, answers: answers as Prisma.InputJsonValue, memberNameSnapshot: account.person.name, studentIdSnapshot: account.person.studentId } })
      }
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: existing ? 'activity.registration.reactivated' : 'activity.registration.created', targetType: 'ActivityRegistration', targetId: registration.id, after: { activityId: activity.id, status: registration.status, version: registration.version, templateRevisionId: revisionId }, requestId: actor.requestId })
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
    const registration = await this.prisma.activityRegistration.findFirst({ where: { accountId: actorId, activity: { slug } }, include: { templateRevision: true } })
    if (!registration) throw new DomainError('ACTIVITY_REGISTRATION_NOT_FOUND', 'Registration not found', 404)
    return this.response(registration)
  }

  async listMine(actorId: string, query: ListMemberActivityRegistrationsDto) {
    const where: Prisma.ActivityRegistrationWhereInput = { accountId: actorId, ...(query.status ? { status: query.status.toUpperCase() as ActivityRegistrationStatus } : {}) }
    const [total, registrations] = await this.prisma.$transaction([
      this.prisma.activityRegistration.count({ where }),
      this.prisma.activityRegistration.findMany({ where, include: { activity: { include: { publishedRevision: true } }, templateRevision: true }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (query.page - 1) * query.pageSize, take: query.pageSize }),
    ])
    return { page: query.page, pageSize: query.pageSize, total, totalPages: Math.ceil(total / query.pageSize), items: registrations.map((registration) => this.memberResponse(registration)) }
  }

  async listForAdmin(actorId: string, activityId: string, query: ListActivityRegistrationsDto = { page: 1, pageSize: 500 }) {
    return this.prisma.$transaction(async (tx) => {
      const actor = await requireLiveAdmin(tx, actorId)
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "activities" WHERE "id" = ${activityId}::uuid FOR UPDATE`)
      const activity = await tx.activity.findUnique({ where: { id: activityId } })
      if (!activity) throw new DomainError('ACTIVITY_NOT_FOUND', 'Activity not found', 404)
      requireLiveAdminScope(actor, activity.centerId, () => this.scopeError())
      const page = query.page ?? 1
      const pageSize = query.pageSize ?? 100
      const search = query.search?.trim()
      const where: Prisma.ActivityRegistrationWhereInput = {
        activityId,
        ...(query.status ? { status: query.status.toUpperCase() as ActivityRegistrationStatus } : {}),
        ...(search ? {
          OR: [
            { memberNameSnapshot: { contains: search, mode: 'insensitive' } },
            { studentIdSnapshot: { contains: search, mode: 'insensitive' } },
            { account: { is: { person: { is: { name: { contains: search, mode: 'insensitive' } } } } } },
            { account: { is: { person: { is: { studentId: { contains: search, mode: 'insensitive' } } } } } },
          ],
        } : {}),
      }
      const [total, registrations] = await Promise.all([
        tx.activityRegistration.count({ where }),
        tx.activityRegistration.findMany({ where, include: { account: { include: { person: true } }, templateRevision: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], skip: (page - 1) * pageSize, take: pageSize }),
      ])
      return { page, pageSize, total, totalPages: Math.ceil(total / pageSize), items: registrations.map((item) => ({ ...this.response(item), memberName: item.memberNameSnapshot || item.account.person.name, studentId: item.studentIdSnapshot || item.account.person.studentId, answers: item.answers, templateRevisionId: item.templateRevisionId })) }
    })
  }

  async listAllForAdmin(actorId: string, query: ListActivityRegistrationsDto = { page: 1, pageSize: 100 } as ListActivityRegistrationsDto) {
    return this.prisma.$transaction(async (tx) => {
      const actor = await requireLiveAdmin(tx, actorId)
      const page = query.page ?? 1
      const pageSize = query.pageSize ?? 100
      const search = query.search?.trim()
      if (query.activityId) {
        const activity = await tx.activity.findUnique({ where: { id: query.activityId }, select: { centerId: true } })
        if (!activity) throw new DomainError('ACTIVITY_NOT_FOUND', 'Activity not found', 404)
        requireLiveAdminScope(actor, activity.centerId, () => this.scopeError())
      }
      const where: Prisma.ActivityRegistrationWhereInput = {
        ...(query.activityId ? { activityId: query.activityId } : {}),
        ...(actor.adminLevel === 'OWNER' ? {} : { activity: { is: { centerId: actor.adminCenterId! } } }),
        ...(query.status ? { status: query.status.toUpperCase() as ActivityRegistrationStatus } : {}),
        ...(search ? {
          OR: [
            { memberNameSnapshot: { contains: search, mode: 'insensitive' } },
            { studentIdSnapshot: { contains: search, mode: 'insensitive' } },
            { account: { is: { person: { is: { name: { contains: search, mode: 'insensitive' } } } } } },
            { account: { is: { person: { is: { studentId: { contains: search, mode: 'insensitive' } } } } } },
          ],
        } : {}),
      }
      const [total, registrations] = await Promise.all([
        tx.activityRegistration.count({ where }),
        tx.activityRegistration.findMany({ where, include: { account: { include: { person: true } }, templateRevision: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], skip: (page - 1) * pageSize, take: pageSize }),
      ])
      return { page, pageSize, total, totalPages: Math.ceil(total / pageSize), items: registrations.map((item) => ({ ...this.response(item), memberName: item.memberNameSnapshot || item.account.person.name, studentId: item.studentIdSnapshot || item.account.person.studentId, answers: item.answers, templateRevisionId: item.templateRevisionId })) }
    })
  }

  async detailForAdmin(actorId: string, registrationId: string) {
    return this.prisma.$transaction(async (tx) => {
      const actor = await requireLiveAdmin(tx, actorId)
      const registration = await tx.activityRegistration.findUnique({ where: { id: registrationId }, include: { activity: true, account: { include: { person: true } }, templateRevision: true } })
      if (!registration) throw new DomainError('ACTIVITY_REGISTRATION_NOT_FOUND', 'Registration not found', 404)
      requireLiveAdminScope(actor, registration.activity.centerId, () => this.scopeError())
      return { ...this.response(registration), memberName: registration.memberNameSnapshot || registration.account.person.name, studentId: registration.studentIdSnapshot || registration.account.person.studentId, answers: registration.answers, templateRevisionId: registration.templateRevisionId }
    })
  }

  async exportForAdmin(actorId: string, activityId: string, query: ListActivityRegistrationsDto = { page: 1, pageSize: 100 } as ListActivityRegistrationsDto, requestId = 'registration-export') {
    return this.prisma.$transaction(async (tx) => {
      const actor = await requireLiveAdmin(tx, actorId)
      const activity = await tx.activity.findUnique({ where: { id: activityId }, include: { workingRevision: true, registrationTemplateRevision: true } })
      if (!activity) throw new DomainError('ACTIVITY_NOT_FOUND', 'Activity not found', 404)
      requireLiveAdminScope(actor, activity.centerId, () => this.scopeError())
      const search = query.search?.trim()
      const where: Prisma.ActivityRegistrationWhereInput = {
        activityId,
        ...(query.status ? { status: query.status.toUpperCase() as ActivityRegistrationStatus } : {}),
        ...(search ? {
          OR: [
            { memberNameSnapshot: { contains: search, mode: 'insensitive' } },
            { studentIdSnapshot: { contains: search, mode: 'insensitive' } },
            { account: { is: { person: { is: { name: { contains: search, mode: 'insensitive' } } } } } },
            { account: { is: { person: { is: { studentId: { contains: search, mode: 'insensitive' } } } } } },
          ],
        } : {}),
      }
      const registrations = await tx.activityRegistration.findMany({ where, include: { account: { include: { person: true } } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
      const fields = activity.registrationTemplateRevision ? this.templates.getRevision(tx, activity.registrationTemplateRevision.id) : null
      const revision = fields ? await fields : null
      await this.audit.record(tx, {
        actorAccountId: actorId,
        actorType: 'ACCOUNT',
        action: 'activity.registration.exported',
        targetType: 'Activity',
        targetId: activity.id,
        after: {
          centerId: activity.centerId,
          registrationExported: true,
          matchedRegistrationCount: registrations.length,
          ...(query.status ? { statusFilter: query.status } : {}),
          searchApplied: Boolean(search),
        },
        requestId,
      })
      return { title: activity.workingRevision?.title ?? activity.slug, fields: revision?.fields ?? [], items: registrations.map((item) => ({ name: item.memberNameSnapshot || item.account.person.name, studentId: item.studentIdSnapshot || item.account.person.studentId, status: item.status.toLowerCase(), registeredAt: item.createdAt.toISOString(), answers: item.answers ?? {} })) }
    })
  }

  private response(registration: any) {
    return {
      id: registration.id,
      activityId: registration.activityId,
      status: registration.status.toLowerCase(),
      version: registration.version,
      createdAt: registration.createdAt.toISOString(),
      updatedAt: registration.updatedAt.toISOString(),
      decidedAt: registration.decidedAt?.toISOString() ?? null,
      cancelledAt: registration.cancelledAt?.toISOString() ?? null,
      decisionReason: registration.decisionReason ?? null,
      templateRevisionId: registration.templateRevisionId,
      answers: registration.answers ?? {},
      memberName: registration.memberNameSnapshot ?? undefined,
      studentId: registration.studentIdSnapshot ?? undefined,
    }
  }

  private memberResponse(registration: any) {
    const activity = registration.activity
    const revision = activity.publishedRevision
    const snapshot = this.objectSnapshot(revision?.publicSnapshot)
    const { decisionReason: _decisionReason, memberName: _memberName, studentId: _studentId, ...memberRegistration } = this.response(registration)
    return {
      ...memberRegistration,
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

  private objectSnapshot(value: unknown): Record<string, unknown> | null { return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null }
  private stringValue(...values: unknown[]) { return values.find((value): value is string => typeof value === 'string') ?? '' }
  private async withDuplicateConflict<T>(operation: () => Promise<T>): Promise<T> { try { return await operation() } catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new DomainError('ACTIVITY_REGISTRATION_DUPLICATE', 'Member is already registered for this activity', 409); throw error } }
  private lock(tx: Prisma.TransactionClient, id: string) { return tx.$queryRaw(Prisma.sql`SELECT "id" FROM "activity_registrations" WHERE "id" = ${id}::uuid FOR UPDATE`) }
  private scopeError() { return new DomainError('ACTIVITY_CENTER_SCOPE_REQUIRED', 'Activity is outside the administrator center scope', 403) }
  private versionConflict() { return new DomainError('ACTIVITY_REGISTRATION_VERSION_CONFLICT', 'Registration changed; refresh and retry', 409) }
}

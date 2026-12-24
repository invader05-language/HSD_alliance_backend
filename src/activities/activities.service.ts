import { Injectable } from '@nestjs/common'
import { AdminLevel, MediaOwnerType, Prisma } from '@prisma/client'
import { AuditService } from '../audit/audit.service'
import { requireLiveAdmin, requireLiveAdminScope } from '../auth/live-admin'
import { DomainError } from '../common/errors/domain-error'
import { MediaService } from '../media/media.service'
import { OutboxService } from '../outbox/outbox.service'
import { PrismaService } from '../prisma/prisma.service'
import type { ActivityCommandDto, ActivityOfflineDto, CreateActivityDto, UpdateActivityDto } from './dto/activity.dto'
import type { ListPublicDto } from '../common/dto/list-public.dto'
import { isActivityRegistrationOpen } from './activity-registration'
import { isValidActivityTime } from './activity-time'
import { RegistrationTemplateService } from '../registrations/registration-template.service'

interface Actor { id: string; requestId: string }

@Injectable()
export class ActivitiesService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly media: MediaService, private readonly outbox: OutboxService, private readonly templates: RegistrationTemplateService) {}

  create(actor: Actor, input: CreateActivityDto) {
    return this.withSlugConflict(() => this.prisma.$transaction(async (tx) => {
      if (input.expectedVersion !== 0) throw this.versionConflict()
      requireLiveAdminScope(await requireLiveAdmin(tx, actor.id), input.centerId, () => this.scopeError())
      const activity = await tx.activity.create({ data: { centerId: input.centerId, slug: input.slug, createdByAccountId: actor.id } })
      const revision = await tx.activityRevision.create({ data: { activityId: activity.id, revisionNumber: 1, createdByAccountId: actor.id, ...this.revisionData(input) } })
      const changed = await tx.activity.update({ where: { id: activity.id }, data: { workingRevisionId: revision.id }, include: { workingRevision: true, publishedRevision: true } })
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'activity.draft.created', targetType: 'Activity', targetId: activity.id, after: { centerId: activity.centerId, slug: activity.slug, version: activity.version }, requestId: actor.requestId })
      return this.adminResponse(tx, changed)
    }))
  }

  update(actor: Actor, activityId: string, input: UpdateActivityDto) {
    return this.withSlugConflict(() => this.prisma.$transaction(async (tx) => {
      const currentActor = await requireLiveAdmin(tx, actor.id)
      await this.lock(tx, activityId)
      const activity = await tx.activity.findUnique({ where: { id: activityId }, include: { workingRevision: true } })
      if (!activity?.workingRevision) throw new DomainError('ACTIVITY_NOT_FOUND', 'Activity not found', 404)
      requireLiveAdminScope(currentActor, activity.centerId, () => this.scopeError())
      if (activity.version !== input.expectedVersion) throw this.versionConflict()
      if (input.centerId && input.centerId !== activity.centerId) throw this.scopeError()
      if (input.slug && input.slug !== activity.slug) {
        if (activity.publishedRevisionId) throw new DomainError('ACTIVITY_SLUG_IMMUTABLE', 'Activity slug is immutable after first publication', 409)
        if (await tx.activity.findUnique({ where: { slug: input.slug } })) throw new DomainError('ACTIVITY_SLUG_CONFLICT', 'Activity slug already exists', 409)
      }
      const revision = await tx.activityRevision.create({ data: { activityId, revisionNumber: activity.workingRevision.revisionNumber + 1, createdByAccountId: actor.id, ...this.revisionData({ ...activity.workingRevision, ...input } as unknown as CreateActivityDto) } })
      const changed = await tx.activity.update({ where: { id: activityId }, data: { slug: input.slug ?? activity.slug, workingRevisionId: revision.id, version: { increment: 1 } }, include: { workingRevision: true, publishedRevision: true } })
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'activity.draft.updated', targetType: 'Activity', targetId: activityId, before: { version: activity.version }, after: { version: changed.version }, requestId: actor.requestId })
      return this.adminResponse(tx, changed)
    }))
  }

  publish(actor: Actor, activityId: string, input: ActivityCommandDto) {
    return this.prisma.$transaction(async (tx) => {
      const currentActor = await requireLiveAdmin(tx, actor.id)
      await this.lock(tx, activityId)
      const activity = await tx.activity.findUnique({ where: { id: activityId }, include: { workingRevision: true } })
      if (!activity?.workingRevision) throw new DomainError('ACTIVITY_NOT_FOUND', 'Activity not found', 404)
      requireLiveAdminScope(currentActor, activity.centerId, () => this.scopeError())
      if (activity.version !== input.expectedVersion) throw this.versionConflict()
      this.assertComplete(activity.workingRevision)
      const detailIds = this.stringArray(activity.workingRevision.detailAttachmentIds)
      const attachments = await this.media.validatePublicationAttachments(tx, MediaOwnerType.ACTIVITY, activity.centerId, activity.id, activity.workingRevision.coverAttachmentId, detailIds, true)
      const snapshot = this.publicSnapshot(activity.slug, activity.workingRevision, this.media.publicAttachment(attachments.get(activity.workingRevision.coverAttachmentId!)!), detailIds.map((id) => this.media.publicAttachment(attachments.get(id)!)))
      await tx.activityRevision.update({ where: { id: activity.workingRevision.id }, data: { publicSnapshot: snapshot as Prisma.InputJsonValue } })
      const changed = await tx.activity.update({ where: { id: activity.id }, data: { status: 'PUBLISHED', publishedRevisionId: activity.workingRevision.id, publishedAt: new Date(), offlineAt: null, offlineReason: null, version: { increment: 1 } }, include: { workingRevision: true, publishedRevision: true } })
      await this.media.recordDomainPublication(tx, 'activity', activity.workingRevision.id, attachments)
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'activity.published', targetType: 'Activity', targetId: activity.id, before: { version: activity.version }, after: { version: changed.version, revisionNumber: activity.workingRevision.revisionNumber }, requestId: actor.requestId })
      return this.adminResponse(tx, changed)
    })
  }

  transitionRegistration(actor: Actor, activityId: string, input: ActivityCommandDto, open: boolean) {
    return this.prisma.$transaction(async (tx) => {
      const currentActor = await requireLiveAdmin(tx, actor.id)
      await this.lock(tx, activityId)
      const activity = await tx.activity.findUnique({ where: { id: activityId }, include: { publishedRevision: true, workingRevision: true } })
      if (!activity?.publishedRevision || !activity.workingRevision) throw new DomainError('ACTIVITY_NOT_FOUND', 'Activity not found', 404)
      requireLiveAdminScope(currentActor, activity.centerId, () => this.scopeError())
      if (activity.version !== input.expectedVersion) throw this.versionConflict()
      if (activity.status !== 'PUBLISHED') throw new DomainError('ACTIVITY_NOT_PUBLISHED', 'Activity is not published', 409)
      const now = new Date()
      const currentlyOpen = isActivityRegistrationOpen(activity, now)
      const stateUnchanged = open ? currentlyOpen : !activity.registrationOpen
      if (stateUnchanged) throw new DomainError(open ? 'ACTIVITY_REGISTRATION_ALREADY_OPEN' : 'ACTIVITY_REGISTRATION_ALREADY_CLOSED', 'Registration state did not change', 409)
      const expired = !activity.publishedRevision.registrationEndAt || activity.publishedRevision.registrationEndAt <= now
      if (open && expired && input.overrideDeadline !== true) throw new DomainError('ACTIVITY_REGISTRATION_CLOSED', 'Registration end has passed; explicit override is required', 409)
      let registrationTemplateRevisionId = activity.registrationTemplateRevisionId
      if (open && !registrationTemplateRevisionId) {
        const template = await this.templates.ensureGlobalTemplate(tx)
        if (!template.publishedRevision) throw new DomainError('ACTIVITY_REGISTRATION_TEMPLATE_UNAVAILABLE', 'Published registration template is required before opening registration', 409)
        registrationTemplateRevisionId = template.publishedRevision.id
      }
      const changed = await tx.activity.update({ where: { id: activity.id }, data: { registrationOpen: open, registrationOverride: open && expired, ...(registrationTemplateRevisionId ? { registrationTemplateRevisionId } : {}), version: { increment: 1 } }, include: { workingRevision: true, publishedRevision: true } })
      if (open) await this.outbox.enqueueActivityRegistrationOpened(tx, { activity: { id: activity.id, slug: activity.slug, version: changed.version }, revision: activity.publishedRevision, requestId: actor.requestId })
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: open ? 'activity.registration.opened' : 'activity.registration.closed', targetType: 'Activity', targetId: activity.id, before: { version: activity.version, registrationOpen: activity.registrationOpen }, after: { version: changed.version, registrationOpen: open }, requestId: actor.requestId })
      return this.adminResponse(tx, changed)
    })
  }

  offline(actor: Actor, activityId: string, input: ActivityOfflineDto) {
    return this.prisma.$transaction(async (tx) => {
      const currentActor = await requireLiveAdmin(tx, actor.id)
      await this.lock(tx, activityId)
      const activity = await tx.activity.findUnique({ where: { id: activityId }, include: { workingRevision: true } })
      if (!activity?.workingRevision) throw new DomainError('ACTIVITY_NOT_FOUND', 'Activity not found', 404)
      requireLiveAdminScope(currentActor, activity.centerId, () => this.scopeError())
      if (activity.version !== input.expectedVersion) throw this.versionConflict()
      if (activity.status !== 'PUBLISHED') throw new DomainError('ACTIVITY_NOT_PUBLISHED', 'Activity is not published', 409)
      const changed = await tx.activity.update({ where: { id: activityId }, data: { status: 'OFFLINE', registrationOpen: false, registrationOverride: false, offlineAt: new Date(), offlineReason: input.reason.trim(), version: { increment: 1 } }, include: { workingRevision: true, publishedRevision: true } })
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'activity.offline', targetType: 'Activity', targetId: activity.id, reason: input.reason.trim(), before: { version: activity.version }, after: { version: changed.version }, requestId: actor.requestId })
      return this.adminResponse(tx, changed)
    })
  }

  async publicList(query: ListPublicDto = {}) {
    const paginated = query.page !== undefined || query.pageSize !== undefined
    const page = query.page ?? 1
    const pageSize = query.pageSize ?? 12
    const where = { status: 'PUBLISHED' as const, publishedRevisionId: { not: null } }
    if (!paginated) {
      const rows = await this.prisma.activity.findMany({ where, include: { publishedRevision: true }, orderBy: [{ publishedAt: 'desc' }, { slug: 'asc' }] })
      return { items: rows.flatMap((row) => row.publishedRevision?.publicSnapshot ? [{ ...(row.publishedRevision.publicSnapshot as object), publishedAt: row.publishedAt?.toISOString() ?? null, available: true, registrationOpen: isActivityRegistrationOpen(row, new Date()), registrationOverride: row.registrationOverride }] : []) }
    }
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.activity.count({ where }),
      this.prisma.activity.findMany({ where, include: { publishedRevision: true }, orderBy: [{ publishedAt: 'desc' }, { slug: 'asc' }], skip: (page - 1) * pageSize, take: pageSize }),
    ])
    return { page, pageSize, total, items: rows.flatMap((row) => row.publishedRevision?.publicSnapshot ? [{ ...this.publicListSnapshot(row.publishedRevision.publicSnapshot), publishedAt: row.publishedAt?.toISOString() ?? null, available: true, registrationOpen: isActivityRegistrationOpen(row, new Date()), registrationOverride: row.registrationOverride }] : []) }
  }
  async listForAdmin(actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const actor = await requireLiveAdmin(tx, actorId)
      if (actor.adminLevel !== AdminLevel.OWNER && !actor.adminCenterId) return { items: [] }
      const rows = await tx.activity.findMany({ where: actor.adminLevel === AdminLevel.OWNER ? undefined : { centerId: actor.adminCenterId! }, include: { workingRevision: true, publishedRevision: true }, orderBy: { createdAt: 'desc' } })
      return { items: await Promise.all(rows.map((row) => this.adminResponse(tx, row))) }
    })
  }
  async detailForAdmin(actorId: string, activityId: string) {
    return this.prisma.$transaction(async (tx) => {
      const actor = await requireLiveAdmin(tx, actorId)
      await this.lock(tx, activityId)
      const activity = await tx.activity.findUnique({ where: { id: activityId }, include: { workingRevision: true, publishedRevision: true } })
      if (!activity?.workingRevision) throw new DomainError('ACTIVITY_NOT_FOUND', 'Activity not found', 404)
      requireLiveAdminScope(actor, activity.centerId, () => this.scopeError())
      return this.adminResponse(tx, activity)
    })
  }
  async publicDetail(slug: string) {
    const activity = await this.prisma.activity.findFirst({ where: { slug, status: 'PUBLISHED', publishedRevisionId: { not: null } }, include: { publishedRevision: true } })
    if (!activity?.publishedRevision?.publicSnapshot) throw new DomainError('ACTIVITY_NOT_FOUND', 'Activity not found', 404)
    return { ...(activity.publishedRevision.publicSnapshot as object), publishedAt: activity.publishedAt?.toISOString() ?? null, available: true, registrationOpen: isActivityRegistrationOpen(activity, new Date()), registrationOverride: activity.registrationOverride }
  }

  private revisionData(input: CreateActivityDto | Record<string, any>) { return { title: input.title ?? '', type: input.type ?? '', date: input.date ?? '', time: input.time ?? '', location: input.location ?? '', summary: input.summary ?? '', content: input.content ?? '', agenda: (input.agenda ?? []) as Prisma.InputJsonValue, registrationEndAt: input.registrationEndAt ? new Date(input.registrationEndAt) : null, coverAttachmentId: input.coverAttachmentId ?? null, detailAttachmentIds: (input.detailAttachmentIds ?? []) as Prisma.InputJsonValue } }
  private assertComplete(revision: any) { for (const value of [revision.title, revision.type, revision.date, revision.location, revision.summary, revision.content, revision.registrationEndAt]) if (!value || (typeof value === 'string' && !value.trim())) throw new DomainError('ACTIVITY_INCOMPLETE', 'Activity draft is incomplete', 422); if (!isValidActivityTime(revision.time)) throw new DomainError('ACTIVITY_TIME_INVALID', 'Activity time range is invalid', 422); if (!this.stringArray(revision.agenda).length) throw new DomainError('ACTIVITY_INCOMPLETE', 'Activity agenda is required', 422) }
  private publicSnapshot(slug: string, revision: any, cover: object, details: object[]) { return { slug, title: revision.title, type: revision.type, date: revision.date, time: revision.time, location: revision.location, summary: revision.summary, content: revision.content, agenda: this.stringArray(revision.agenda), registrationEndAt: revision.registrationEndAt.toISOString(), cover, details } }
  private publicListSnapshot(value: unknown) {
    const snapshot = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
    const details = Array.isArray(snapshot.details) ? snapshot.details : []
    const { details: _details, ...summary } = snapshot
    return { ...summary, detailCount: details.length }
  }
  private async adminResponse(tx: Prisma.TransactionClient, activity: any) {
    const revision = activity.workingRevision
    const detailAttachmentIds = revision ? this.stringArray(revision.detailAttachmentIds) : []
    const attachmentIds = revision ? [revision.coverAttachmentId, ...detailAttachmentIds].filter((id): id is string => typeof id === 'string') : []
    const attachments = attachmentIds.length ? await tx.mediaAttachment.findMany({ where: { id: { in: attachmentIds }, ownerType: MediaOwnerType.ACTIVITY, ownerId: activity.id }, include: { asset: true, upload: true } }) : []
    const byId = new Map(attachments.map((attachment) => [attachment.id, attachment]))
    const media = (id: string | null | undefined) => id ? this.media.adminAttachment(byId.get(id)) ?? { id } : null
    return { id: activity.id, centerId: activity.centerId, slug: activity.slug, status: activity.status.toLowerCase(), version: activity.version, registrationOpen: isActivityRegistrationOpen(activity, new Date()), registrationOverride: activity.registrationOverride, registrationTemplateRevisionId: activity.registrationTemplateRevisionId, publishedAt: activity.publishedAt?.toISOString() ?? null, ...(revision ? { title: revision.title, type: revision.type, date: revision.date, time: revision.time, location: revision.location, summary: revision.summary, content: revision.content, agenda: this.stringArray(revision.agenda), registrationEndAt: revision.registrationEndAt?.toISOString() ?? null, coverAttachmentId: revision.coverAttachmentId, detailAttachmentIds, cover: media(revision.coverAttachmentId), details: detailAttachmentIds.map((id) => media(id)).filter(Boolean), revisionNumber: revision.revisionNumber } : {}) }
  }
  private stringArray(value: unknown): string[] { return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [] }
  private async withSlugConflict<T>(operation: () => Promise<T>): Promise<T> { try { return await operation() } catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new DomainError('ACTIVITY_SLUG_CONFLICT', 'Activity slug already exists', 409); throw error } }
  private lock(tx: Prisma.TransactionClient, id: string) { return tx.$queryRaw(Prisma.sql`SELECT "id" FROM "activities" WHERE "id" = ${id}::uuid FOR UPDATE`) }
  private scopeError() { return new DomainError('ACTIVITY_CENTER_SCOPE_REQUIRED', 'Activity is outside the administrator center scope', 403) }
  private versionConflict() { return new DomainError('ACTIVITY_VERSION_CONFLICT', 'Activity changed; refresh and retry', 409) }
}

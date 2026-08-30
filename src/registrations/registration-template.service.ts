import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { AuditService } from '../audit/audit.service'
import { readLiveAdmin } from '../auth/live-admin'
import { DomainError } from '../common/errors/domain-error'
import { PrismaService } from '../prisma/prisma.service'
import { normalizeRegistrationTemplate, type RegistrationFieldDefinition } from './registration-template'
import type { PublishRegistrationTemplateDto, SaveRegistrationTemplateDto } from './dto/registration-template.dto'

interface Actor { id: string; requestId: string }

type TemplateWithRevisions = Prisma.ActivityRegistrationTemplateGetPayload<{
  include: { workingRevision: true; publishedRevision: true }
}>

@Injectable()
export class RegistrationTemplateService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async getTemplate() {
    return this.prisma.$transaction(async (tx) => this.serialize(await this.ensureGlobalTemplate(tx)))
  }

  async saveDraft(actor: Actor, input: SaveRegistrationTemplateDto) {
    const fields = normalizeRegistrationTemplate(input.fields as RegistrationFieldDefinition[])
    return this.prisma.$transaction(async (tx) => {
      await this.requireOwner(tx, actor.id)
      const template = await this.ensureGlobalTemplate(tx)
      await this.lockTemplate(tx, template.id)
      if (template.version !== input.expectedVersion) throw this.versionConflict()
      const latest = await tx.activityRegistrationTemplateRevision.aggregate({ where: { templateId: template.id }, _max: { revisionNumber: true } })
      const revision = await tx.activityRegistrationTemplateRevision.create({
        data: {
          templateId: template.id,
          revisionNumber: (latest._max.revisionNumber ?? 0) + 1,
          fields: fields as unknown as Prisma.InputJsonValue,
          createdByAccountId: actor.id,
        },
      })
      await tx.activityRegistrationTemplate.update({ where: { id: template.id }, data: { workingRevisionId: revision.id, version: { increment: 1 } } })
      await this.audit.record(tx, {
        actorAccountId: actor.id,
        actorType: 'ACCOUNT',
        action: 'activity.registration.template.draft.saved',
        targetType: 'ActivityRegistrationTemplate',
        targetId: template.id,
        before: { version: template.version, workingRevisionId: template.workingRevisionId },
        after: { version: template.version + 1, workingRevisionId: revision.id, revisionNumber: revision.revisionNumber },
        requestId: actor.requestId,
      })
      return this.serialize(await tx.activityRegistrationTemplate.findUniqueOrThrow({ where: { id: template.id }, include: { workingRevision: true, publishedRevision: true } }))
    })
  }

  async publish(actor: Actor, input: PublishRegistrationTemplateDto) {
    return this.prisma.$transaction(async (tx) => {
      await this.requireOwner(tx, actor.id)
      const template = await this.ensureGlobalTemplate(tx)
      await this.lockTemplate(tx, template.id)
      if (template.version !== input.expectedVersion) throw this.versionConflict()
      if (!template.workingRevision) throw new DomainError('ACTIVITY_REGISTRATION_TEMPLATE_INVALID', 'A working registration template is required', 409)
      const now = new Date()
      const revision = await tx.activityRegistrationTemplateRevision.update({ where: { id: template.workingRevision.id }, data: { publishedAt: now } })
      const changed = await tx.activityRegistrationTemplate.update({ where: { id: template.id }, data: { publishedRevisionId: revision.id, version: { increment: 1 } } })
      await this.audit.record(tx, {
        actorAccountId: actor.id,
        actorType: 'ACCOUNT',
        action: 'activity.registration.template.published',
        targetType: 'ActivityRegistrationTemplate',
        targetId: template.id,
        before: { version: template.version, publishedRevisionId: template.publishedRevisionId },
        after: { version: template.version + 1, publishedRevisionId: revision.id, revisionNumber: revision.revisionNumber },
        requestId: actor.requestId,
      })
      return this.serialize(await tx.activityRegistrationTemplate.findUniqueOrThrow({ where: { id: changed.id }, include: { workingRevision: true, publishedRevision: true } }))
    })
  }

  async getFormForActivity(slug: string) {
    const activity = await this.prisma.activity.findFirst({ where: { slug, status: 'PUBLISHED' }, include: { registrationTemplateRevision: true } })
    if (!activity) throw new DomainError('ACTIVITY_NOT_FOUND', 'Activity not found', 404)
    const globalTemplate = await this.prisma.activityRegistrationTemplate.findUnique({ where: { key: 'global' }, include: { publishedRevision: true } })
    const revision = activity.registrationTemplateRevision ?? globalTemplate?.publishedRevision
    if (!revision) throw new DomainError('ACTIVITY_REGISTRATION_TEMPLATE_UNAVAILABLE', 'Registration template is not available', 409)
    return { revisionId: revision.id, version: revision.revisionNumber, fields: this.fields(revision.fields) }
  }

  async getFormForActivityId(actorId: string, activityId: string) {
    return this.prisma.$transaction(async (tx) => {
      const actor = await readLiveAdmin(tx, actorId)
      const activity = await tx.activity.findUnique({ where: { id: activityId }, include: { registrationTemplateRevision: true } })
      if (!activity) throw new DomainError('ACTIVITY_NOT_FOUND', 'Activity not found', 404)
      if (actor.adminLevel !== 'OWNER' && actor.adminCenterId !== activity.centerId) throw new DomainError('ACTIVITY_CENTER_SCOPE_REQUIRED', 'Activity is outside the administrator center scope', 403)
      const revision = activity.registrationTemplateRevision ?? (await this.ensureGlobalTemplate(tx)).publishedRevision
      if (!revision) throw new DomainError('ACTIVITY_REGISTRATION_TEMPLATE_UNAVAILABLE', 'Registration template is not available', 409)
      return { revisionId: revision.id, version: revision.revisionNumber, fields: this.fields(revision.fields) }
    })
  }

  async ensureGlobalTemplate(tx: Prisma.TransactionClient): Promise<TemplateWithRevisions> {
    const existing = await tx.activityRegistrationTemplate.findUnique({ where: { key: 'global' }, include: { workingRevision: true, publishedRevision: true } })
    if (existing) return existing
    const created = await tx.activityRegistrationTemplate.create({ data: { key: 'global', version: 1 } })
    const revision = await tx.activityRegistrationTemplateRevision.create({ data: { templateId: created.id, revisionNumber: 1, fields: [] } })
    return tx.activityRegistrationTemplate.update({ where: { id: created.id }, data: { workingRevisionId: revision.id, publishedRevisionId: revision.id }, include: { workingRevision: true, publishedRevision: true } })
  }

  async getRevision(tx: Prisma.TransactionClient, revisionId: string) {
    const revision = await tx.activityRegistrationTemplateRevision.findUnique({ where: { id: revisionId } })
    if (!revision) throw new DomainError('ACTIVITY_REGISTRATION_TEMPLATE_UNAVAILABLE', 'Registration template revision is not available', 409)
    return { ...revision, fields: this.fields(revision.fields) }
  }

  private fields(value: unknown): RegistrationFieldDefinition[] {
    return normalizeRegistrationTemplate((Array.isArray(value) ? value : []) as RegistrationFieldDefinition[])
  }

  private serialize(template: TemplateWithRevisions) {
    const revision = (value: typeof template.workingRevision) => value ? { id: value.id, revisionNumber: value.revisionNumber, fields: this.fields(value.fields), publishedAt: value.publishedAt?.toISOString() ?? null, createdAt: value.createdAt.toISOString() } : null
    return { id: template.id, key: template.key, version: template.version, workingRevision: revision(template.workingRevision)!, publishedRevision: revision(template.publishedRevision) }
  }

  private async requireOwner(tx: Prisma.TransactionClient, accountId: string) {
    const actor = await readLiveAdmin(tx, accountId)
    if (actor.adminLevel !== 'OWNER') throw new DomainError('OWNER_PERMISSION_REQUIRED', 'Owner permission is required', 403)
  }

  private lockTemplate(tx: Prisma.TransactionClient, id: string) {
    return tx.$queryRaw(Prisma.sql`SELECT "id" FROM "activity_registration_templates" WHERE "id" = ${id}::uuid FOR UPDATE`)
  }

  private versionConflict() { return new DomainError('ACTIVITY_REGISTRATION_TEMPLATE_VERSION_CONFLICT', 'Registration template changed; refresh and retry', 409) }
}

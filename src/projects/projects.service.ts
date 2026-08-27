import { Injectable } from '@nestjs/common'
import { AdminLevel, MediaOwnerType, Prisma } from '@prisma/client'
import { AuditService } from '../audit/audit.service'
import { requireLiveAdmin, requireLiveAdminScope } from '../auth/live-admin'
import { DomainError } from '../common/errors/domain-error'
import { MediaService } from '../media/media.service'
import { PrismaService } from '../prisma/prisma.service'
import { PROJECT_CATEGORY_VALUES, type CreateProjectDto, type ProjectCategory, type ProjectCommandDto, type ProjectOfflineDto, type UpdateProjectDto } from './dto/project.dto'

interface Actor { id: string; requestId: string }

@Injectable()
export class ProjectsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly media: MediaService) {}

  create(actor: Actor, input: CreateProjectDto) {
    return this.withSlugConflict(() => this.prisma.$transaction(async (tx) => {
      if (input.expectedVersion !== 0) throw this.versionConflict()
      requireLiveAdminScope(await requireLiveAdmin(tx, actor.id), input.centerId, () => this.scopeError())
      this.assertCategory(input.category)
      const members = await this.resolveProjectMembers(tx, input.centerId, input.memberNames, input.memberPersonIds)
      const project = await tx.project.create({ data: { centerId: input.centerId, slug: input.slug, displayOrder: input.displayOrder ?? null, createdByAccountId: actor.id } })
      const revision = await tx.projectRevision.create({ data: {
        projectId: project.id, revisionNumber: 1, createdByAccountId: actor.id, ...this.revisionData(input, members.names),
      } })
      await this.createRevisionMembers(tx, revision.id, members.ids)
      const changed = await tx.project.update({ where: { id: project.id }, data: { workingRevisionId: revision.id }, include: { workingRevision: { include: { members: { orderBy: { sortOrder: 'asc' } } } }, organizationPositions: { where: { type: 'PROJECT_LEAD', revokedAt: null }, select: { personId: true, version: true, person: { select: { name: true } } } } } })
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'project.draft.created', targetType: 'Project', targetId: project.id, after: { centerId: project.centerId, slug: project.slug, version: project.version }, requestId: actor.requestId })
      return this.adminResponse(tx, changed)
    }))
  }

  update(actor: Actor, projectId: string, input: UpdateProjectDto) {
    return this.withSlugConflict(() => this.prisma.$transaction(async (tx) => {
      const currentActor = await requireLiveAdmin(tx, actor.id)
      await this.lock(tx, projectId)
      const project = await tx.project.findUnique({ where: { id: projectId }, include: { workingRevision: { include: { members: { orderBy: { sortOrder: 'asc' } } } }, organizationPositions: { where: { type: 'PROJECT_LEAD', revokedAt: null }, select: { personId: true, version: true, person: { select: { name: true } } } } } })
      if (!project?.workingRevision) throw new DomainError('PROJECT_NOT_FOUND', 'Project not found', 404)
      requireLiveAdminScope(currentActor, project.centerId, () => this.scopeError())
      if (project.version !== input.expectedVersion) throw this.versionConflict()
      if (input.centerId && input.centerId !== project.centerId) throw this.scopeError()
      if (input.slug && input.slug !== project.slug) {
        if (project.publishedRevisionId) throw new DomainError('PROJECT_SLUG_IMMUTABLE', 'Project slug is immutable after first publication', 409)
        if (await tx.project.findUnique({ where: { slug: input.slug } })) throw new DomainError('PROJECT_SLUG_CONFLICT', 'Project slug already exists', 409)
      }
      const nextInput = { ...project.workingRevision, ...input } as unknown as CreateProjectDto
      this.assertCategory(nextInput.category)
      const members = await this.resolveProjectMembers(tx, project.centerId, input.memberNames ?? this.memberNames(project.workingRevision), input.memberPersonIds ?? project.workingRevision.members.map((member) => member.personId))
      const nextData = this.revisionData(nextInput, members.names)
      const revision = await tx.projectRevision.create({ data: { projectId, revisionNumber: project.workingRevision.revisionNumber + 1, createdByAccountId: actor.id, ...nextData } })
      await this.createRevisionMembers(tx, revision.id, members.ids)
      const changed = await tx.project.update({ where: { id: projectId }, data: { slug: input.slug ?? project.slug, ...(Object.prototype.hasOwnProperty.call(input, 'displayOrder') ? { displayOrder: input.displayOrder ?? null } : {}), workingRevisionId: revision.id, version: { increment: 1 } }, include: { workingRevision: { include: { members: { orderBy: { sortOrder: 'asc' } } } }, organizationPositions: { where: { type: 'PROJECT_LEAD', revokedAt: null }, select: { personId: true, version: true, person: { select: { name: true } } } } } })
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'project.draft.updated', targetType: 'Project', targetId: projectId, before: { version: project.version }, after: { version: changed.version }, requestId: actor.requestId })
      return this.adminResponse(tx, changed)
    }))
  }

  publish(actor: Actor, projectId: string, input: ProjectCommandDto) {
    return this.prisma.$transaction(async (tx) => {
      const currentActor = await requireLiveAdmin(tx, actor.id)
      await this.lock(tx, projectId)
      const project = await tx.project.findUnique({ where: { id: projectId }, include: { workingRevision: { include: { members: { include: { person: { select: { name: true } } }, orderBy: { sortOrder: 'asc' } } } }, organizationPositions: { where: { type: 'PROJECT_LEAD', revokedAt: null }, select: { personId: true, version: true, person: { select: { name: true } } } } } })
      if (!project?.workingRevision) throw new DomainError('PROJECT_NOT_FOUND', 'Project not found', 404)
      requireLiveAdminScope(currentActor, project.centerId, () => this.scopeError())
      if (project.version !== input.expectedVersion) throw this.versionConflict()
      this.assertComplete(project.workingRevision)
      const detailIds = this.stringArray(project.workingRevision.detailAttachmentIds)
      const attachments = await this.media.validatePublicationAttachments(tx, MediaOwnerType.PROJECT, project.centerId, project.id, project.workingRevision.coverAttachmentId, detailIds, true)
      const cover = this.media.publicAttachment(attachments.get(project.workingRevision.coverAttachmentId!)!)
      const details = detailIds.map((id) => this.media.publicAttachment(attachments.get(id)!))
      const snapshot = this.publicSnapshot(project.slug, project.workingRevision, cover, details, project.displayOrder ?? null)
      await tx.projectRevision.update({ where: { id: project.workingRevision.id }, data: { publicSnapshot: snapshot as Prisma.InputJsonValue } })
      const changed = await tx.project.update({ where: { id: project.id }, data: { status: 'PUBLISHED', publishedRevisionId: project.workingRevision.id, publishedAt: new Date(), offlineAt: null, offlineReason: null, version: { increment: 1 } }, include: { workingRevision: { include: { members: { orderBy: { sortOrder: 'asc' } } } }, organizationPositions: { where: { type: 'PROJECT_LEAD', revokedAt: null }, select: { personId: true, version: true, person: { select: { name: true } } } } } })
      await this.media.recordDomainPublication(tx, 'project', project.workingRevision.id, attachments)
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'project.published', targetType: 'Project', targetId: project.id, before: { version: project.version }, after: { version: changed.version, revisionNumber: project.workingRevision.revisionNumber }, requestId: actor.requestId })
      return this.adminResponse(tx, changed)
    })
  }

  offline(actor: Actor, projectId: string, input: ProjectOfflineDto) {
    return this.prisma.$transaction(async (tx) => {
      const currentActor = await requireLiveAdmin(tx, actor.id)
      await this.lock(tx, projectId)
      const project = await tx.project.findUnique({ where: { id: projectId }, include: { workingRevision: { include: { members: { orderBy: { sortOrder: 'asc' } } } }, organizationPositions: { where: { type: 'PROJECT_LEAD', revokedAt: null }, select: { personId: true, version: true, person: { select: { name: true } } } } } })
      if (!project?.workingRevision) throw new DomainError('PROJECT_NOT_FOUND', 'Project not found', 404)
      requireLiveAdminScope(currentActor, project.centerId, () => this.scopeError())
      if (project.version !== input.expectedVersion) throw this.versionConflict()
      if (project.status !== 'PUBLISHED') throw new DomainError('PROJECT_NOT_PUBLISHED', 'Project is not published', 409)
      const changed = await tx.project.update({ where: { id: projectId }, data: { status: 'OFFLINE', offlineAt: new Date(), offlineReason: input.reason.trim(), version: { increment: 1 } }, include: { workingRevision: { include: { members: { orderBy: { sortOrder: 'asc' } } } }, organizationPositions: { where: { type: 'PROJECT_LEAD', revokedAt: null }, select: { personId: true, version: true, person: { select: { name: true } } } } } })
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'project.offline', targetType: 'Project', targetId: projectId, reason: input.reason.trim(), before: { version: project.version }, after: { version: changed.version }, requestId: actor.requestId })
      return this.adminResponse(tx, changed)
    })
  }

  async publicList() {
    const rows = await this.prisma.project.findMany({ where: { status: 'PUBLISHED', publishedRevisionId: { not: null } }, include: { publishedRevision: true }, orderBy: [{ displayOrder: { sort: 'asc', nulls: 'last' } }, { publishedAt: 'asc' }] })
    return { items: rows.flatMap((row) => row.publishedRevision?.publicSnapshot ? [{ ...(row.publishedRevision.publicSnapshot as object), available: true }] : []) }
  }

  async listForAdmin(actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const actor = await requireLiveAdmin(tx, actorId)
      const rows = await tx.project.findMany({ include: { workingRevision: { include: { members: { orderBy: { sortOrder: 'asc' } } } }, organizationPositions: { where: { type: 'PROJECT_LEAD', revokedAt: null }, select: { personId: true, version: true, person: { select: { name: true } } } } }, orderBy: { createdAt: 'desc' } })
      return { items: await Promise.all(rows.filter((row) => actor.adminLevel === AdminLevel.OWNER || actor.adminCenterId === row.centerId).map((row) => this.adminResponse(tx, row))) }
    })
  }

  async detailForAdmin(actorId: string, projectId: string) {
    return this.prisma.$transaction(async (tx) => {
      const actor = await requireLiveAdmin(tx, actorId)
      await this.lock(tx, projectId)
      const project = await tx.project.findUnique({ where: { id: projectId }, include: { workingRevision: { include: { members: { orderBy: { sortOrder: 'asc' } } } }, organizationPositions: { where: { type: 'PROJECT_LEAD', revokedAt: null }, select: { personId: true, version: true, person: { select: { name: true } } } } } })
      if (!project?.workingRevision) throw new DomainError('PROJECT_NOT_FOUND', 'Project not found', 404)
      requireLiveAdminScope(actor, project.centerId, () => this.scopeError())
      return this.adminResponse(tx, project)
    })
  }

  async publicDetail(slug: string) {
    const project = await this.prisma.project.findFirst({ where: { slug, status: 'PUBLISHED', publishedRevisionId: { not: null } }, include: { publishedRevision: true } })
    if (!project?.publishedRevision?.publicSnapshot) throw new DomainError('PROJECT_NOT_FOUND', 'Project not found', 404)
    return { ...(project.publishedRevision.publicSnapshot as object), available: true }
  }

  private revisionData(input: CreateProjectDto, memberNames: string[]) {
    return {
      title: input.title, category: input.category, year: input.year, description: input.description,
      achievement: input.achievement, projectStage: input.projectStage, challenge: input.challenge, solution: input.solution,
      memberNames: memberNames as Prisma.InputJsonValue,
      coverAttachmentId: input.coverAttachmentId ?? null,
      detailAttachmentIds: (input.detailAttachmentIds ?? []) as Prisma.InputJsonValue,
    }
  }

  private assertComplete(revision: any) {
    for (const value of [revision.title, revision.category, revision.year, revision.description, revision.achievement, revision.projectStage, revision.challenge, revision.solution]) {
      if (typeof value !== 'string' || !value.trim()) throw new DomainError('PROJECT_INCOMPLETE', 'Project draft is incomplete', 422)
    }
    this.assertCategory(revision.category)
    if (this.memberNames(revision).length < 1) throw new DomainError('PROJECT_MEMBER_REQUIRED', 'At least one project member is required', 422)
  }

  private publicSnapshot(slug: string, revision: any, cover: object, details: object[], displayOrder: number | null) {
    const members = this.memberNames(revision).map((name) => ({ name }))
    return { slug, title: revision.title, category: revision.category, year: revision.year, description: revision.description, achievement: revision.achievement, projectStage: revision.projectStage, challenge: revision.challenge, solution: revision.solution, displayOrder, members, memberCount: members.length, cover, details }
  }

  private async adminResponse(tx: Prisma.TransactionClient, project: any) {
    const revision = project.workingRevision
    const lead = (project.organizationPositions ?? [])[0]
    const detailAttachmentIds = revision ? this.stringArray(revision.detailAttachmentIds) : []
    const attachmentIds = revision ? [revision.coverAttachmentId, ...detailAttachmentIds].filter((id): id is string => typeof id === 'string') : []
    const attachments = attachmentIds.length ? await tx.mediaAttachment.findMany({ where: { id: { in: attachmentIds }, ownerType: MediaOwnerType.PROJECT, ownerId: project.id }, include: { asset: true, upload: true } }) : []
    const byId = new Map(attachments.map((attachment) => [attachment.id, attachment]))
    const attachment = (id: string | null | undefined) => id ? this.media.adminAttachment(byId.get(id)) ?? { id } : null
    const names = revision ? this.memberNames(revision) : []
    const members = names.map((name, index) => {
      const linked = (revision.members ?? [])[index]
      return { name, ...(linked?.personId ? { personId: linked.personId } : {}) }
    })
    return { id: project.id, centerId: project.centerId, slug: project.slug, displayOrder: project.displayOrder ?? null, status: project.status.toLowerCase(), version: project.version, publishedAt: project.publishedAt?.toISOString() ?? null, lead: lead ? { personId: lead.personId, name: lead.person.name, positionVersion: lead.version } : null, ...(revision ? { title: revision.title, category: revision.category, year: revision.year, description: revision.description, achievement: revision.achievement, projectStage: revision.projectStage, challenge: revision.challenge, solution: revision.solution, memberPersonIds: (revision.members ?? []).map((member: { personId: string }) => member.personId), memberNames: names, members, coverAttachmentId: revision.coverAttachmentId, detailAttachmentIds, cover: attachment(revision.coverAttachmentId), details: detailAttachmentIds.map((id) => attachment(id)).filter(Boolean), revisionNumber: revision.revisionNumber } : {}) }
  }

  private stringArray(value: unknown): string[] { return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [] }
  private memberNames(revision: any): string[] {
    const names = this.stringArray(revision?.memberNames).map((name) => name.trim()).filter(Boolean)
    if (names.length) return [...new Set(names)]
    return (revision?.members ?? []).map((member: { person?: { name?: string } }) => member.person?.name ?? '').map((name: string) => name.trim()).filter(Boolean)
  }
  private assertCategory(value: unknown): asserts value is ProjectCategory {
    if (typeof value !== 'string' || !PROJECT_CATEGORY_VALUES.includes(value as ProjectCategory)) throw new DomainError('PROJECT_CATEGORY_INVALID', 'Project category is invalid', 422)
  }
  private async resolveProjectMembers(tx: Prisma.TransactionClient, centerId: string, namesInput?: string[], personIdsInput?: string[]) {
    const names = Array.isArray(namesInput) ? [...new Set(namesInput.map((name) => name.trim()).filter(Boolean))] : []
    const uniqueIds = [...new Set((personIdsInput ?? []).filter((id): id is string => typeof id === 'string' && Boolean(id.trim())).map((id) => id.trim()))]
    if (!names.length && !uniqueIds.length) throw new DomainError('PROJECT_MEMBER_REQUIRED', 'At least one project member is required', 422)
    if (!uniqueIds.length) return { ids: [], names }
    const people = await tx.person.findMany({ where: { id: { in: uniqueIds }, status: 'FORMAL_MEMBER', membership: { is: { centerId, endedAt: null } } }, select: { id: true, name: true } })
    if (people.length !== uniqueIds.length) throw new DomainError('PROJECT_MEMBER_FORMAL_REQUIRED', 'Project members must be active formal members of the owning center', 422)
    return { ids: uniqueIds, names: names.length ? names : uniqueIds.map((id) => people.find((person) => person.id === id)!.name) }
  }
  private async createRevisionMembers(tx: Prisma.TransactionClient, revisionId: string, personIds: string[]) {
    await tx.projectRevisionMember.createMany({ data: personIds.map((personId, sortOrder) => ({ revisionId, personId, sortOrder })) })
  }
  private async withSlugConflict<T>(operation: () => Promise<T>): Promise<T> { try { return await operation() } catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new DomainError('PROJECT_SLUG_CONFLICT', 'Project slug already exists', 409); throw error } }
  private lock(tx: Prisma.TransactionClient, id: string) { return tx.$queryRaw(Prisma.sql`SELECT "id" FROM "projects" WHERE "id" = ${id}::uuid FOR UPDATE`) }
  private scopeError() { return new DomainError('PROJECT_CENTER_SCOPE_REQUIRED', 'Project is outside the administrator center scope', 403) }
  private versionConflict() { return new DomainError('PROJECT_VERSION_CONFLICT', 'Project changed; refresh and retry', 409) }
}

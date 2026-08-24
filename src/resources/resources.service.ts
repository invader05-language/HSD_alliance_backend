import { Injectable } from '@nestjs/common'
import { AdminLevel, Prisma, PublicationStatus, ResourceAccess, ResourceAvailability, ResourceFormat, ResourceKind } from '@prisma/client'
import { AuditService } from '../audit/audit.service'
import { readLiveAdmin, requireLiveAdmin, requireLiveAdminScope } from '../auth/live-admin'
import { DomainError } from '../common/errors/domain-error'
import { PrismaService } from '../prisma/prisma.service'
import { MediaService } from '../media/media.service'
import type { CreateResourceDto, CreateResourceVersionDto, ResourceCommandDto, ResourceOfflineDto } from './dto/resource.dto'
import type { ListAdminResourcesDto } from './dto/list-admin-resources.dto'

interface Actor { id: string; requestId: string }

const resourceActorSelect = {
  id: true,
  username: true,
  person: { select: { name: true } },
} satisfies Prisma.AccountSelect

const adminResourceSummarySelect = {
  id: true,
  centerId: true,
  slug: true,
  title: true,
  summary: true,
  kind: true,
  format: true,
  status: true,
  version: true,
  publishedAt: true,
  offlineAt: true,
  createdAt: true,
  updatedAt: true,
  workingVersion: {
    select: {
      revisionNumber: true,
      versionLabel: true,
      access: true,
      availability: true,
      attachmentId: true,
    },
  },
  createdBy: { select: resourceActorSelect },
} satisfies Prisma.ResourceSelect

const adminResourceDetailSelect = {
  ...adminResourceSummarySelect,
  offlineReason: true,
  workingVersion: {
    select: {
      ...adminResourceSummarySelect.workingVersion.select,
      content: true,
    },
  },
} satisfies Prisma.ResourceSelect

const adminResourceMutationInclude = {
  workingVersion: true,
  createdBy: { select: resourceActorSelect },
} satisfies Prisma.ResourceInclude
type AdminResourceSummary = Prisma.ResourceGetPayload<{ select: typeof adminResourceSummarySelect }>
type AdminResourceDetail = Prisma.ResourceGetPayload<{ select: typeof adminResourceDetailSelect }>
type AdminResourceMutation = Prisma.ResourceGetPayload<{ include: typeof adminResourceMutationInclude }>
type AdminResourceSummarySource = AdminResourceSummary | AdminResourceDetail | AdminResourceMutation

@Injectable()
export class ResourcesService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly media: MediaService) {}

  create(actor: Actor, input: CreateResourceDto) {
    return this.withSlugConflict(() => this.prisma.$transaction(async (tx) => {
      if (input.expectedVersion !== 0) throw this.versionConflict()
      requireLiveAdminScope(await requireLiveAdmin(tx, actor.id), input.centerId, () => this.scopeError())
      this.assertContent(input.kind, input.content)
      const resource = await tx.resource.create({ data: { centerId: input.centerId, slug: input.slug, title: input.title, summary: input.summary, kind: input.kind, format: input.format, createdByAccountId: actor.id } })
      const version = await tx.resourceVersion.create({ data: { resourceId: resource.id, revisionNumber: 1, versionLabel: input.versionLabel, content: input.content, access: input.access, availability: input.availability, createdByAccountId: actor.id } })
      const changed = await tx.resource.update({ where: { id: resource.id }, data: { workingVersionId: version.id }, include: adminResourceMutationInclude })
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'resource.draft.created', targetType: 'Resource', targetId: resource.id, after: { centerId: resource.centerId, slug: resource.slug, version: changed.version }, requestId: actor.requestId })
      return this.adminResponse(changed)
    }))
  }

  async listAdminResources(actorId: string, query: ListAdminResourcesDto) {
    const actor = await readLiveAdmin(this.prisma, actorId)
    if (actor.adminLevel !== AdminLevel.OWNER && query.centerId && query.centerId !== actor.adminCenterId) {
      throw this.scopeError()
    }
    const q = query.q?.trim()
    const where: Prisma.ResourceWhereInput = {
      workingVersionId: { not: null },
      centerId: actor.adminLevel === AdminLevel.OWNER ? query.centerId : actor.adminCenterId!,
      ...(query.status ? { status: query.status.toUpperCase() as PublicationStatus } : {}),
      ...(query.kind ? { kind: query.kind.toUpperCase() as ResourceKind } : {}),
      ...(query.format ? { format: query.format.toUpperCase() as ResourceFormat } : {}),
      ...(query.access ? { workingVersion: { is: { access: query.access.toUpperCase() as ResourceAccess } } } : {}),
      ...(query.availability ? {
        workingVersion: {
          is: {
            ...(query.access ? { access: query.access.toUpperCase() as ResourceAccess } : {}),
            availability: query.availability.toUpperCase() as ResourceAvailability,
          },
        },
      } : {}),
      ...(q ? {
        OR: [
          { slug: { contains: q, mode: 'insensitive' } },
          { title: { contains: q, mode: 'insensitive' } },
          { summary: { contains: q, mode: 'insensitive' } },
        ],
      } : {}),
    }
    const [total, resources] = await this.prisma.$transaction([
      this.prisma.resource.count({ where }),
      this.prisma.resource.findMany({
        where,
        select: adminResourceSummarySelect,
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
    ])
    return {
      page: query.page,
      pageSize: query.pageSize,
      total,
      items: resources.map((resource) => this.adminSummary(resource)),
    }
  }

  async adminDetail(actorId: string, resourceId: string) {
    const actor = await readLiveAdmin(this.prisma, actorId)
    const resource = await this.prisma.resource.findUnique({
      where: { id: resourceId }, select: adminResourceDetailSelect,
    })
    if (!resource?.workingVersion) throw this.notFound()
    requireLiveAdminScope(actor, resource.centerId, () => this.scopeError())
    return this.adminResponse(resource)
  }

  appendVersion(actor: Actor, resourceId: string, input: CreateResourceVersionDto) {
    return this.prisma.$transaction(async (tx) => {
      const currentActor = await requireLiveAdmin(tx, actor.id)
      await this.lock(tx, resourceId)
      const resource = await tx.resource.findUnique({ where: { id: resourceId }, include: { workingVersion: true } })
      if (!resource?.workingVersion) throw this.notFound()
      requireLiveAdminScope(currentActor, resource.centerId, () => this.scopeError())
      if (resource.version !== input.expectedVersion) throw this.versionConflict()
      this.assertContent(resource.kind, input.content)
      if (resource.kind !== ResourceKind.ARTICLE && input.attachmentId) await this.media.validateResourceAttachment(tx, resource.centerId, resourceId, input.attachmentId, true)
      if (resource.kind === ResourceKind.ARTICLE && input.attachmentId) throw new DomainError('RESOURCE_ATTACHMENT_UNSUPPORTED', 'Article resources do not use file safe variants', 422)
      const version = await tx.resourceVersion.create({ data: { resourceId, revisionNumber: resource.workingVersion.revisionNumber + 1, versionLabel: input.versionLabel, content: input.content, access: input.access, availability: input.availability, attachmentId: input.attachmentId ?? null, createdByAccountId: actor.id } })
      const changed = await tx.resource.update({ where: { id: resourceId }, data: { workingVersionId: version.id, version: { increment: 1 } } })
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'resource.version.created', targetType: 'Resource', targetId: resourceId, before: { version: resource.version }, after: { version: changed.version, versionLabel: version.versionLabel }, requestId: actor.requestId })
      return { ...this.versionResponse(version), resourceVersion: changed.version }
    })
  }

  versionHistory(actorId: string, resourceId: string) {
    return this.prisma.$transaction(async (tx) => {
      const actor = await requireLiveAdmin(tx, actorId)
      await this.lock(tx, resourceId)
      const resource = await tx.resource.findUnique({ where: { id: resourceId } })
      if (!resource) throw this.notFound()
      requireLiveAdminScope(actor, resource.centerId, () => this.scopeError())
      const rows = await tx.resourceVersion.findMany({ where: { resourceId }, orderBy: { revisionNumber: 'asc' } })
      return { items: rows.map((row) => this.versionResponse(row)) }
    })
  }

  publish(actor: Actor, resourceId: string, input: ResourceCommandDto) {
    return this.prisma.$transaction(async (tx) => {
      const currentActor = await requireLiveAdmin(tx, actor.id)
      await this.lock(tx, resourceId)
      const resource = await tx.resource.findUnique({ where: { id: resourceId }, include: { workingVersion: true } })
      if (!resource?.workingVersion) throw this.notFound()
      requireLiveAdminScope(currentActor, resource.centerId, () => this.scopeError())
      if (resource.version !== input.expectedVersion) throw this.versionConflict()
      if (resource.workingVersion.availability !== ResourceAvailability.AVAILABLE) throw new DomainError('RESOURCE_UNAVAILABLE', 'Unavailable resources cannot be published', 422)
      const attachment = resource.kind === ResourceKind.ARTICLE ? null : await this.media.validateResourceAttachment(tx, resource.centerId, resourceId, resource.workingVersion.attachmentId, true)
      const snapshot = this.publicResponse(resource, resource.workingVersion, attachment)
      await tx.resourceVersion.update({ where: { id: resource.workingVersion.id }, data: { publicSnapshot: snapshot as Prisma.InputJsonValue } })
      const changed = await tx.resource.update({ where: { id: resourceId }, data: { status: 'PUBLISHED', publishedVersionId: resource.workingVersion.id, publishedAt: new Date(), offlineAt: null, offlineReason: null, version: { increment: 1 } }, include: adminResourceMutationInclude })
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'resource.published', targetType: 'Resource', targetId: resourceId, before: { version: resource.version }, after: { version: changed.version, versionLabel: resource.workingVersion.versionLabel }, requestId: actor.requestId })
      return this.adminResponse(changed)
    })
  }

  offline(actor: Actor, resourceId: string, input: ResourceOfflineDto) {
    return this.prisma.$transaction(async (tx) => {
      const currentActor = await requireLiveAdmin(tx, actor.id)
      await this.lock(tx, resourceId)
      const resource = await tx.resource.findUnique({ where: { id: resourceId }, include: { workingVersion: true } })
      if (!resource?.workingVersion) throw this.notFound()
      requireLiveAdminScope(currentActor, resource.centerId, () => this.scopeError())
      if (resource.version !== input.expectedVersion) throw this.versionConflict()
      if (resource.status !== 'PUBLISHED') throw new DomainError('RESOURCE_NOT_PUBLISHED', 'Resource is not published', 409)
      const reason = input.reason.trim()
      const changed = await tx.resource.update({ where: { id: resourceId }, data: { status: 'OFFLINE', offlineAt: new Date(), offlineReason: reason, version: { increment: 1 } }, include: adminResourceMutationInclude })
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'resource.offline', targetType: 'Resource', targetId: resourceId, reason, before: { version: resource.version }, after: { version: changed.version }, requestId: actor.requestId })
      return this.adminResponse(changed)
    })
  }

  async publicDetail(slug: string) {
    const resource = await this.prisma.resource.findFirst({ where: { slug, status: 'PUBLISHED', publishedVersionId: { not: null } }, include: { publishedVersion: true } })
    if (!resource?.publishedVersion || resource.publishedVersion.availability !== ResourceAvailability.AVAILABLE) throw this.notFound()
    if (resource.publishedVersion.access !== ResourceAccess.PUBLIC) throw new DomainError('RESOURCE_NOT_FOUND', 'Resource not found', 404)
    return resource.publishedVersion.publicSnapshot ?? this.publicResponse(resource, resource.publishedVersion)
  }

  async publicList() {
    const resources = await this.prisma.resource.findMany({
      where: { status: 'PUBLISHED', publishedVersionId: { not: null } },
      include: { publishedVersion: true },
      orderBy: [{ publishedAt: 'desc' }, { slug: 'asc' }],
    })
    return { items: resources.flatMap((resource) => resource.publishedVersion?.availability === ResourceAvailability.AVAILABLE ? [this.publicSummary(resource, resource.publishedVersion)] : []) }
  }

  async publicVersion(slug: string, versionLabel: string, authenticated: boolean) {
    const resource = await this.prisma.resource.findFirst({ where: { slug, status: 'PUBLISHED', publishedVersionId: { not: null } } })
    if (!resource) throw this.notFound()
    const version = await this.prisma.resourceVersion.findUnique({ where: { resourceId_versionLabel: { resourceId: resource.id, versionLabel } }, include: { attachment: { include: { asset: true } } } })
    if (!version || version.id !== resource.publishedVersionId || version.availability !== ResourceAvailability.AVAILABLE) throw this.notFound()
    if (version.access === ResourceAccess.MEMBER && !authenticated) throw new DomainError('UNAUTHENTICATED', 'Authentication is required', 401)
    const response = version.publicSnapshot ?? this.publicResponse(resource, version)
    return version.access === ResourceAccess.MEMBER ? this.withMemberVariant(response, resource.slug, version.versionLabel, Boolean(version.attachment?.asset)) : response
  }

  async memberVariant(slug: string, versionLabel: string) {
    const resource = await this.prisma.resource.findFirst({ where: { slug, status: 'PUBLISHED', publishedVersionId: { not: null } } })
    if (!resource) throw this.notFound()
    const version = await this.prisma.resourceVersion.findUnique({ where: { resourceId_versionLabel: { resourceId: resource.id, versionLabel } }, include: { attachment: { include: { asset: true } } } })
    if (!version || version.id !== resource.publishedVersionId || version.access !== ResourceAccess.MEMBER || version.availability !== ResourceAvailability.AVAILABLE || version.attachment?.status !== 'READY' || version.attachment.asset.status !== 'READY') throw this.notFound()
    return { objectKey: version.attachment.asset.safeObjectKey, mimeType: version.attachment.asset.mimeType }
  }

  private publicResponse(resource: any, version: any, attachment?: any) { return { slug: resource.slug, title: resource.title, summary: resource.summary, kind: resource.kind.toLowerCase(), format: resource.format.toLowerCase(), versionLabel: version.versionLabel, access: version.access.toLowerCase(), content: version.content, ...(attachment && version.access === ResourceAccess.PUBLIC ? { variant: this.safeVariant(attachment) } : {}) } }
  private withMemberVariant(response: any, slug: string, versionLabel: string, hasVariant: boolean) { const { variant: _variant, ...safeResponse } = response; return { ...safeResponse, ...(hasVariant ? { variant: { url: `/api/v1/public/resources/${slug}/versions/${versionLabel}/variant` } } : {}) } }
  private publicSummary(resource: any, version: any) { return { slug: resource.slug, title: resource.title, summary: resource.summary, kind: resource.kind.toLowerCase(), format: resource.format.toLowerCase(), versionLabel: version.versionLabel, access: version.access.toLowerCase() } }
  private safeVariant(attachment: any) { return { url: `/api/v1/public/media/${attachment.asset.publicToken}`, ...(attachment.asset.thumbnailObjectKey ? { thumbnailUrl: `/api/v1/public/media/${attachment.asset.publicToken}/thumbnail` } : {}) } }
  private adminSummary(resource: AdminResourceSummarySource) {
    const version = resource.workingVersion
    if (!version) throw this.notFound()
    return {
      id: resource.id, centerId: resource.centerId, slug: resource.slug, title: resource.title,
      summary: resource.summary, kind: resource.kind.toLowerCase(), format: resource.format.toLowerCase(),
      status: resource.status.toLowerCase(), version: resource.version, versionLabel: version.versionLabel,
      access: version.access.toLowerCase(), availability: version.availability.toLowerCase(),
      attachmentId: version.attachmentId, revisionNumber: version.revisionNumber,
      createdBy: { id: resource.createdBy.id, username: resource.createdBy.username, displayName: resource.createdBy.person.name },
      createdAt: resource.createdAt.toISOString(), updatedAt: resource.updatedAt.toISOString(),
      publishedAt: resource.publishedAt?.toISOString() ?? null, offlineAt: resource.offlineAt?.toISOString() ?? null,
    }
  }
  private adminResponse(resource: AdminResourceDetail | AdminResourceMutation) {
    const version = resource.workingVersion
    if (!version) throw this.notFound()
    return {
      ...this.adminSummary(resource), content: version.content,
      offlineReason: resource.offlineReason,
    }
  }
  private versionResponse(version: any) { return { versionLabel: version.versionLabel, access: version.access.toLowerCase(), availability: version.availability.toLowerCase(), content: version.content, attachmentId: version.attachmentId, revisionNumber: version.revisionNumber, createdAt: version.createdAt.toISOString() } }
  private assertContent(kind: ResourceKind, content: string) { if (kind !== ResourceKind.ARTICLE && content.trim()) throw new DomainError('RESOURCE_FILE_CONTENT_FORBIDDEN', 'Non-article resources must use an owned safe variant instead of arbitrary content', 422) }
  private lock(tx: Prisma.TransactionClient, id: string) { return tx.$queryRaw(Prisma.sql`SELECT "id" FROM "resources" WHERE "id" = ${id}::uuid FOR UPDATE`) }
  private withSlugConflict<T>(operation: () => Promise<T>): Promise<T> { return operation().catch((error: unknown) => { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new DomainError('RESOURCE_SLUG_CONFLICT', 'Resource slug already exists', 409); throw error }) }
  private scopeError() { return new DomainError('RESOURCE_CENTER_SCOPE_REQUIRED', 'Resource is outside the administrator center scope', 403) }
  private versionConflict() { return new DomainError('RESOURCE_VERSION_CONFLICT', 'Resource changed; refresh and retry', 409) }
  private notFound() { return new DomainError('RESOURCE_NOT_FOUND', 'Resource not found', 404) }
}

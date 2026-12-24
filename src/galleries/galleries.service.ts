import { Injectable } from '@nestjs/common'
import { AdminLevel, MediaOwnerType, MediaRole, Prisma } from '@prisma/client'
import { AuditService } from '../audit/audit.service'
import { requireLiveAdmin, requireLiveAdminScope } from '../auth/live-admin'
import { DomainError } from '../common/errors/domain-error'
import { MediaService } from '../media/media.service'
import { PrismaService } from '../prisma/prisma.service'
import type { CreateGalleryDto, GalleryCommandDto, GalleryOfflineDto, UpdateGalleryDto } from './dto/gallery.dto'
import type { ListPublicGalleryDto } from '../common/dto/list-public.dto'

interface Actor { id: string; requestId: string }

@Injectable()
export class GalleriesService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly media: MediaService) {}

  async create(actor: Actor, input: CreateGalleryDto) {
    if (input.expectedVersion !== 0) throw this.conflict()
    try {
      return await this.prisma.$transaction(async (tx) => {
        requireLiveAdminScope(await requireLiveAdmin(tx, actor.id), input.centerId, () => this.scopeError())
        const gallery = await tx.gallery.create({ data: { centerId: input.centerId, slug: input.slug, createdByAccountId: actor.id } })
        const revision = await tx.galleryRevision.create({
          data: { galleryId: gallery.id, revisionNumber: 1, title: input.title, category: input.category ?? 'event_documentary', year: input.year ?? '2025', description: input.description, team: input.team?.trim() || null, coverAttachmentId: input.coverAttachmentId ?? null, detailAttachmentIds: input.detailAttachmentIds ?? [], createdByAccountId: actor.id },
        })
        const saved = await tx.gallery.update({ where: { id: gallery.id }, data: { workingRevisionId: revision.id }, include: { workingRevision: true } })
        await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'gallery.draft.created', targetType: 'Gallery', targetId: gallery.id, after: { centerId: gallery.centerId, slug: gallery.slug, version: saved.version }, requestId: actor.requestId })
        return this.admin(tx, saved)
      })
    } catch (error: any) {
      if (error?.code === 'P2002') throw new DomainError('GALLERY_SLUG_CONFLICT', 'Gallery slug already exists', 409)
      throw error
    }
  }

  async update(actor: Actor, id: string, input: UpdateGalleryDto) {
    return this.prisma.$transaction(async (tx) => {
      const currentActor = await requireLiveAdmin(tx, actor.id)
      await this.lock(tx, id)
      const gallery = await tx.gallery.findUnique({ where: { id }, include: { workingRevision: true } })
      if (!gallery?.workingRevision) throw new DomainError('GALLERY_NOT_FOUND', 'Gallery not found', 404)
      requireLiveAdminScope(currentActor, gallery.centerId, () => this.scopeError())
      if (gallery.version !== input.expectedVersion) throw this.conflict()
      if (input.centerId && input.centerId !== gallery.centerId) throw this.scopeError()
      if (input.slug && input.slug !== gallery.slug && gallery.publishedRevisionId) throw new DomainError('GALLERY_SLUG_IMMUTABLE', 'Gallery slug is immutable after publication', 409)
      const work = gallery.workingRevision
      const revision = await tx.galleryRevision.create({
        data: { galleryId: id, revisionNumber: work.revisionNumber + 1, title: input.title ?? work.title, category: input.category ?? work.category, year: input.year ?? work.year, description: input.description ?? work.description, team: input.team ?? work.team, coverAttachmentId: input.coverAttachmentId !== undefined ? input.coverAttachmentId : work.coverAttachmentId, detailAttachmentIds: (input.detailAttachmentIds ?? work.detailAttachmentIds) as Prisma.InputJsonValue, createdByAccountId: actor.id },
      })
      const saved = await tx.gallery.update({ where: { id }, data: { slug: input.slug ?? gallery.slug, workingRevisionId: revision.id, version: { increment: 1 } }, include: { workingRevision: true } })
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'gallery.draft.updated', targetType: 'Gallery', targetId: id, before: { version: gallery.version }, after: { version: saved.version, revisionNumber: revision.revisionNumber }, requestId: actor.requestId })
      return this.admin(tx, saved)
    })
  }

  async publish(actor: Actor, id: string, input: GalleryCommandDto) {
    return this.prisma.$transaction(async (tx) => {
      const currentActor = await requireLiveAdmin(tx, actor.id)
      await this.lock(tx, id)
      const gallery = await tx.gallery.findUnique({ where: { id }, include: { workingRevision: true } })
      if (!gallery?.workingRevision) throw new DomainError('GALLERY_NOT_FOUND', 'Gallery not found', 404)
      requireLiveAdminScope(currentActor, gallery.centerId, () => this.scopeError())
      if (gallery.version !== input.expectedVersion) throw this.conflict()
      const details = this.ids(gallery.workingRevision.detailAttachmentIds)
      if (!details.length) throw new DomainError('GALLERY_DETAILS_REQUIRED', 'At least one detail attachment is required', 422)
      const attachments = await this.media.validatePublicationAttachments(tx, MediaOwnerType.GALLERY, gallery.centerId, id, gallery.workingRevision.coverAttachmentId, details, true)
      const snapshot = {
        slug: gallery.slug, title: gallery.workingRevision.title, category: gallery.workingRevision.category, year: gallery.workingRevision.year,
        description: gallery.workingRevision.description,
        cover: this.media.publicAttachment(attachments.get(gallery.workingRevision.coverAttachmentId!)!),
        details: details.map((detailId) => this.media.publicAttachment(attachments.get(detailId)!)),
      }
      await tx.galleryRevision.update({ where: { id: gallery.workingRevision.id }, data: { publicSnapshot: snapshot } })
      const saved = await tx.gallery.update({ where: { id }, data: { status: 'PUBLISHED', publishedRevisionId: gallery.workingRevision.id, publishedAt: new Date(), offlineAt: null, offlineReason: null, version: { increment: 1 } }, include: { workingRevision: true } })
      await this.media.recordDomainPublication(tx, 'gallery', gallery.workingRevision.id, attachments)
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'gallery.published', targetType: 'Gallery', targetId: id, before: { version: gallery.version }, after: { version: saved.version, revisionNumber: gallery.workingRevision.revisionNumber }, requestId: actor.requestId })
      return this.admin(tx, saved)
    })
  }

  async offline(actor: Actor, id: string, input: GalleryOfflineDto) {
    return this.prisma.$transaction(async (tx) => {
      const currentActor = await requireLiveAdmin(tx, actor.id)
      await this.lock(tx, id)
      const gallery = await tx.gallery.findUnique({ where: { id }, include: { workingRevision: true } })
      if (!gallery?.workingRevision) throw new DomainError('GALLERY_NOT_FOUND', 'Gallery not found', 404)
      requireLiveAdminScope(currentActor, gallery.centerId, () => this.scopeError())
      if (gallery.version !== input.expectedVersion) throw this.conflict()
      if (gallery.status !== 'PUBLISHED') throw new DomainError('GALLERY_NOT_PUBLISHED', 'Gallery is not published', 409)
      const reason = input.reason.trim()
      const saved = await tx.gallery.update({ where: { id }, data: { status: 'OFFLINE', offlineAt: new Date(), offlineReason: reason, version: { increment: 1 } }, include: { workingRevision: true } })
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'gallery.offline', targetType: 'Gallery', targetId: id, reason, before: { version: gallery.version }, after: { version: saved.version }, requestId: actor.requestId })
      return this.admin(tx, saved)
    })
  }

  async publicList(query: ListPublicGalleryDto = {}) {
    const paginated = query.page !== undefined || query.pageSize !== undefined || query.category !== undefined
    const page = query.page ?? 1
    const pageSize = query.pageSize ?? 12
    const where = {
      status: 'PUBLISHED' as const,
      publishedRevisionId: { not: null },
      ...(query.category ? { publishedRevision: { is: { category: query.category } } } : {}),
    }
    if (!paginated) {
      const rows = await this.prisma.gallery.findMany({ where, include: { publishedRevision: true }, orderBy: [{ publishedAt: 'desc' }, { slug: 'asc' }] })
      return { items: rows.flatMap((row) => row.publishedRevision?.publicSnapshot ? [{ ...this.publicSnapshot(row.publishedRevision.publicSnapshot, row.publishedRevision), publishedAt: row.publishedAt?.toISOString() ?? null, available: true }] : []) }
    }
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.gallery.count({ where }),
      this.prisma.gallery.findMany({ where, include: { publishedRevision: true }, orderBy: [{ publishedAt: 'desc' }, { slug: 'asc' }], skip: (page - 1) * pageSize, take: pageSize }),
    ])
    return { page, pageSize, total, items: rows.flatMap((row) => row.publishedRevision?.publicSnapshot ? [{ ...this.publicListSnapshot(row.publishedRevision.publicSnapshot, row.publishedRevision), publishedAt: row.publishedAt?.toISOString() ?? null, available: true }] : []) }
  }

  async publicDetail(slug: string) {
    const gallery = await this.prisma.gallery.findFirst({ where: { slug, status: 'PUBLISHED' }, include: { publishedRevision: true } })
    if (!gallery?.publishedRevision?.publicSnapshot) throw new DomainError('GALLERY_NOT_FOUND', 'Gallery not found', 404)
    return { ...this.publicSnapshot(gallery.publishedRevision.publicSnapshot, gallery.publishedRevision), publishedAt: gallery.publishedAt?.toISOString() ?? null, available: true }
  }

  async listForAdmin(actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const actor = await requireLiveAdmin(tx, actorId)
      const rows = await tx.gallery.findMany({ where: actor.adminLevel === AdminLevel.OWNER ? {} : { centerId: actor.adminCenterId! }, include: { workingRevision: true }, orderBy: { createdAt: 'desc' } })
      return { items: await Promise.all(rows.map((row) => this.admin(tx, row))) }
    })
  }

  async detailForAdmin(actorId: string, galleryId: string) {
    return this.prisma.$transaction(async (tx) => {
      const actor = await requireLiveAdmin(tx, actorId)
      await this.lock(tx, galleryId)
      const gallery = await tx.gallery.findUnique({ where: { id: galleryId }, include: { workingRevision: true } })
      if (!gallery?.workingRevision) throw new DomainError('GALLERY_NOT_FOUND', 'Gallery not found', 404)
      requireLiveAdminScope(actor, gallery.centerId, () => this.scopeError())
      return this.admin(tx, gallery)
    })
  }

  private lock(tx: Prisma.TransactionClient, id: string) { return tx.$queryRaw(Prisma.sql`SELECT "id" FROM "galleries" WHERE "id" = ${id}::uuid FOR UPDATE`) }
  private lockAttachments(tx: Prisma.TransactionClient, ids: string[]) { return tx.$queryRaw(Prisma.sql`SELECT "id" FROM "media_attachments" WHERE "id" IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))}) FOR UPDATE`) }
  private ids(value: unknown) { return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [] }
  private conflict() { return new DomainError('GALLERY_VERSION_CONFLICT', 'Gallery changed; refresh and retry', 409) }
  private scopeError() { return new DomainError('GALLERY_CENTER_SCOPE_REQUIRED', 'Gallery is outside administrator center scope', 403) }
  private async admin(tx: Prisma.TransactionClient, gallery: any) {
    const r = gallery.workingRevision
    const detailAttachmentIds = this.ids(r.detailAttachmentIds)
    const ids = [r.coverAttachmentId, ...detailAttachmentIds].filter((id): id is string => typeof id === 'string')
    const attachments = ids.length ? await tx.mediaAttachment.findMany({ where: { id: { in: ids } }, include: { asset: true, upload: true } }) : []
    const byId = new Map(attachments.map((attachment) => [attachment.id, attachment]))
    const toAdminAttachment = (id: string | null | undefined) => {
      if (!id) return null
      const attachment = byId.get(id)
      if (!attachment) return { id }
      return {
        id: attachment.id, ownerType: attachment.ownerType.toLowerCase(), ownerId: attachment.ownerId, centerId: attachment.centerId,
        role: attachment.role.toLowerCase(), kind: attachment.kind.toLowerCase(), title: attachment.title, caption: attachment.caption, alt: attachment.alt,
        aspect: attachment.aspect.toLowerCase(), sortOrder: attachment.sortOrder, status: attachment.status.toLowerCase(), version: attachment.version,
        uploadVersion: attachment.upload.version, url: `/api/v1/admin/uploads/${attachment.uploadId}/preview`,
        ...(attachment.asset.thumbnailObjectKey ? { thumbnailUrl: `/api/v1/admin/uploads/${attachment.uploadId}/thumbnail` } : {}),
      }
    }
    return { id: gallery.id, centerId: gallery.centerId, slug: gallery.slug, status: gallery.status.toLowerCase(), version: gallery.version, publishedAt: gallery.publishedAt?.toISOString() ?? null, title: r.title, category: r.category, year: r.year, description: r.description, team: r.team, coverAttachmentId: r.coverAttachmentId, detailAttachmentIds, cover: toAdminAttachment(r.coverAttachmentId), details: detailAttachmentIds.map((id) => toAdminAttachment(id)).filter(Boolean), revisionNumber: r.revisionNumber }
  }
  private publicSnapshot(value: unknown, revision: any) {
    const snapshot = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
    return { ...snapshot, category: typeof snapshot.category === 'string' ? snapshot.category : revision.category, year: typeof snapshot.year === 'string' ? snapshot.year : revision.year }
  }
  private publicListSnapshot(value: unknown, revision: any) {
    const snapshot = this.publicSnapshot(value, revision) as Record<string, unknown>
    const details = Array.isArray(snapshot.details) ? snapshot.details : []
    const { details: _details, ...summary } = snapshot
    return { ...summary, detailCount: details.length }
  }
}

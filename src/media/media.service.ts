import { Injectable } from '@nestjs/common'
import { AccountStatus, AdminLevel, MediaAspect, MediaKind, MediaOwnerType, MediaRole, Prisma, ResourceAccess } from '@prisma/client'
import { AuditService } from '../audit/audit.service'
import { accountCapabilities } from '../auth/account-capabilities'
import { DomainError } from '../common/errors/domain-error'
import { PrismaService } from '../prisma/prisma.service'
import type { CreateMediaAttachmentDto, UpdateMediaAttachmentDto } from './dto/media-attachment.dto'

interface Actor { id: string; requestId: string }
const ownerTypes = {
  content: MediaOwnerType.CONTENT, portal_home: MediaOwnerType.PORTAL_HOME, portal_join: MediaOwnerType.PORTAL_JOIN,
  project: MediaOwnerType.PROJECT, activity: MediaOwnerType.ACTIVITY, gallery: MediaOwnerType.GALLERY, resource: MediaOwnerType.RESOURCE,
}
const portalOwnerTypes = new Set(['portal_home', 'portal_join'])
const portalSystemCenterSlug = () => process.env.PORTAL_SYSTEM_CENTER_SLUG?.trim() || 'baize-development'
const roles = { cover: MediaRole.COVER, detail: MediaRole.DETAIL, visual: MediaRole.VISUAL }
const aspects = { landscape: MediaAspect.LANDSCAPE, portrait: MediaAspect.PORTRAIT, wide: MediaAspect.WIDE }

@Injectable()
export class MediaService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  bind(actor: Actor, input: CreateMediaAttachmentDto) {
    return this.prisma.$transaction(async (tx) => {
      const account = await tx.account.findUnique({ where: { id: actor.id }, select: { status: true, adminLevel: true, adminCenterId: true, mustChangePassword: true } })
      if (!account || account.status !== AccountStatus.ENABLED || account.mustChangePassword || account.adminLevel === AdminLevel.MEMBER) throw this.forbidden()
      const upload = await tx.upload.findUnique({ where: { id: input.uploadId }, include: { asset: true, attachment: true } })
      if (!upload || (account.adminLevel !== AdminLevel.OWNER && (account.adminCenterId !== upload.centerId || upload.createdByAccountId !== actor.id))) {
        throw new DomainError('UPLOAD_NOT_FOUND', 'Upload not found', 404)
      }
      if (upload.attachment) throw new DomainError('MEDIA_ATTACHMENT_ALREADY_BOUND', 'Upload is already bound', 409)
      if (upload.purpose === 'ASSESSMENT_GROUP_CODE' || upload.asset?.purpose === 'ASSESSMENT_GROUP_CODE') throw new DomainError('PRIVATE_MEDIA_BINDING_FORBIDDEN', 'Private group codes cannot be bound to public content', 403)
      if (upload.version !== input.expectedUploadVersion) throw new DomainError('UPLOAD_VERSION_CONFLICT', 'Upload changed; refresh and retry', 409)
      if (upload.status !== 'READY' || upload.asset?.status !== 'READY') throw new DomainError('MEDIA_NOT_READY', 'Media is not ready', 422)
      const centerId = portalOwnerTypes.has(input.ownerType)
        ? await this.portalSystemCenterId(tx)
        : input.centerId
      if (!centerId || upload.centerId !== centerId || (account.adminLevel !== AdminLevel.OWNER && account.adminCenterId !== centerId)) throw this.ownerScope()
      await this.assertOwner(tx, account, input, centerId)
      if ((upload.kind === MediaKind.IMAGE ? 'image' : 'video') !== input.kind) throw new DomainError('MEDIA_KIND_MISMATCH', 'Attachment kind does not match upload', 422)

      const attachment = await tx.mediaAttachment.create({
        data: {
          uploadId: upload.id, assetId: upload.asset.id, centerId,
          ownerType: ownerTypes[input.ownerType], ownerId: input.ownerId,
          role: roles[input.role], kind: upload.kind, title: input.title.trim(), caption: input.caption.trim(),
          alt: input.ownerType === 'activity' || input.ownerType === 'gallery' ? null : this.requiredAlt(input.alt),
          aspect: aspects[input.aspect], sortOrder: input.sortOrder,
        },
        include: { asset: true },
      })
      const changedUpload = await tx.upload.update({ where: { id: upload.id }, data: { version: { increment: 1 } } })
      await this.audit.record(tx, {
        actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'media.attachment.bound',
        targetType: 'MediaAttachment', targetId: attachment.id,
        after: { centerId: attachment.centerId, ownerType: input.ownerType, ownerId: input.ownerId, role: input.role, version: attachment.version },
        requestId: actor.requestId,
      })
      return this.adminResponse(attachment, changedUpload.version)
    })
  }

  async update(actor: Actor, id: string, input: UpdateMediaAttachmentDto) {
    return this.prisma.$transaction(async (tx) => {
      const account = await tx.account.findUnique({ where: { id: actor.id }, select: { status: true, adminLevel: true, adminCenterId: true, mustChangePassword: true } })
      if (!account || account.status !== AccountStatus.ENABLED || account.mustChangePassword || account.adminLevel === AdminLevel.MEMBER) throw this.forbidden()
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "media_attachments" WHERE "id" = ${id}::uuid FOR UPDATE`)
      const attachment = await tx.mediaAttachment.findUnique({ where: { id }, include: { asset: true, upload: true } })
      if (!attachment) throw new DomainError('MEDIA_ATTACHMENT_NOT_FOUND', 'Media attachment not found', 404)
      if (account.adminLevel !== AdminLevel.OWNER && account.adminCenterId !== attachment.centerId) throw this.ownerScope()
      if ((attachment.ownerType === MediaOwnerType.PORTAL_HOME || attachment.ownerType === MediaOwnerType.PORTAL_JOIN)
        && !accountCapabilities(account).includes('portal.configure')) throw this.ownerScope()
      if (attachment.version !== input.expectedVersion) throw new DomainError('MEDIA_ATTACHMENT_VERSION_CONFLICT', 'Media attachment changed; refresh and retry', 409)
      const saved = await tx.mediaAttachment.update({
        where: { id },
        data: {
          ...(input.title !== undefined ? { title: input.title.trim() } : {}),
          ...(input.caption !== undefined ? { caption: input.caption.trim() } : {}),
          ...(input.alt !== undefined && attachment.ownerType !== MediaOwnerType.ACTIVITY && attachment.ownerType !== MediaOwnerType.GALLERY
            ? { alt: input.alt.trim() } : {}),
          ...(input.aspect !== undefined ? { aspect: aspects[input.aspect] } : {}),
          ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
          version: { increment: 1 },
        },
        include: { asset: true, upload: true },
      })
      await this.audit.record(tx, {
        actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'media.attachment.updated', targetType: 'MediaAttachment', targetId: id,
        before: { version: attachment.version, title: attachment.title, caption: attachment.caption, alt: attachment.alt, aspect: attachment.aspect, sortOrder: attachment.sortOrder },
        after: { version: saved.version, title: saved.title, caption: saved.caption, alt: saved.alt, aspect: saved.aspect, sortOrder: saved.sortOrder }, requestId: actor.requestId,
      })
      return this.adminResponse(saved, saved.upload.version)
    })
  }

  async publicVariant(publicToken: string, thumbnail = false) {
    const asset = await this.prisma.mediaAsset.findUnique({ where: { publicToken } })
    if (!asset || asset.status !== 'READY' || asset.purpose === 'ASSESSMENT_GROUP_CODE') throw new DomainError('MEDIA_NOT_FOUND', 'Media not found', 404)
    const approvedAvatar = await this.prisma.person.findFirst({
      where: {
        avatarAssetId: asset.id,
        status: 'FORMAL_MEMBER',
        membership: { is: { endedAt: null, centerId: asset.centerId, center: { is: { active: true } } } },
      },
      select: { id: true },
    })
    if (approvedAvatar) {
      return { objectKey: thumbnail ? asset.thumbnailObjectKey ?? asset.safeObjectKey : asset.safeObjectKey, mimeType: asset.mimeType }
    }
    const now = new Date()
    const [contentReference, portalReference, projectReference, activityReference, galleryReference] = await Promise.all([
      this.prisma.contentPublishedMediaReference.findFirst({
        where: {
          assetId: asset.id,
          revision: {
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
            publishedFor: { is: { status: { not: 'OFFLINE' } } },
          },
        },
        select: { assetId: true },
      }),
      this.prisma.portalPublishedMediaReference.findFirst({
        where: { assetId: asset.id, revision: { publication: { isNot: null } } },
        select: { assetId: true },
      }),
      this.prisma.projectPublishedMediaReference.findFirst({
        where: { assetId: asset.id, revision: { publishedFor: { is: { status: 'PUBLISHED' } } } },
        select: { assetId: true },
      }),
      this.prisma.activityPublishedMediaReference.findFirst({
        where: { assetId: asset.id, revision: { publishedFor: { is: { status: 'PUBLISHED' } } } },
        select: { assetId: true },
      }),
      this.prisma.galleryPublishedMediaReference.findFirst({
        where: { assetId: asset.id, revision: { publishedFor: { is: { status: 'PUBLISHED' } } } },
        select: { assetId: true },
      }),
    ])
    if (!contentReference && !portalReference && !projectReference && !activityReference
      && !galleryReference
      && !await this.findRollingPublicationReference(asset.id, publicToken, now)) {
      throw new DomainError('MEDIA_NOT_FOUND', 'Media not found', 404)
    }
    return { objectKey: thumbnail ? asset.thumbnailObjectKey ?? asset.safeObjectKey : asset.safeObjectKey, mimeType: asset.mimeType }
  }

  private async findRollingPublicationReference(assetId: string, publicToken: string, now: Date) {
    const publicUrls = new Set([
      `/api/v1/public/media/${publicToken}`,
      `/api/v1/public/media/${publicToken}/thumbnail`,
    ])
    const [contentDocuments, portalPublication, galleries, resources] = await Promise.all([
      this.prisma.contentDocument.findMany({
        where: {
          status: { not: 'OFFLINE' },
          publishedRevisionId: { not: null },
          publishedRevision: { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
        },
        select: { publishedRevision: { select: { id: true, publishedBlocks: true } } },
      }),
      this.prisma.portalPublication.findUnique({
        where: { key: 'global' },
        select: { revision: { select: { id: true, publishedVisuals: true } } },
      }),
      this.prisma.gallery.findMany({ where: { status: 'PUBLISHED', publishedRevisionId: { not: null } }, select: { publishedRevision: { select: { publicSnapshot: true } } } }),
      this.prisma.resource.findMany({ where: { status: 'PUBLISHED', publishedVersionId: { not: null }, publishedVersion: { access: ResourceAccess.PUBLIC } }, select: { publishedVersion: { select: { publicSnapshot: true } } } }),
    ])

    const contentRevision = contentDocuments.map((document) => document.publishedRevision).find((revision) =>
      revision && this.snapshotReferencesPublicUrl(revision.publishedBlocks, publicUrls),
    )
    if (contentRevision) {
      await this.prisma.contentPublishedMediaReference.createMany({
        data: [{ revisionId: contentRevision.id, assetId }], skipDuplicates: true,
      })
      return true
    }
    if (portalPublication
      && this.snapshotReferencesPublicUrl(portalPublication.revision.publishedVisuals, publicUrls)) {
      await this.prisma.portalPublishedMediaReference.createMany({
        data: [{ revisionId: portalPublication.revision.id, assetId }], skipDuplicates: true,
      })
      return true
    }
    if (galleries.some((gallery) => gallery.publishedRevision && this.snapshotReferencesPublicUrl(gallery.publishedRevision.publicSnapshot, publicUrls))) return true
    if (resources.some((resource) => resource.publishedVersion && this.snapshotReferencesPublicUrl(resource.publishedVersion.publicSnapshot, publicUrls))) return true
    return false
  }

  private snapshotReferencesPublicUrl(snapshot: unknown, publicUrls: Set<string>): boolean {
    if (Array.isArray(snapshot)) return snapshot.some((candidate) => this.snapshotReferencesPublicUrl(candidate, publicUrls))
    if (!snapshot || typeof snapshot !== 'object') return false
    const visual = snapshot as Record<string, unknown>
    if (publicUrls.has(visual.url as string) || publicUrls.has(visual.thumbnailUrl as string)) return true
    return Object.values(visual).some((candidate) => this.snapshotReferencesPublicUrl(candidate, publicUrls))
  }

  async validateOwnedAttachments(tx: Prisma.TransactionClient, centerId: string | null, ownerId: string, blocks: unknown[], requireReady: boolean) {
    const ids = blocks.flatMap((candidate) => {
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return []
      const block = candidate as Record<string, unknown>
      if (block.type !== 'image') return []
      if (typeof block.attachmentId !== 'string') throw new DomainError('MEDIA_ATTACHMENT_REQUIRED', 'Published images require an owned attachment', 422)
      return [block.attachmentId]
    })
    if (!ids.length) return new Map<string, any>()
    const attachments = await tx.mediaAttachment.findMany({ where: { id: { in: ids } }, include: { asset: true } })
    const byId = new Map(attachments.map((attachment) => [attachment.id, attachment]))
    for (const id of ids) {
      const attachment = byId.get(id)
      if (!attachment || attachment.ownerType !== MediaOwnerType.CONTENT || attachment.ownerId !== ownerId || attachment.centerId !== centerId) {
        throw this.ownerScope()
      }
      if (requireReady && (attachment.status !== 'READY' || attachment.asset.status !== 'READY')) throw new DomainError('MEDIA_NOT_READY', 'Media is not ready', 422)
    }
    return byId
  }

  async recordContentPublication(tx: Prisma.TransactionClient, revisionId: string, attachments: Map<string, any>) {
    const assetIds = [...new Set([...attachments.values()].map((attachment) => attachment.assetId as string))]
    if (assetIds.length) await tx.contentPublishedMediaReference.createMany({
      data: assetIds.map((assetId) => ({ revisionId, assetId })), skipDuplicates: true,
    })
  }

  async recordPortalPublication(
    tx: Prisma.TransactionClient,
    revisionId: string,
    visuals: Record<string, { attachmentId?: string; alt?: string }>,
  ) {
    const attachmentIds = Object.values(visuals).flatMap((visual) => visual.attachmentId ? [visual.attachmentId] : [])
    if (!attachmentIds.length) return
    const attachments = await tx.mediaAttachment.findMany({ where: { id: { in: attachmentIds } }, select: { assetId: true } })
    await tx.portalPublishedMediaReference.createMany({
      data: [...new Set(attachments.map((attachment) => attachment.assetId))].map((assetId) => ({ revisionId, assetId })),
      skipDuplicates: true,
    })
  }

  async validatePublicationAttachments(
    tx: Prisma.TransactionClient,
    ownerType: typeof MediaOwnerType.PROJECT | typeof MediaOwnerType.ACTIVITY | typeof MediaOwnerType.GALLERY,
    centerId: string,
    ownerId: string,
    coverAttachmentId: string | null,
    detailAttachmentIds: string[],
    requireReady: boolean,
  ) {
    if (!coverAttachmentId) throw new DomainError(
      ownerType === MediaOwnerType.PROJECT ? 'PROJECT_COVER_REQUIRED' : ownerType === MediaOwnerType.ACTIVITY ? 'ACTIVITY_COVER_REQUIRED' : 'GALLERY_COVER_REQUIRED',
      'Exactly one image cover is required', 422,
    )
    const ids = [coverAttachmentId, ...detailAttachmentIds]
    if (new Set(ids).size !== ids.length) throw new DomainError('MEDIA_ATTACHMENT_DUPLICATE', 'Media attachments must be unique', 422)
    const maxDetails = ownerType === MediaOwnerType.GALLERY ? 20 : ownerType === MediaOwnerType.ACTIVITY ? 6 : 50
    if (detailAttachmentIds.length > maxDetails) throw new DomainError('MEDIA_DETAIL_LIMIT_EXCEEDED', `At most ${maxDetails} detail attachments are allowed`, 422)
    await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "media_attachments" WHERE "id" IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))}) FOR UPDATE`)
    const attachments = await tx.mediaAttachment.findMany({ where: { id: { in: ids } }, include: { asset: true } })
    const byId = new Map(attachments.map((attachment) => [attachment.id, attachment]))
    for (const id of ids) {
      const attachment = byId.get(id)
      if (!attachment || attachment.ownerType !== ownerType || attachment.ownerId !== ownerId || attachment.centerId !== centerId) throw this.ownerScope()
      if (requireReady && (attachment.status !== 'READY' || attachment.asset.status !== 'READY')) throw new DomainError('MEDIA_NOT_READY', 'Media is not ready', 422)
    }
    const cover = byId.get(coverAttachmentId)!
    if (cover.role !== MediaRole.COVER || cover.kind !== MediaKind.IMAGE) throw new DomainError('MEDIA_COVER_INVALID', 'Cover must be an image cover attachment', 422)
    const requiresAccessibilityMetadata = ownerType !== MediaOwnerType.ACTIVITY && ownerType !== MediaOwnerType.GALLERY
    if (requiresAccessibilityMetadata && !cover.alt?.trim()) throw new DomainError('MEDIA_COVER_INCOMPLETE', 'Cover media alt text is required', 422)
    for (const detailId of detailAttachmentIds) {
      const detail = byId.get(detailId)!
      const requiresTitle = ownerType === MediaOwnerType.PROJECT
      if (detail.role !== MediaRole.DETAIL || (requiresTitle && !detail.title.trim()) || (requiresAccessibilityMetadata && !detail.alt?.trim())) {
        throw new DomainError('MEDIA_DETAIL_INCOMPLETE', 'Detail media metadata is incomplete', 422)
      }
    }
    return byId
  }

  async validateResourceAttachment(tx: Prisma.TransactionClient, centerId: string, resourceId: string, attachmentId: string | null, requireReady: boolean) {
    if (!attachmentId) throw new DomainError('RESOURCE_ATTACHMENT_REQUIRED', 'Non-article resources require an owned safe variant attachment', 422)
    await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "media_attachments" WHERE "id" = ${attachmentId}::uuid FOR UPDATE`)
    const attachment = await tx.mediaAttachment.findUnique({ where: { id: attachmentId }, include: { asset: true } })
    if (!attachment || attachment.ownerType !== MediaOwnerType.RESOURCE || attachment.ownerId !== resourceId || attachment.centerId !== centerId) throw this.ownerScope()
    if (requireReady && (attachment.status !== 'READY' || attachment.asset.status !== 'READY')) throw new DomainError('MEDIA_NOT_READY', 'Resource safe variant is not ready', 422)
    if (attachment.role !== MediaRole.DETAIL || !attachment.title.trim() || !attachment.alt?.trim()) throw new DomainError('RESOURCE_VARIANT_INVALID', 'Resource safe variant metadata is incomplete', 422)
    return attachment
  }

  publicAttachment(attachment: any) {
    return {
      kind: attachment.kind === MediaKind.IMAGE ? 'image' : 'video',
      role: attachment.role === MediaRole.COVER ? 'cover' : 'detail',
      title: attachment.title, caption: attachment.caption,
      ...((attachment.ownerType !== MediaOwnerType.ACTIVITY && attachment.ownerType !== MediaOwnerType.GALLERY && attachment.alt != null) ? { alt: attachment.alt } : {}),
      aspect: attachment.aspect.toLowerCase(), sortOrder: attachment.sortOrder,
      url: `/api/v1/public/media/${attachment.asset.publicToken}`,
      ...(attachment.asset.thumbnailObjectKey ? { thumbnailUrl: `/api/v1/public/media/${attachment.asset.publicToken}/thumbnail` } : {}),
    }
  }

  async recordDomainPublication(
    tx: Prisma.TransactionClient,
    domain: 'project' | 'activity' | 'gallery',
    revisionId: string,
    attachments: Map<string, any>,
  ) {
    const data = [...new Set([...attachments.values()].map((attachment) => attachment.assetId as string))]
      .map((assetId) => ({ revisionId, assetId }))
    if (!data.length) return
    if (domain === 'project') await tx.projectPublishedMediaReference.createMany({ data, skipDuplicates: true })
    else if (domain === 'activity') await tx.activityPublishedMediaReference.createMany({ data, skipDuplicates: true })
    else await tx.galleryPublishedMediaReference.createMany({ data, skipDuplicates: true })
  }

  publicBlocks(blocks: unknown[], attachments: Map<string, any>) {
    return blocks.map((candidate) => {
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return candidate
      const block = candidate as Record<string, unknown>
      if (block.type !== 'image' || typeof block.attachmentId !== 'string') return block
      const attachment = attachments.get(block.attachmentId)
      if (!attachment) throw new DomainError('MEDIA_NOT_READY', 'Media is not ready', 422)
      return {
        type: 'image', url: `/api/v1/public/media/${attachment.asset.publicToken}`,
        ...(attachment.asset.thumbnailObjectKey ? { thumbnailUrl: `/api/v1/public/media/${attachment.asset.publicToken}/thumbnail` } : {}),
        alt: block.alt, ...(block.caption !== undefined ? { caption: block.caption } : {}),
      }
    })
  }

  async portalVisuals(
    tx: Prisma.TransactionClient,
    visuals: Record<string, { attachmentId?: string; alt?: string }>,
    requireReady: boolean,
  ) {
    const result: Record<string, { url: string; thumbnailUrl?: string; alt: string }> = {}
    const centerId = Object.values(visuals).some((visual) => Boolean(visual.attachmentId))
      ? await this.portalSystemCenterId(tx)
      : null
    for (const slot of ['home', 'join'] as const) {
      const visual = visuals[slot]
      if (!visual?.attachmentId) {
        if (requireReady && visual && !visual.alt?.trim()) throw new DomainError('MEDIA_NOT_READY', 'Portal visual alt text is required', 422)
        continue
      }
      const attachment = await tx.mediaAttachment.findUnique({ where: { id: visual.attachmentId }, include: { asset: true } })
      const expectedOwner = slot === 'home' ? MediaOwnerType.PORTAL_HOME : MediaOwnerType.PORTAL_JOIN
      if (!attachment || attachment.ownerType !== expectedOwner || attachment.ownerId !== 'global'
        || attachment.centerId !== centerId || attachment.role !== MediaRole.VISUAL) throw this.ownerScope()
      if (requireReady && (attachment.status !== 'READY' || attachment.asset.status !== 'READY' || !visual.alt?.trim())) {
        throw new DomainError('MEDIA_NOT_READY', 'Portal visual is not ready', 422)
      }
      if (requireReady) {
        result[slot] = {
          url: `/api/v1/public/media/${attachment.asset.publicToken}`,
          ...(attachment.asset.thumbnailObjectKey ? { thumbnailUrl: `/api/v1/public/media/${attachment.asset.publicToken}/thumbnail` } : {}),
          alt: visual.alt!.trim(),
        }
      }
    }
    return result
  }

  private async assertOwner(tx: Prisma.TransactionClient, account: any, input: CreateMediaAttachmentDto, centerId: string) {
    if (input.ownerType === 'content') {
      const document = await tx.contentDocument.findUnique({ where: { id: input.ownerId }, select: { centerId: true } })
      if (!document || document.centerId !== centerId) throw this.ownerScope()
      return
    }
    if (input.ownerType === 'project') {
      const project = await tx.project.findUnique({ where: { id: input.ownerId }, select: { centerId: true } })
      if (!project || project.centerId !== centerId) throw this.ownerScope()
      return
    }
    if (input.ownerType === 'activity') {
      const activity = await tx.activity.findUnique({ where: { id: input.ownerId }, select: { centerId: true } })
      if (!activity || activity.centerId !== centerId) throw this.ownerScope()
      return
    }
    if (input.ownerType === 'gallery') {
      const gallery = await tx.gallery.findUnique({ where: { id: input.ownerId }, select: { centerId: true } })
      if (!gallery || gallery.centerId !== centerId) throw this.ownerScope()
      return
    }
    if (input.ownerType === 'resource') {
      const resource = await tx.resource.findUnique({ where: { id: input.ownerId }, select: { centerId: true } })
      if (!resource || resource.centerId !== centerId) throw this.ownerScope()
      return
    }
    if (input.ownerId !== 'global' || !accountCapabilities(account).includes('portal.configure')) throw this.ownerScope()
    if (input.role !== 'visual') throw this.ownerScope()
  }

  private async portalSystemCenterId(tx: Prisma.TransactionClient): Promise<string> {
    const center = await tx.center.findUnique({ where: { slug: portalSystemCenterSlug() }, select: { id: true, active: true } })
    if (!center?.active) throw new DomainError('PORTAL_SYSTEM_CENTER_NOT_CONFIGURED', 'Portal system center is not configured', 503)
    return center.id
  }

  adminAttachment(attachment: any) {
    if (!attachment) return null
    return {
      id: attachment.id, ownerType: attachment.ownerType.toLowerCase(), ownerId: attachment.ownerId,
      centerId: attachment.centerId, role: attachment.role.toLowerCase(), kind: attachment.kind.toLowerCase(),
      title: attachment.title, caption: attachment.caption,
      ...((attachment.ownerType !== MediaOwnerType.ACTIVITY && attachment.ownerType !== MediaOwnerType.GALLERY && attachment.alt != null) ? { alt: attachment.alt } : {}),
      aspect: attachment.aspect.toLowerCase(),
      sortOrder: attachment.sortOrder, status: attachment.status.toLowerCase(), version: attachment.version,
      uploadVersion: attachment.upload?.version ?? 1,
      url: `/api/v1/admin/uploads/${attachment.uploadId}/preview`,
      ...(attachment.asset.thumbnailObjectKey ? { thumbnailUrl: `/api/v1/admin/uploads/${attachment.uploadId}/thumbnail` } : {}),
    }
  }

  private adminResponse(attachment: any, uploadVersion: number) {
    return this.adminAttachment({ ...attachment, upload: { version: uploadVersion }, asset: attachment.asset })
  }

  private forbidden() { return new DomainError('PORTAL_CONTENT_PERMISSION_REQUIRED', 'Media permission is required', 403) }
  private ownerScope() { return new DomainError('MEDIA_OWNER_SCOPE_MISMATCH', 'Media owner is outside the permitted scope', 403) }
  private requiredAlt(value: string | undefined) {
    const alt = value?.trim()
    if (!alt) throw new DomainError('MEDIA_ALT_REQUIRED', 'Accessibility alt text is required for this media owner', 422)
    return alt
  }
}

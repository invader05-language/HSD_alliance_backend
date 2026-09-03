import { Injectable } from '@nestjs/common'
import { AccountStatus, AdminLevel, ContentKind, ContentStatus, MediaOwnerType, Prisma, type ContentRevision } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { AuditService } from '../audit/audit.service'
import { DomainError } from '../common/errors/domain-error'
import { PrismaService } from '../prisma/prisma.service'
import { MediaService } from '../media/media.service'
import { RECRUITMENT_AUTOMATION_ACTOR_ID } from './content.constants'
import { toAdminContent, toAdminContentActor, toAdminContentSummary, toPublicContent } from './content.mapper'
import { validateContentFields } from './content-validation'
import type { ContentCommandDto, PublishContentDto } from './dto/content-command.dto'
import type { ContentKindInput, CreateContentDto } from './dto/create-content.dto'
import type { ReasonedContentCommandDto } from './dto/content-command.dto'
import type { UpdateContentDto } from './dto/update-content.dto'
import type { ListAdminContentDto } from './dto/list-admin-content.dto'

interface MutationActor { id: string; requestId: string }
interface SystemContentDraftActor extends MutationActor {
  automation: 'recruitment-flash-draft' | 'activity-registration-flash-draft'
}
interface SystemFlashDraftInput {
  slug: string
  title: string
  tag: string
  internalTarget: string
}
interface ContentAccess { owner: boolean; centerId: string | null }
type ContentRevisionFields = Pick<
  CreateContentDto,
  'kind' | 'title' | 'summary' | 'tag' | 'internalTarget' | 'expiresAt' | 'blocks' | 'internalNote'
>

const prismaKind: Record<ContentKindInput, ContentKind> = {
  flash: ContentKind.FLASH,
  article: ContentKind.ARTICLE,
  notice: ContentKind.NOTICE,
}

const adminContentSummarySelect = {
  id: true,
  publicId: true,
  centerId: true,
  slug: true,
  kind: true,
  status: true,
  version: true,
  createdByAccountId: true,
  createdAt: true,
  updatedAt: true,
  publishedAt: true,
  offlineAt: true,
  workingRevision: { select: { revisionNumber: true, title: true, summary: true } },
} satisfies Prisma.ContentDocumentSelect

const adminContentDetailSelect = {
  id: true,
  publicId: true,
  centerId: true,
  slug: true,
  kind: true,
  status: true,
  version: true,
  createdByAccountId: true,
  rejectionReason: true,
  publishedAt: true,
  offlineAt: true,
  offlineReason: true,
  createdAt: true,
  updatedAt: true,
  workingRevision: {
    select: {
      revisionNumber: true,
      title: true,
      summary: true,
      tag: true,
      internalTarget: true,
      expiresAt: true,
      blocks: true,
      internalNote: true,
    },
  },
  publishedRevision: { select: { revisionNumber: true } },
} satisfies Prisma.ContentDocumentSelect

export { RECRUITMENT_AUTOMATION_ACTOR_ID } from './content.constants'

@Injectable()
export class ContentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly media: MediaService,
  ) {}

  createManualContentDraft(actor: MutationActor, input: CreateContentDto) {
    validateContentFields(input)
    return this.prisma.$transaction(async (tx) => {
      const access = await this.requireActor(tx, actor.id, false)
      this.assertCreateScope(access, input.centerId)
      const slug = input.slug?.trim() || await this.generateSlug(tx, input.title)
      return this.createDraft(tx, actor, 'ACCOUNT', input.centerId, { ...input, slug })
    })
  }

  createSystemFlashDraft(
    tx: Prisma.TransactionClient,
    actor: SystemContentDraftActor,
    input: SystemFlashDraftInput,
  ) {
    if (actor.id !== RECRUITMENT_AUTOMATION_ACTOR_ID
      || !['recruitment-flash-draft', 'activity-registration-flash-draft'].includes(actor.automation)) {
      throw this.permissionRequired()
    }
    const draft: ContentRevisionFields & { slug: string } = {
      slug: input.slug,
      kind: 'flash',
      title: input.title,
      tag: input.tag,
      internalTarget: input.internalTarget,
      blocks: [{ type: 'paragraph', text: input.title }],
    }
    validateContentFields(draft)
    return this.createDraft(tx, actor, 'SYSTEM', null, draft)
  }

  updateContentDraft(actor: MutationActor, documentId: string, input: UpdateContentDto) {
    return this.prisma.$transaction(async (tx) => {
      const access = await this.requireActor(tx, actor.id, false)
      const document = await this.findWorking(tx, documentId, access)
      this.assertVersion(document.version, input.expectedVersion)
      if (document.status !== ContentStatus.DRAFT && document.status !== ContentStatus.PUBLISHED) {
        throw this.invalidTransition()
      }
      const merged = this.mergeRevision(document.kind, document.workingRevision, input)
      validateContentFields(merged)
      await this.media.validateOwnedAttachments(tx, document.centerId, document.id, merged.blocks, false)
      const claimed = await tx.contentDocument.updateMany({
        where: {
          id: document.id,
          version: document.version,
          status: { in: [ContentStatus.DRAFT, ContentStatus.PUBLISHED] },
        },
        data: {
          status: ContentStatus.DRAFT,
          version: { increment: 1 },
          rejectionReason: null,
          reviewSubmittedAt: null,
          reviewSubmittedById: null,
          approvedAt: null,
          approvedByAccountId: null,
        },
      })
      if (claimed.count !== 1) throw this.versionConflict()
      const revision = await tx.contentRevision.create({
        data: this.revisionData(document.id, document.workingRevision.revisionNumber + 1, actor.id, merged),
      })
      const saved = await tx.contentDocument.update({
        where: { id: document.id },
        data: { workingRevisionId: revision.id },
        include: { workingRevision: true, publishedRevision: true },
      })
      await this.recordMutation(tx, actor, 'content.draft.updated', document, document.workingRevision, saved, revision)
      return this.adminResponse(tx, saved)
    })
  }

  submitContentForReview(actor: MutationActor, documentId: string, input: ContentCommandDto) {
    return this.transition(actor, documentId, input, false, ContentStatus.DRAFT, ContentStatus.REVIEW, 'content.review.submitted', {
      rejectionReason: null,
      reviewSubmittedAt: new Date(),
      reviewSubmittedById: actor.id,
    })
  }

  returnContentToDraft(actor: MutationActor, documentId: string, input: ReasonedContentCommandDto) {
    return this.transition(actor, documentId, input, true, ContentStatus.REVIEW, ContentStatus.DRAFT, 'content.review.returned', {
      rejectionReason: input.reason.trim(),
      approvedAt: null,
      approvedByAccountId: null,
    }, input.reason.trim())
  }

  approveContentForPublication(actor: MutationActor, documentId: string, input: ContentCommandDto) {
    return this.transition(actor, documentId, input, true, ContentStatus.REVIEW, ContentStatus.PENDING_PUBLICATION, 'content.publication.approved', {
      approvedAt: new Date(),
      approvedByAccountId: actor.id,
    })
  }

  unpublishContent(actor: MutationActor, documentId: string, input: ReasonedContentCommandDto, now = new Date()) {
    return this.transition(actor, documentId, input, true, ContentStatus.PUBLISHED, ContentStatus.OFFLINE, 'content.offline', {
      offlineAt: now,
      offlineByAccountId: actor.id,
      offlineReason: input.reason.trim(),
    }, input.reason.trim())
  }

  async listAdminContent(actorId: string, query: ListAdminContentDto) {
    return this.prisma.$transaction(async (tx) => {
      const access = await this.requireActor(tx, actorId, false)
      if (!access.owner && query.centerId && query.centerId !== access.centerId) throw this.permissionRequired()
      const q = query.q?.trim()
      const where: Prisma.ContentDocumentWhereInput = {
        workingRevisionId: { not: null },
        centerId: access.owner ? query.centerId : access.centerId,
        ...(query.status ? { status: query.status.toUpperCase() as ContentStatus } : {}),
        ...(query.kind ? { kind: prismaKind[query.kind] } : {}),
        ...(q ? {
          OR: [
            { slug: { contains: q, mode: 'insensitive' } },
            { workingRevision: { is: { title: { contains: q, mode: 'insensitive' } } } },
            { workingRevision: { is: { summary: { contains: q, mode: 'insensitive' } } } },
          ],
        } : {}),
      }
      const total = await tx.contentDocument.count({ where })
      const documents = await tx.contentDocument.findMany({
        where,
        select: adminContentSummarySelect,
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      })
      const actors = await this.contentActors(tx, documents.map((document) => document.createdByAccountId))
      return {
        page: query.page,
        pageSize: query.pageSize,
        total,
        items: documents.flatMap((document) => document.workingRevision ? [toAdminContentSummary(
          { ...document, workingRevision: document.workingRevision },
          toAdminContentActor(document.createdByAccountId, actors.get(document.createdByAccountId)),
        )] : []),
      }
    })
  }

  async adminDetail(actorId: string, documentId: string) {
    return this.prisma.$transaction(async (tx) => {
      const access = await this.requireActor(tx, actorId, false)
      const document = await this.findAdminDetail(tx, documentId, access)
      return this.adminResponse(tx, document)
    })
  }

  publishContent(actor: MutationActor, documentId: string, input: PublishContentDto, now = new Date()) {
    return this.prisma.$transaction(async (tx) => {
      const access = await this.requireActor(tx, actor.id, true)
      const document = await tx.contentDocument.findUnique({
        where: { id: documentId },
        include: { workingRevision: true },
      })
      if (!document?.workingRevision) throw this.notFound()
      this.assertDocumentScope(access, document.centerId)
      this.assertVersion(document.version, input.expectedVersion)
      if (!input.confirmed || document.status !== ContentStatus.PENDING_PUBLICATION) {
        throw new DomainError('PORTAL_CONTENT_INVALID_TRANSITION', 'Content is not approved for publication', 422)
      }
      const attachments = await this.media.validateOwnedAttachments(
        tx, document.centerId, document.id, document.workingRevision.blocks as unknown[], true,
      )
      validateContentFields({
        kind: document.kind.toLowerCase() as 'flash' | 'article' | 'notice',
        title: document.workingRevision.title,
        summary: document.workingRevision.summary ?? undefined,
        tag: document.workingRevision.tag ?? undefined,
        internalTarget: document.workingRevision.internalTarget ?? undefined,
        blocks: document.workingRevision.blocks as unknown[],
      }, { forPublication: true })
      const publishedBlocks = this.media.publicBlocks(document.workingRevision.blocks as unknown[], attachments)
      await tx.contentRevision.update({
        where: { id: document.workingRevision.id },
        data: { publishedBlocks: publishedBlocks as Prisma.InputJsonValue },
      })
      await this.media.recordContentPublication(tx, document.workingRevision.id, attachments)
      const updated = await tx.contentDocument.updateMany({
        where: {
          id: document.id,
          version: document.version,
          status: ContentStatus.PENDING_PUBLICATION,
        },
        data: {
          status: ContentStatus.PUBLISHED,
          version: { increment: 1 },
          publishedRevisionId: document.workingRevision.id,
          publishedAt: now,
          publishedByAccountId: actor.id,
          rejectionReason: null,
          offlineAt: null,
          offlineByAccountId: null,
          offlineReason: null,
        },
      })
      if (updated.count !== 1) throw this.versionConflict()
      const saved = await tx.contentDocument.findUniqueOrThrow({
        where: { id: document.id }, include: { workingRevision: true, publishedRevision: true },
      })
      await this.audit.record(tx, {
        actorAccountId: actor.id,
        actorType: 'ACCOUNT',
        action: 'content.published',
        targetType: 'ContentDocument',
        targetId: document.id,
        before: this.auditSnapshot(document, document.workingRevision),
        after: this.auditSnapshot(saved, saved.workingRevision!),
        requestId: actor.requestId,
      })
      return this.adminResponse(tx, saved)
    })
  }

  publishContentDirect(actor: MutationActor, documentId: string, input: PublishContentDto, now = new Date()) {
    return this.prisma.$transaction(async (tx) => {
      const access = await this.requireActor(tx, actor.id, true)
      const document = await tx.contentDocument.findUnique({
        where: { id: documentId },
        include: { workingRevision: true },
      })
      if (!document?.workingRevision) throw this.notFound()
      this.assertDocumentScope(access, document.centerId)
      this.assertVersion(document.version, input.expectedVersion)
      if (!input.confirmed || document.status !== ContentStatus.DRAFT || document.createdByAccountId !== actor.id) {
        throw new DomainError('PORTAL_CONTENT_INVALID_TRANSITION', 'Only the owner-created draft can be published directly', 422)
      }
      const attachments = await this.media.validateOwnedAttachments(
        tx, document.centerId, document.id, document.workingRevision.blocks as unknown[], true,
      )
      validateContentFields({
        kind: document.kind.toLowerCase() as 'flash' | 'article' | 'notice',
        title: document.workingRevision.title,
        summary: document.workingRevision.summary ?? undefined,
        tag: document.workingRevision.tag ?? undefined,
        internalTarget: document.workingRevision.internalTarget ?? undefined,
        blocks: document.workingRevision.blocks as unknown[],
      }, { forPublication: true })
      const publishedBlocks = this.media.publicBlocks(document.workingRevision.blocks as unknown[], attachments)
      await tx.contentRevision.update({
        where: { id: document.workingRevision.id },
        data: { publishedBlocks: publishedBlocks as Prisma.InputJsonValue },
      })
      await this.media.recordContentPublication(tx, document.workingRevision.id, attachments)
      const updated = await tx.contentDocument.updateMany({
        where: { id: document.id, version: document.version, status: ContentStatus.DRAFT },
        data: {
          status: ContentStatus.PUBLISHED,
          version: { increment: 1 },
          publishedRevisionId: document.workingRevision.id,
          publishedAt: now,
          publishedByAccountId: actor.id,
          rejectionReason: null,
          offlineAt: null,
          offlineByAccountId: null,
          offlineReason: null,
        },
      })
      if (updated.count !== 1) throw this.versionConflict()
      const saved = await tx.contentDocument.findUniqueOrThrow({
        where: { id: document.id }, include: { workingRevision: true, publishedRevision: true },
      })
      await this.audit.record(tx, {
        actorAccountId: actor.id,
        actorType: 'ACCOUNT',
        action: 'content.published.direct',
        targetType: 'ContentDocument',
        targetId: document.id,
        before: this.auditSnapshot(document, document.workingRevision),
        after: this.auditSnapshot(saved, saved.workingRevision!),
        requestId: actor.requestId,
      })
      return this.adminResponse(tx, saved)
    })
  }

  async publicDetail(slug: string, now = new Date()) {
    const document = await this.prisma.contentDocument.findFirst({
      where: {
        slug,
        status: { not: ContentStatus.OFFLINE },
        kind: { in: [ContentKind.FLASH, ContentKind.ARTICLE, ContentKind.NOTICE] },
        publishedRevisionId: { not: null },
        publishedRevision: { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      },
      include: { publishedRevision: true },
    })
    if (!document) throw this.notPublic()
    const result = toPublicContent(document)
    if (!result) throw this.notPublic()
    return result
  }

  async publicList(now = new Date()) {
    const documents = await this.prisma.contentDocument.findMany({
      where: {
        status: { not: ContentStatus.OFFLINE },
        publishedRevisionId: { not: null },
        publishedRevision: { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      },
      include: { publishedRevision: true },
      orderBy: [{ publishedAt: 'desc' }, { slug: 'asc' }],
    })
    return { items: documents.map(toPublicContent).filter((item) => item !== null) }
  }

  private async transition(
    actor: MutationActor,
    documentId: string,
    input: ContentCommandDto,
    ownerOnly: boolean,
    from: ContentStatus,
    to: ContentStatus,
    action: string,
    extra: Prisma.ContentDocumentUpdateManyMutationInput,
    reason?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const access = await this.requireActor(tx, actor.id, ownerOnly)
      const document = await this.findWorking(tx, documentId, access)
      this.assertVersion(document.version, input.expectedVersion)
      if (document.status !== from) throw this.invalidTransition()
      if (to === ContentStatus.REVIEW || to === ContentStatus.PENDING_PUBLICATION) {
        validateContentFields({
          kind: document.kind.toLowerCase() as 'flash' | 'article' | 'notice',
          title: document.workingRevision.title,
          summary: document.workingRevision.summary ?? undefined,
          tag: document.workingRevision.tag ?? undefined,
          internalTarget: document.workingRevision.internalTarget ?? undefined,
          blocks: document.workingRevision.blocks as unknown[],
        }, { forPublication: true })
      }
      if (to === ContentStatus.REVIEW || to === ContentStatus.PENDING_PUBLICATION) {
        await this.media.validateOwnedAttachments(
          tx, document.centerId, document.id, document.workingRevision.blocks as unknown[], true,
        )
      }
      const updated = await tx.contentDocument.updateMany({
        where: { id: document.id, version: document.version },
        data: { status: to, version: { increment: 1 }, ...extra },
      })
      if (updated.count !== 1) throw this.versionConflict()
      const saved = await tx.contentDocument.findUniqueOrThrow({
        where: { id: document.id }, include: { workingRevision: true, publishedRevision: true },
      })
      await this.recordMutation(tx, actor, action, document, document.workingRevision, saved, saved.workingRevision!, reason)
      return this.adminResponse(tx, saved)
    })
  }

  private async createDraft(
    tx: Prisma.TransactionClient,
    actor: MutationActor,
    actorType: 'ACCOUNT' | 'SYSTEM',
    centerId: string | null,
    input: ContentRevisionFields & { slug: string },
  ) {
    const document = await tx.contentDocument.create({
      data: {
        centerId,
        slug: input.slug,
        kind: prismaKind[input.kind],
        createdByAccountId: actor.id,
      },
    })
    const revision = await tx.contentRevision.create({
      data: this.revisionData(document.id, 1, actor.id, input),
    })
    const saved = await tx.contentDocument.update({
      where: { id: document.id },
      data: { workingRevisionId: revision.id },
      include: { workingRevision: true, publishedRevision: true },
    })
    await this.audit.record(tx, {
      ...(actorType === 'ACCOUNT' ? { actorAccountId: actor.id } : {}),
      actorType,
      action: 'content.draft.created',
      targetType: 'ContentDocument',
      targetId: document.id,
      after: this.auditSnapshot(saved, revision),
      requestId: actor.requestId,
    })
    return this.adminResponse(tx, saved)
  }

  private async generateSlug(tx: Prisma.TransactionClient, title: string) {
    const base = title
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 96) || 'item'
    const prefix = `content-${base}`
    for (let suffix = 0; suffix < 100; suffix += 1) {
      const candidate = `${prefix}${suffix ? `-${suffix}` : ''}`.slice(0, 120)
      const existing = await tx.contentDocument.findUnique({ where: { slug: candidate }, select: { id: true } })
      if (!existing) return candidate
    }
    return `content-${randomUUID().replaceAll('-', '').slice(0, 24)}`
  }

  private async findWorking(tx: Prisma.TransactionClient, documentId: string, access?: ContentAccess) {
    const document = await tx.contentDocument.findUnique({
      where: { id: documentId }, include: { workingRevision: true, publishedRevision: true },
    })
    if (!document?.workingRevision) throw this.notFound()
    if (access) this.assertDocumentScope(access, document.centerId)
    return document as typeof document & { workingRevision: ContentRevision }
  }

  private async findAdminDetail(tx: Prisma.TransactionClient, documentId: string, access: ContentAccess) {
    const document = await tx.contentDocument.findUnique({
      where: { id: documentId }, select: adminContentDetailSelect,
    })
    if (!document?.workingRevision) throw this.notFound()
    this.assertDocumentScope(access, document.centerId)
    return document
  }

  private mergeRevision(
    kind: ContentKind,
    revision: ContentRevision,
    input: UpdateContentDto,
  ): ContentRevisionFields {
    return {
      kind: kind.toLowerCase() as ContentKindInput,
      title: input.title ?? revision.title,
      summary: input.summary ?? revision.summary ?? undefined,
      tag: input.tag ?? revision.tag ?? undefined,
      internalTarget: input.internalTarget ?? revision.internalTarget ?? undefined,
      expiresAt: input.expiresAt ?? revision.expiresAt?.toISOString(),
      blocks: input.blocks ?? revision.blocks as unknown[],
      internalNote: input.internalNote ?? revision.internalNote ?? undefined,
    }
  }

  private async requireActor(
    tx: Prisma.TransactionClient,
    accountId: string,
    ownerOnly: boolean,
  ): Promise<ContentAccess> {
    const account = await tx.account.findUnique({
      where: { id: accountId },
      select: { status: true, adminLevel: true, adminCenterId: true, mustChangePassword: true },
    })
    const isOwner = account?.status === AccountStatus.ENABLED
      && !account.mustChangePassword
      && account.adminLevel === AdminLevel.OWNER
    const isAdmin = account?.status === AccountStatus.ENABLED
      && !account.mustChangePassword
      && account.adminLevel === AdminLevel.ADMIN
      && account.adminCenterId !== null
    if ((ownerOnly && !isOwner) || (!ownerOnly && !isOwner && !isAdmin)) {
      throw this.permissionRequired()
    }
    return { owner: isOwner, centerId: account?.adminCenterId ?? null }
  }

  private async contentActors(tx: Prisma.TransactionClient, accountIds: string[]) {
    const uniqueIds = [...new Set(accountIds.filter((id) => id !== RECRUITMENT_AUTOMATION_ACTOR_ID))]
    if (uniqueIds.length === 0) return new Map()
    const accounts = await tx.account.findMany({
      where: { id: { in: uniqueIds } },
      select: { id: true, username: true, person: { select: { name: true } } },
    })
    return new Map(accounts.map((account) => [account.id, account]))
  }

  private async adminResponse(tx: Prisma.TransactionClient, document: Parameters<typeof toAdminContent>[0]) {
    const actors = await this.contentActors(tx, [document.createdByAccountId])
    const response = toAdminContent(
      document,
      toAdminContentActor(document.createdByAccountId, actors.get(document.createdByAccountId)),
    )
    const workingRevision = response.workingRevision
    const blocks = Array.isArray(workingRevision?.blocks) ? workingRevision.blocks as unknown[] : []
    if (!workingRevision || blocks.length === 0) return response
    const attachmentIds: string[] = blocks.flatMap((candidate: unknown): string[] => {
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return []
      const block = candidate as { type?: unknown; attachmentId?: unknown }
      return block.type === 'image' && typeof block.attachmentId === 'string' ? [block.attachmentId] : []
    })
    if (!attachmentIds.length) return response
    const attachments = await tx.mediaAttachment.findMany({
      where: { id: { in: [...new Set(attachmentIds)] }, ownerType: MediaOwnerType.CONTENT, ownerId: document.id },
      include: { asset: true, upload: true },
    })
    const byId = new Map(attachments.map((attachment) => [attachment.id, attachment]))
    workingRevision.blocks = blocks.map((candidate: unknown) => {
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return candidate
      const block = candidate as { type?: unknown; attachmentId?: unknown }
      if (block.type !== 'image' || typeof block.attachmentId !== 'string') return candidate
      const attachment = byId.get(block.attachmentId)
      const preview = attachment ? this.media.adminAttachment(attachment) : undefined
      return preview ? { ...candidate, url: preview.url, ...(preview.thumbnailUrl ? { thumbnailUrl: preview.thumbnailUrl } : {}) } : candidate
    }) as Prisma.JsonArray
    return response
  }

  private assertCreateScope(access: ContentAccess, centerId: string) {
    if (!access.owner && access.centerId !== centerId) throw this.permissionRequired()
  }

  private assertDocumentScope(access: ContentAccess, centerId: string | null) {
    if (!access.owner && access.centerId !== centerId) throw this.permissionRequired()
  }

  private permissionRequired() {
    return new DomainError('PORTAL_CONTENT_PERMISSION_REQUIRED', 'Content permission is required', 403)
  }

  private assertVersion(actual: number, expected: number | undefined) {
    if (expected === undefined || actual !== expected) {
      throw new DomainError('PORTAL_CONTENT_VERSION_CONFLICT', 'Content changed; refresh and retry', 409)
    }
  }

  private versionConflict() {
    return new DomainError('PORTAL_CONTENT_VERSION_CONFLICT', 'Content changed; refresh and retry', 409)
  }

  private revisionData(
    documentId: string,
    revisionNumber: number,
    actorId: string,
    input: ContentRevisionFields,
  ): Prisma.ContentRevisionUncheckedCreateInput {
    return {
      documentId,
      revisionNumber,
      title: input.title.trim(),
      summary: input.summary?.trim(),
      tag: input.tag?.trim(),
      internalTarget: input.internalTarget?.trim(),
      expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
      blocks: input.blocks as Prisma.InputJsonValue,
      internalNote: input.internalNote?.trim(),
      createdByAccountId: actorId,
    }
  }

  private auditSnapshot(document: { status: ContentStatus; version: number }, revision: ContentRevision) {
    return {
      status: document.status,
      version: document.version,
      revisionNumber: revision.revisionNumber,
      title: revision.title,
    }
  }

  private async recordMutation(
    tx: Prisma.TransactionClient,
    actor: MutationActor,
    action: string,
    beforeDocument: { id: string; status: ContentStatus; version: number },
    beforeRevision: ContentRevision,
    afterDocument: { id: string; status: ContentStatus; version: number },
    afterRevision: ContentRevision,
    reason?: string,
  ) {
    await this.audit.record(tx, {
      actorAccountId: actor.id,
      actorType: 'ACCOUNT',
      action,
      targetType: 'ContentDocument',
      targetId: afterDocument.id,
      before: this.auditSnapshot(beforeDocument, beforeRevision),
      after: this.auditSnapshot(afterDocument, afterRevision),
      reason,
      requestId: actor.requestId,
    })
  }

  private invalidTransition() {
    return new DomainError('PORTAL_CONTENT_INVALID_TRANSITION', 'Content cannot make this transition', 422)
  }

  private notFound() {
    return new DomainError('NOT_FOUND', 'Content was not found', 404)
  }

  private notPublic() {
    return new DomainError('PORTAL_SOURCE_NOT_PUBLIC', 'Content is not public', 404)
  }
}

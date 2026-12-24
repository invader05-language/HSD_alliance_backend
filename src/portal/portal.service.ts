import { Injectable, Optional } from '@nestjs/common'
import {
  AccountStatus,
  ContentKind,
  ContentStatus,
  PortalConfigurationEntityType,
  PortalConfigurationSlot,
  Prisma,
  PublicationStatus,
  ResourceAccess,
  ResourceAvailability,
} from '@prisma/client'
import { AuditService } from '../audit/audit.service'
import { accountCapabilities } from '../auth/account-capabilities'
import { DomainError } from '../common/errors/domain-error'
import { PrismaService } from '../prisma/prisma.service'
import { MediaService } from '../media/media.service'
import type { PublishPortalConfigurationDto, SavePortalConfigurationDto } from './dto/portal-command.dto'
import { toPortalContent, toPortalEntry } from './portal.mapper'

interface MutationActor { id: string; requestId: string }

const revisionEntries = {
  orderBy: [{ slot: 'asc' as const }, { position: 'asc' as const }],
}

const workingConfiguration = {
  workingRevision: { include: { entries: revisionEntries } },
} as const

type WorkingConfiguration = Prisma.PortalConfigurationDocumentGetPayload<{ include: typeof workingConfiguration }>
type RevisionEntry = NonNullable<WorkingConfiguration['workingRevision']>['entries'][number]
type PortalReference = Pick<RevisionEntry, 'slot' | 'position' | 'entityType' | 'sourceId'>

@Injectable()
export class PortalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Optional() private readonly media?: MediaService,
  ) {}

  readDraft(actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.requireCapability(tx, actorId, 'portal.configure')
      const document = await tx.portalConfigurationDocument.findUnique({
        where: { key: 'global' },
        include: workingConfiguration,
      })
      return document ? await this.toAdminConfiguration(document, tx) : this.emptyDraft()
    })
  }

  saveDraft(actor: MutationActor, input: SavePortalConfigurationDto, now = new Date()) {
    return this.prisma.$transaction(async (tx) => {
      await this.requireCapability(tx, actor.id, 'portal.configure')
      const current = await tx.portalConfigurationDocument.findUnique({
        where: { key: 'global' },
        include: workingConfiguration,
      })
      this.assertVersion(current?.version ?? 0, input.expectedVersion)
      const entries = await this.resolveAndValidateEntries(tx, input, now, current?.workingRevision?.entries ?? [])
      const visuals = this.normalizeVisuals(input.visuals)
      if (this.media) await this.media.portalVisuals(tx, visuals, false)

      let documentId: string
      let revisionNumber: number
      if (!current) {
        const created = await tx.portalConfigurationDocument.create({ data: { key: 'global' } })
        documentId = created.key
        revisionNumber = 1
      } else {
        const claimed = await tx.portalConfigurationDocument.updateMany({
          where: { key: current.key, version: current.version },
          data: { version: { increment: 1 } },
        })
        if (claimed.count !== 1) throw this.versionConflict()
        documentId = current.key
        revisionNumber = (current.workingRevision?.revisionNumber ?? 0) + 1
      }

      const revision = await tx.portalConfigurationRevision.create({
        data: {
          documentId,
          revisionNumber,
          createdByAccountId: actor.id,
          visuals: visuals as Prisma.InputJsonValue,
          entries: {
            create: entries.map((entry) => ({
              slot: entry.slot,
              position: entry.position,
              entityType: entry.entityType,
              sourceId: entry.sourceId,
            })),
          },
        },
      })
      const saved = await tx.portalConfigurationDocument.update({
        where: { key: documentId },
        data: { workingRevisionId: revision.id },
        include: workingConfiguration,
      })
      await this.audit.record(tx, {
        actorAccountId: actor.id,
        actorType: 'ACCOUNT',
        action: 'portal.configuration.draft.saved',
        targetType: 'PortalConfigurationDocument',
        targetId: documentId,
        before: current ? { version: current.version } : undefined,
        after: this.auditSnapshot(saved),
        requestId: actor.requestId,
      })
      return this.toAdminConfiguration(saved, tx)
    }).catch((error: unknown) => {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw this.versionConflict()
      }
      throw error
    })
  }

  async publishDraft(
    actor: MutationActor,
    input: PublishPortalConfigurationDto,
    now = new Date(),
  ) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.requireCapability(tx, actor.id, 'portal.publish')
        const document = await tx.portalConfigurationDocument.findUnique({
          where: { key: 'global' },
          include: workingConfiguration,
        })
        if (!document?.workingRevision) throw this.invalidReference()
        this.assertVersion(document.version, input.expectedVersion)
        if (!input.confirmed) throw this.publicationFailed('Explicit publication confirmation is required', 422)
        await this.validateResolvedEntries(tx, document.workingRevision.entries, now)
        const visuals = this.normalizeVisuals(document.workingRevision.visuals)
        const publishedVisuals = Object.keys(visuals).length
          ? await this.media?.portalVisuals(tx, visuals, true) ?? {}
          : {}
        await tx.portalConfigurationRevision.update({
          where: { id: document.workingRevision.id },
          data: { publishedVisuals: publishedVisuals as Prisma.InputJsonValue },
        })
        if (this.media) await this.media.recordPortalPublication(tx, document.workingRevision.id, visuals)

        const publication = await tx.portalPublication.upsert({
          where: { key: 'global' },
          create: {
            key: 'global',
            revisionId: document.workingRevision.id,
            version: 1,
            publishedByAccountId: actor.id,
            publishedAt: now,
          },
          update: {
            revisionId: document.workingRevision.id,
            version: { increment: 1 },
            publishedByAccountId: actor.id,
            publishedAt: now,
          },
        })
        const claimed = await tx.portalConfigurationDocument.updateMany({
          where: {
            key: document.key,
            version: document.version,
            workingRevisionId: document.workingRevision.id,
          },
          data: { version: { increment: 1 } },
        })
        if (claimed.count !== 1) throw this.versionConflict()
        const publishedDocument = { ...document, version: document.version + 1 }
        await this.audit.record(tx, {
          actorAccountId: actor.id,
          actorType: 'ACCOUNT',
          action: 'portal.configuration.published',
          targetType: 'PortalConfigurationDocument',
          targetId: document.key,
          after: { ...this.auditSnapshot(publishedDocument), publicationVersion: publication.version },
          requestId: actor.requestId,
        })
        return {
          ...await this.toAdminConfiguration(publishedDocument, tx),
          publishedAt: publication.publishedAt.toISOString(),
        }
      })
    } catch (error) {
      if (error instanceof DomainError) throw error
      throw this.publicationFailed('Portal configuration publication failed', 500)
    }
  }

  async publicPortal(now = new Date()) {
    const publication = await this.prisma.portalPublication.findUnique({
      where: { key: 'global' },
      include: {
        revision: {
          include: {
            entries: revisionEntries,
          },
        },
      },
    })
    if (!publication) return { publishedAt: null, entries: [] }

    const configured = publication.revision.entries
    const resolved = await Promise.all(configured.map(async (entry) => ({
      entry,
      content: await this.resolveReference(this.prisma, entry.entityType, entry.sourceId, now),
    })))
    const occupied = new Set(resolved.flatMap(({ entry, content }) => content ? [`${entry.entityType}:${entry.sourceId}`] : []))
    const entries = await Promise.all(resolved.map(async ({ entry, content }) => {
      if (content) return toPortalEntry(entry, content)
      const fallback = await this.fallbackContent(entry.slot, occupied, now)
      if (fallback) occupied.add(`${this.entityTypeForContent(fallback.kind)}:${fallback.id}`)
      return toPortalEntry(entry, fallback ? toPortalContent(fallback) : null)
    }))
    const visuals = this.normalizePublicVisuals(publication.revision.publishedVisuals)
    return {
      publishedAt: publication.publishedAt.toISOString(), entries,
      ...(Object.keys(visuals).length ? { visuals } : {}),
    }
  }

  private async requireCapability(
    tx: Prisma.TransactionClient,
    accountId: string,
    capability: 'portal.configure' | 'portal.publish',
  ) {
    const account = await tx.account.findUnique({
      where: { id: accountId },
      select: { status: true, adminLevel: true, adminCenterId: true, mustChangePassword: true },
    })
    if (!account || account.status !== AccountStatus.ENABLED || account.mustChangePassword
      || !accountCapabilities(account).includes(capability)) throw this.permissionRequired()
  }

  private async resolveAndValidateEntries(
    tx: Prisma.TransactionClient,
    input: SavePortalConfigurationDto,
    now: Date,
    persistedEntries: readonly RevisionEntry[] = [],
  ) {
    const seenReferences = new Set<string>()
    const seenPositions = new Set<string>()
    const persistedEntryKeys = new Set(persistedEntries.map((entry) => this.entryIdentity(entry)))
    const normalized: PortalReference[] = []
    for (const entry of input.entries) {
      const slot = this.slotFromInput(entry.slot)
      if (!slot || !this.validPosition(slot, entry.position)) throw this.invalidReference()
      const reference = await this.normalizeReference(tx, entry)
      if (!reference || !this.slotAllows(slot, reference.entityType)) throw this.invalidReference()
      const referenceKey = `${reference.entityType}:${reference.sourceId}`
      if (seenReferences.has(referenceKey)) throw this.invalidReference()
      const positionKey = `${slot}:${entry.position}`
      if (seenPositions.has(positionKey)) throw this.invalidReference()
      seenReferences.add(referenceKey)
      seenPositions.add(positionKey)
      if (!await this.resolveReference(tx, reference.entityType, reference.sourceId, now)
        && !persistedEntryKeys.has(this.entryIdentity({ slot, position: entry.position, ...reference }))) throw this.invalidReference()
      normalized.push({ slot, position: entry.position, ...reference })
    }
    return normalized.sort((left, right) => this.slotOrder(left.slot) - this.slotOrder(right.slot) || left.position - right.position)
  }

  private async validateResolvedEntries(tx: Prisma.TransactionClient, entries: RevisionEntry[], now: Date) {
    for (const entry of entries) {
      if (!this.slotAllows(entry.slot, entry.entityType)
        || !await this.resolveReference(tx, entry.entityType, entry.sourceId, now)) throw this.invalidReference()
    }
  }

  private entryIdentity(entry: Pick<RevisionEntry, 'slot' | 'position' | 'entityType' | 'sourceId'>) {
    return `${entry.slot}:${entry.position}:${entry.entityType}:${entry.sourceId}`
  }

  private isContentAvailable(content: { status: ContentStatus; publishedRevision: { expiresAt: Date | null } | null }, now: Date) {
    return content.status === ContentStatus.PUBLISHED
      && content.publishedRevision !== null
      && (content.publishedRevision.expiresAt === null || content.publishedRevision.expiresAt > now)
  }

  private async normalizeReference(tx: Prisma.TransactionClient, entry: SavePortalConfigurationDto['entries'][number]) {
    if (entry.entityType && entry.sourceId) {
      return { entityType: this.entityTypeFromInput(entry.entityType), sourceId: entry.sourceId }
    }
    if (!entry.contentSlug) return null
    const content = await tx.contentDocument.findUnique({ where: { slug: entry.contentSlug } })
    return content ? { entityType: this.entityTypeForContent(content.kind), sourceId: content.id } : null
  }

  private async resolveReference(
    tx: Prisma.TransactionClient | PrismaService,
    entityType: PortalConfigurationEntityType,
    sourceId: string,
    now: Date,
  ): Promise<unknown | null> {
    if (entityType === PortalConfigurationEntityType.FLASH || entityType === PortalConfigurationEntityType.ARTICLE || entityType === PortalConfigurationEntityType.NOTICE) {
      const content = await tx.contentDocument.findUnique({ where: { id: sourceId }, include: { publishedRevision: true } })
      return content && this.isContentAvailable(content, now) && this.entityTypeForContent(content.kind) === entityType
        ? toPortalContent(content) : null
    }
    if (entityType === PortalConfigurationEntityType.PROJECT) {
      const project = await tx.project.findUnique({ where: { slug: sourceId }, include: { publishedRevision: true } })
      return project?.status === PublicationStatus.PUBLISHED && project.publishedRevision?.publicSnapshot
        ? project.publishedRevision.publicSnapshot : null
    }
    if (entityType === PortalConfigurationEntityType.ACTIVITY) {
      const activity = await tx.activity.findUnique({ where: { slug: sourceId }, include: { publishedRevision: true } })
      return activity?.status === PublicationStatus.PUBLISHED && activity.publishedRevision?.publicSnapshot
        ? { ...(activity.publishedRevision.publicSnapshot as object), publishedAt: activity.publishedAt?.toISOString() ?? null } : null
    }
    if (entityType === PortalConfigurationEntityType.GALLERY) {
      const gallery = await tx.gallery.findUnique({ where: { slug: sourceId }, include: { publishedRevision: true } })
      const snapshot = gallery?.publishedRevision?.publicSnapshot
      return gallery?.status === PublicationStatus.PUBLISHED && this.galleryHasCover(snapshot)
        ? { ...(snapshot as object), publishedAt: gallery.publishedAt?.toISOString() ?? null } : null
    }
    const resource = await tx.resource.findUnique({ where: { slug: sourceId }, include: { publishedVersion: true } })
    return resource?.status === PublicationStatus.PUBLISHED
      && resource.publishedVersion?.availability === ResourceAvailability.AVAILABLE
      && resource.publishedVersion.access === ResourceAccess.PUBLIC
      ? resource.publishedVersion.publicSnapshot ?? { slug: resource.slug, title: resource.title, summary: resource.summary }
      : null
  }

  private async fallbackContent(slot: PortalConfigurationSlot, occupied: Set<string>, now: Date) {
    if (slot !== PortalConfigurationSlot.FLASH && slot !== PortalConfigurationSlot.NEWS) return null
    const candidates = await this.prisma.contentDocument.findMany({
      where: {
        status: ContentStatus.PUBLISHED,
        publishedRevisionId: { not: null },
        publishedRevision: { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      },
      include: { publishedRevision: true },
      orderBy: [{ publishedAt: 'desc' }, { slug: 'asc' }],
    })
    return candidates.find((candidate) => this.slotAllows(slot, this.entityTypeForContent(candidate.kind))
      && !occupied.has(`${this.entityTypeForContent(candidate.kind)}:${candidate.id}`)) ?? null
  }

  private slotFromInput(slot: string) {
    return ({ flash: PortalConfigurationSlot.FLASH, news: PortalConfigurationSlot.NEWS, projects: PortalConfigurationSlot.PROJECTS, activities: PortalConfigurationSlot.ACTIVITIES, gallery: PortalConfigurationSlot.GALLERY, resources: PortalConfigurationSlot.RESOURCES } as const)[slot as SavePortalConfigurationDto['entries'][number]['slot']] ?? null
  }

  private entityTypeFromInput(entityType: NonNullable<SavePortalConfigurationDto['entries'][number]['entityType']>) {
    return ({ flash: PortalConfigurationEntityType.FLASH, article: PortalConfigurationEntityType.ARTICLE, notice: PortalConfigurationEntityType.NOTICE, project: PortalConfigurationEntityType.PROJECT, activity: PortalConfigurationEntityType.ACTIVITY, gallery: PortalConfigurationEntityType.GALLERY, resource: PortalConfigurationEntityType.RESOURCE } as const)[entityType]
  }

  private entityTypeForContent(kind: ContentKind) {
    return ({ [ContentKind.FLASH]: PortalConfigurationEntityType.FLASH, [ContentKind.ARTICLE]: PortalConfigurationEntityType.ARTICLE, [ContentKind.NOTICE]: PortalConfigurationEntityType.NOTICE })[kind]
  }

  private slotAllows(slot: PortalConfigurationSlot, entityType: PortalConfigurationEntityType) {
    return (slot === PortalConfigurationSlot.FLASH && entityType === PortalConfigurationEntityType.FLASH)
      || (slot === PortalConfigurationSlot.NEWS && (entityType === PortalConfigurationEntityType.ARTICLE || entityType === PortalConfigurationEntityType.NOTICE))
      || (slot === PortalConfigurationSlot.PROJECTS && entityType === PortalConfigurationEntityType.PROJECT)
      || (slot === PortalConfigurationSlot.ACTIVITIES && entityType === PortalConfigurationEntityType.ACTIVITY)
      || (slot === PortalConfigurationSlot.GALLERY && entityType === PortalConfigurationEntityType.GALLERY)
      || (slot === PortalConfigurationSlot.RESOURCES && entityType === PortalConfigurationEntityType.RESOURCE)
  }

  private galleryHasCover(snapshot: unknown) {
    return typeof snapshot === 'object' && snapshot !== null && !Array.isArray(snapshot)
      && 'cover' in snapshot && (snapshot as { cover?: unknown }).cover !== null
  }

  private validPosition(slot: PortalConfigurationSlot, position: number) {
    const capacity = {
      [PortalConfigurationSlot.FLASH]: 3,
      [PortalConfigurationSlot.NEWS]: 3,
      [PortalConfigurationSlot.PROJECTS]: 4,
      [PortalConfigurationSlot.ACTIVITIES]: 3,
      [PortalConfigurationSlot.GALLERY]: 3,
      [PortalConfigurationSlot.RESOURCES]: 3,
    }[slot]
    return position >= 1 && position <= capacity
  }

  private slotOrder(slot: PortalConfigurationSlot) {
    return [PortalConfigurationSlot.FLASH, PortalConfigurationSlot.NEWS, PortalConfigurationSlot.PROJECTS,
      PortalConfigurationSlot.ACTIVITIES, PortalConfigurationSlot.GALLERY, PortalConfigurationSlot.RESOURCES].indexOf(slot)
  }

  private async toAdminConfiguration(document: WorkingConfiguration, tx: Prisma.TransactionClient) {
    return {
      version: document.version,
      entries: document.workingRevision ? await Promise.all(document.workingRevision.entries.map(async (entry) => {
        const content = await this.resolveReference(tx, entry.entityType, entry.sourceId, new Date())
        return toPortalEntry(entry, content, {
          reference: { entityType: entry.entityType.toLowerCase(), sourceId: entry.sourceId },
          ...(content ? {} : { invalidReason: 'SOURCE_UNAVAILABLE' }),
        })
      })) : [],
      visuals: this.normalizeVisuals(document.workingRevision?.visuals),
    }
  }

  private emptyDraft() {
    return { version: 0, entries: [], visuals: {} }
  }

  private normalizeVisuals(value: unknown): Record<string, { attachmentId?: string; alt?: string }> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    const input = value as Record<string, unknown>
    const output: Record<string, { attachmentId?: string; alt?: string }> = {}
    for (const slot of ['home', 'join']) {
      const candidate = input[slot]
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue
      const visual = candidate as Record<string, unknown>
      const normalized = {
        ...(typeof visual.attachmentId === 'string' ? { attachmentId: visual.attachmentId } : {}),
        ...(typeof visual.alt === 'string' ? { alt: visual.alt } : {}),
      }
      if (Object.keys(normalized).length) output[slot] = normalized
    }
    return output
  }

  private normalizePublicVisuals(value: unknown): Record<string, { url: string; thumbnailUrl?: string; alt: string }> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    const output: Record<string, { url: string; thumbnailUrl?: string; alt: string }> = {}
    for (const [slot, candidate] of Object.entries(value as Record<string, unknown>)) {
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue
      const visual = candidate as Record<string, unknown>
      if (typeof visual.url === 'string' && typeof visual.alt === 'string') {
        output[slot] = { url: visual.url, ...(typeof visual.thumbnailUrl === 'string' ? { thumbnailUrl: visual.thumbnailUrl } : {}), alt: visual.alt }
      }
    }
    return output
  }

  private auditSnapshot(document: WorkingConfiguration) {
    return {
      version: document.version,
      entries: document.workingRevision?.entries.map((entry) => ({
        slot: entry.slot.toLowerCase(), position: entry.position,
        entityType: entry.entityType.toLowerCase(), sourceId: entry.sourceId,
      })) ?? [],
    }
  }

  private assertVersion(actual: number, expected: number | undefined) {
    if (expected === undefined || actual !== expected) throw this.versionConflict()
  }

  private versionConflict() {
    return new DomainError('PORTAL_CONTENT_VERSION_CONFLICT', 'Portal configuration changed; refresh and retry', 409)
  }

  private permissionRequired() {
    return new DomainError('PORTAL_CONTENT_PERMISSION_REQUIRED', 'Portal configuration permission is required', 403)
  }

  private invalidReference() {
    return new DomainError('PORTAL_CONFIG_INVALID_REFERENCE', 'Portal configuration contains an invalid content reference', 422)
  }

  private publicationFailed(message: string, status: number) {
    return new DomainError('PORTAL_CONFIG_PUBLICATION_FAILED', message, status)
  }
}

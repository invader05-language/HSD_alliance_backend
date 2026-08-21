import { Injectable } from '@nestjs/common'
import { Prisma, type HelpRevision } from '@prisma/client'
import { AuditService } from '../audit/audit.service'
import { requireLiveOwner } from '../auth/live-admin'
import { DomainError } from '../common/errors/domain-error'
import { PrismaService } from '../prisma/prisma.service'
import type { CreateHelpDto, PublishHelpDto, UpdateHelpDraftDto } from './dto/help.dto'

interface Actor { id: string; requestId: string }
const includeWorking = { workingRevision: true } as const

@Injectable()
export class HelpService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  create(actor: Actor, input: CreateHelpDto) {
    if (input.expectedVersion !== 0) throw this.versionConflict()
    this.assertContent(input)
    return this.prisma.$transaction(async (tx) => {
      await requireLiveOwner(tx, actor.id, 'portal.configure')
      const document = await tx.helpDocument.create({ data: { slug: input.slug, createdByAccountId: actor.id } })
      const revision = await tx.helpRevision.create({ data: this.revisionData(document.id, 1, actor.id, input) })
      const saved = await tx.helpDocument.update({ where: { id: document.id }, data: { workingRevisionId: revision.id }, include: includeWorking })
      await this.record(tx, actor, 'help.draft.created', document.id, null, this.auditSnapshot(saved, revision))
      return this.admin(saved)
    })
  }

  updateDraft(actor: Actor, id: string, input: UpdateHelpDraftDto) {
    return this.prisma.$transaction(async (tx) => {
      await requireLiveOwner(tx, actor.id, 'portal.configure')
      await this.lock(tx, id)
      const document = await tx.helpDocument.findUnique({ where: { id }, include: includeWorking })
      if (!document?.workingRevision) throw this.notFound()
      if (document.version !== input.expectedVersion) throw this.versionConflict()
      const current = document.workingRevision
      this.assertContent({ title: input.title ?? current.title, summary: input.summary ?? current.summary, body: input.body ?? current.body })
      const revision = await tx.helpRevision.create({ data: this.revisionData(id, current.revisionNumber + 1, actor.id, {
        title: input.title ?? current.title, summary: input.summary ?? current.summary, body: input.body ?? current.body,
      }) })
      const changed = await tx.helpDocument.updateMany({ where: { id, version: document.version }, data: { status: 'DRAFT', workingRevisionId: revision.id, version: { increment: 1 } } })
      if (changed.count !== 1) throw this.versionConflict()
      const saved = await tx.helpDocument.findUniqueOrThrow({ where: { id }, include: includeWorking })
      await this.record(tx, actor, 'help.draft.updated', id, this.auditSnapshot(document, current), this.auditSnapshot(saved, revision))
      return this.admin(saved)
    })
  }

  publish(actor: Actor, id: string, input: PublishHelpDto, now = new Date()) {
    return this.prisma.$transaction(async (tx) => {
      await requireLiveOwner(tx, actor.id, 'portal.publish')
      await this.lock(tx, id)
      const document = await tx.helpDocument.findUnique({ where: { id }, include: includeWorking })
      if (!document?.workingRevision) throw this.notFound()
      if (document.version !== input.expectedVersion) throw this.versionConflict()
      if (!input.confirmed) throw new DomainError('HELP_PUBLICATION_CONFIRMATION_REQUIRED', 'Help publication requires explicit confirmation', 422)
      const changed = await tx.helpDocument.updateMany({ where: { id, version: document.version }, data: { status: 'PUBLISHED', publishedRevisionId: document.workingRevision.id, publishedAt: now, version: { increment: 1 } } })
      if (changed.count !== 1) throw this.versionConflict()
      const saved = await tx.helpDocument.findUniqueOrThrow({ where: { id }, include: includeWorking })
      await this.record(tx, actor, 'help.published', id, this.auditSnapshot(document, document.workingRevision), this.auditSnapshot(saved, saved.workingRevision!))
      return this.admin(saved)
    })
  }

  async listAdmin(actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      await requireLiveOwner(tx, actorId, 'portal.configure')
      const items = await tx.helpDocument.findMany({ include: includeWorking, orderBy: [{ updatedAt: 'desc' }, { slug: 'asc' }] })
      return { items: items.filter((item) => item.workingRevision).map((item) => this.admin(item as typeof item & { workingRevision: HelpRevision })) }
    })
  }

  async publicList() {
    const items = await this.prisma.helpDocument.findMany({ where: { publishedRevisionId: { not: null } }, include: { publishedRevision: true }, orderBy: [{ publishedAt: 'desc' }, { slug: 'asc' }] })
    return { items: items.filter((item) => item.publishedRevision && item.publishedAt).map((item) => this.public(item as typeof item & { publishedRevision: HelpRevision; publishedAt: Date })) }
  }

  async publicDetail(slug: string) {
    const document = await this.prisma.helpDocument.findFirst({ where: { slug, publishedRevisionId: { not: null } }, include: { publishedRevision: true } })
    if (!document?.publishedRevision || !document.publishedAt) throw new DomainError('HELP_NOT_PUBLIC', 'Help article is not public', 404)
    return this.public(document as typeof document & { publishedRevision: HelpRevision; publishedAt: Date })
  }

  private revisionData(documentId: string, revisionNumber: number, actorId: string, input: { title: string; summary: string; body: string }): Prisma.HelpRevisionUncheckedCreateInput {
    return { documentId, revisionNumber, createdByAccountId: actorId, title: input.title.trim(), summary: input.summary.trim(), body: input.body.trim() }
  }
  private assertContent(input: { title: string; summary: string; body: string }) { if (!input.title.trim() || !input.summary.trim() || !input.body.trim()) throw new DomainError('VALIDATION_FAILED', 'Help title, summary, and body are required', 400) }
  private admin(document: any) { return { id: document.id, slug: document.slug, status: document.status.toLowerCase(), version: document.version, publishedAt: document.publishedAt?.toISOString() ?? null, workingRevision: { revisionNumber: document.workingRevision.revisionNumber, title: document.workingRevision.title, summary: document.workingRevision.summary, body: document.workingRevision.body } } }
  private public(document: any) { return { slug: document.slug, title: document.publishedRevision.title, summary: document.publishedRevision.summary, body: document.publishedRevision.body, publishedAt: document.publishedAt.toISOString() } }
  private lock(tx: Prisma.TransactionClient, id: string) { return tx.$queryRaw(Prisma.sql`SELECT "id" FROM "help_documents" WHERE "id" = ${id}::uuid FOR UPDATE`) }
  private auditSnapshot(document: { status: string; version: number }, revision: HelpRevision) { return { status: document.status, version: document.version, revisionNumber: revision.revisionNumber, title: revision.title } }
  private record(tx: Prisma.TransactionClient, actor: Actor, action: string, targetId: string, before: object | null, after: object) { return this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action, targetType: 'HelpDocument', targetId, ...(before ? { before } : {}), after, requestId: actor.requestId }) }
  private notFound() { return new DomainError('HELP_NOT_FOUND', 'Help article not found', 404) }
  private versionConflict() { return new DomainError('HELP_VERSION_CONFLICT', 'Help article changed; refresh and retry', 409) }
}

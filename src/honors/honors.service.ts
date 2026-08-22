import { randomBytes } from 'node:crypto'
import { Injectable } from '@nestjs/common'
import { AdminLevel, HonorDatePrecision, HonorStatus, Prisma } from '@prisma/client'
import { AuditService } from '../audit/audit.service'
import { DomainError } from '../common/errors/domain-error'
import { PrismaService } from '../prisma/prisma.service'
import type { CreateHonorDto, HonorCommandDto, UpdateHonorConsentDto } from './dto/honor.dto'
import { formatHonorDateLabel } from './honor-date'

interface Actor { id: string; personId: string; requestId: string }
interface AdminActor { id: string; adminLevel: string; adminCenterId: string | null; requestId?: string }
const honorInclude = { person: { select: { name: true } } } as const

@Injectable()
export class HonorsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  submit(actor: Actor, input: CreateHonorDto) {
    if (input.expectedVersion !== 0) throw this.versionConflict()
    return this.prisma.$transaction(async (tx) => {
      const membership = await this.lockPersonThenResolveActiveMembership(tx, actor.personId)
      if (!membership) throw new DomainError('HONOR_MEMBER_REQUIRED', 'An active center member is required', 403)
      const honor = await tx.honor.create({ data: {
        publicId: `hon_${randomBytes(12).toString('base64url')}`, personId: actor.personId, centerId: membership.centerId,
        title: input.title.trim(), type: input.type.trim(), description: input.description.trim(), awardedAt: new Date(`${input.awardedAt}T00:00:00.000Z`),
        awardedDatePrecision: HonorDatePrecision.DAY,
        proofReference: input.proofReference.trim(), publicConsent: input.publicConsent,
      }, include: honorInclude })
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'honor.submitted', targetType: 'Honor', targetId: honor.id, after: { centerId: honor.centerId, version: honor.version, publicConsent: honor.publicConsent }, requestId: actor.requestId })
      return this.adminResponse(honor)
    })
  }

  async listMine(personId: string) {
    const honors = await this.prisma.honor.findMany({ where: { personId, deletedAt: null }, include: honorInclude, orderBy: { createdAt: 'desc' } })
    return { items: honors.map((honor) => this.adminResponse(honor)) }
  }

  updateConsent(actor: Actor, honorId: string, input: UpdateHonorConsentDto) {
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, honorId)
      const honor = await tx.honor.findFirst({ where: { id: honorId, personId: actor.personId, deletedAt: null }, include: honorInclude })
      if (!honor) throw this.notFound()
      if (honor.version !== input.expectedVersion) throw this.versionConflict()
      const updated = await tx.honor.update({ where: { id: honor.id }, data: { publicConsent: input.publicConsent, version: { increment: 1 } }, include: honorInclude })
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'honor.consent.updated', targetType: 'Honor', targetId: honor.id, before: { publicConsent: honor.publicConsent, version: honor.version }, after: { publicConsent: updated.publicConsent, version: updated.version }, requestId: actor.requestId })
      return this.adminResponse(updated)
    })
  }

  approve(actor: AdminActor, honorId: string, input: HonorCommandDto) {
    const requestId = actor.requestId?.trim()
    if (!requestId) throw new DomainError('REQUEST_ID_REQUIRED', 'An honor decision requires a request ID', 400)
    return this.prisma.$transaction(async (tx) => {
      const currentActor = await this.resolveLiveActor(tx, actor.id)
      await this.lock(tx, honorId)
      const honor = await tx.honor.findFirst({ where: { id: honorId, deletedAt: null }, include: honorInclude })
      if (!honor) throw this.notFound()
      this.assertScope(currentActor, honor.centerId)
      if (honor.version !== input.expectedVersion) throw this.versionConflict()
      if (honor.status !== HonorStatus.PENDING) throw new DomainError('HONOR_ALREADY_REVIEWED', 'Honor has already been reviewed', 409)
      const updated = await tx.honor.update({ where: { id: honor.id }, data: { status: HonorStatus.APPROVED, reviewedByAccountId: actor.id, reviewedAt: new Date(), version: { increment: 1 } }, include: honorInclude })
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'honor.approved', targetType: 'Honor', targetId: honor.id, before: { status: 'pending', version: honor.version }, after: { status: 'approved', version: updated.version }, requestId })
      return this.adminResponse(updated)
    })
  }

  async listAdmin(actor: AdminActor) {
    const where = actor.adminLevel === AdminLevel.OWNER ? { deletedAt: null } : actor.adminLevel === AdminLevel.ADMIN && actor.adminCenterId ? { centerId: actor.adminCenterId, deletedAt: null } : { centerId: '__denied__', deletedAt: null }
    if ('centerId' in where && where.centerId === '__denied__') throw this.scopeError()
    const honors = await this.prisma.honor.findMany({ where, include: honorInclude, orderBy: { createdAt: 'desc' } })
    return { items: honors.map((honor) => this.adminResponse(honor)) }
  }

  private assertScope(actor: AdminActor, centerId: string) { if (actor.adminLevel !== AdminLevel.OWNER && (actor.adminLevel !== AdminLevel.ADMIN || actor.adminCenterId !== centerId)) throw this.scopeError() }
  private async resolveLiveActor(tx: Prisma.TransactionClient, accountId: string): Promise<AdminActor> {
    await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${accountId}::uuid FOR UPDATE`
    const actor = await tx.account.findUnique({ where: { id: accountId }, select: { status: true, adminLevel: true, adminCenterId: true } })
    if (!actor || actor.status !== 'ENABLED' || (actor.adminLevel !== AdminLevel.OWNER && actor.adminLevel !== AdminLevel.ADMIN)) {
      throw new DomainError('FORBIDDEN', 'Administrator access is required', 403)
    }
    if (actor.adminLevel === AdminLevel.ADMIN && !actor.adminCenterId) {
      throw new DomainError('FORBIDDEN', 'Administrator access is required', 403)
    }
    return { id: accountId, ...actor }
  }
  private async lockPersonThenResolveActiveMembership(tx: Prisma.TransactionClient, personId: string) {
    await tx.$queryRaw`SELECT id FROM people WHERE id = ${personId}::uuid FOR UPDATE`
    return tx.centerMembership.findFirst({ where: { personId, endedAt: null }, select: { centerId: true } })
  }
  private lock(tx: Prisma.TransactionClient, id: string) { return tx.$queryRaw(Prisma.sql`SELECT "id" FROM "honors" WHERE "id" = ${id}::uuid FOR UPDATE`) }
  private adminResponse(honor: any) {
    const precision = honor.awardedDatePrecision.toLowerCase()
    return {
      id: honor.id, publicId: honor.publicId, personId: honor.personId, centerId: honor.centerId, memberName: honor.person.name,
      title: honor.title, type: honor.type, description: honor.description, awardedAt: honor.awardedAt.toISOString().slice(0, 10),
      awardedDatePrecision: precision, awardedDateLabel: formatHonorDateLabel(honor.awardedAt, honor.awardedDatePrecision),
      proofReference: honor.proofReference, publicConsent: honor.publicConsent, status: honor.status.toLowerCase(), version: honor.version, submittedAt: honor.createdAt.toISOString(),
    }
  }
  private scopeError() { return new DomainError('HONOR_CENTER_SCOPE_REQUIRED', 'Honor is outside the administrator center scope', 403) }
  private versionConflict() { return new DomainError('HONOR_VERSION_CONFLICT', 'Honor changed; refresh and retry', 409) }
  private notFound() { return new DomainError('HONOR_NOT_FOUND', 'Honor not found', 404) }
}

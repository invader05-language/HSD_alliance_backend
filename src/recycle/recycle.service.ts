import { Injectable } from '@nestjs/common'
import { AdminLevel, Prisma } from '@prisma/client'
import { AuditService } from '../audit/audit.service'
import { DomainError } from '../common/errors/domain-error'
import { PrismaService } from '../prisma/prisma.service'
import type { HardDeleteRecycleDto, RecycleCommandDto } from './dto/recycle.dto'

interface AdminActor { id: string; adminLevel: string; adminCenterId: string | null; requestId?: string }
type MutationActor = AdminActor & { requestId: string }
const RETENTION_DAYS = 30
const include = { center: { select: { name: true, active: true } }, person: { select: { id: true, membership: { select: { centerId: true, endedAt: true } } } } } as const

@Injectable()
export class RecycleService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async list(actor: AdminActor) {
    const center = this.centerWhere(actor)
    const records = await this.prisma.honor.findMany({ where: { deletedAt: { not: null }, ...center }, include, orderBy: { deletedAt: 'desc' } })
    return { items: records.map((record) => this.response(record)) }
  }

  softDelete(actor: MutationActor, publicId: string, input: RecycleCommandDto) {
    return this.prisma.$transaction(async (tx) => {
      const currentActor = await this.resolveLiveActor(tx, actor.id)
      await this.lockTargetPersonThenHonor(tx, publicId)
      const honor = await tx.honor.findUnique({ where: { publicId }, include })
      if (!honor || honor.deletedAt) throw this.notFound()
      this.assertScope(currentActor, honor.centerId)
      this.assertVersion(honor.version, input.expectedVersion)
      const now = new Date()
      const changed = await tx.honor.updateMany({ where: { id: honor.id, version: honor.version, deletedAt: null }, data: { deletedAt: now, deletedByAccountId: actor.id, version: { increment: 1 } } })
      if (changed.count !== 1) throw this.versionConflict()
      const saved = { ...honor, deletedAt: now, deletedByAccountId: actor.id, version: honor.version + 1 }
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'recycle.honor.soft_deleted', targetType: 'Honor', targetId: honor.id, before: { version: honor.version, deleted: false }, after: { version: saved.version, deleted: true, centerId: honor.centerId }, requestId: actor.requestId })
      return this.response(saved)
    })
  }

  restore(actor: MutationActor, publicId: string, input: RecycleCommandDto) {
    return this.prisma.$transaction(async (tx) => {
      const currentActor = await this.resolveLiveActor(tx, actor.id)
      await this.lockTargetPersonThenHonor(tx, publicId)
      const honor = await tx.honor.findUnique({ where: { publicId }, include })
      if (!honor?.deletedAt) throw this.notFound()
      this.assertScope(currentActor, honor.centerId)
      this.assertVersion(honor.version, input.expectedVersion)
      if (Date.now() >= this.retentionEndsAt(honor.deletedAt).getTime()) throw new DomainError('RECYCLE_RETENTION_EXPIRED', 'The restore retention period has expired', 409)
      const membership = await tx.centerMembership.findFirst({ where: { personId: honor.personId, centerId: honor.centerId, endedAt: null, center: { active: true } }, select: { id: true } })
      if (!honor.center.active || !membership) throw new DomainError('RECYCLE_ASSOCIATION_INVALID', 'The honor membership or center is no longer valid', 409)
      const changed = await tx.honor.updateMany({ where: { id: honor.id, version: honor.version, deletedAt: honor.deletedAt }, data: { deletedAt: null, deletedByAccountId: null, version: { increment: 1 } } })
      if (changed.count !== 1) throw this.versionConflict()
      const saved = { ...honor, deletedAt: null, deletedByAccountId: null, version: honor.version + 1 }
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'recycle.honor.restored', targetType: 'Honor', targetId: honor.id, before: { version: honor.version, deleted: true }, after: { version: saved.version, deleted: false, centerId: honor.centerId }, requestId: actor.requestId })
      return { id: saved.publicId, type: 'honor' as const, title: saved.title, centerName: saved.center.name, deletedAt: null, retentionEndsAt: null, version: saved.version, restoreEligible: false as const }
    })
  }

  hardDelete(actor: MutationActor, publicId: string, input: HardDeleteRecycleDto) {
    if (!input.confirmed) throw new DomainError('RECYCLE_HARD_DELETE_CONFIRMATION_REQUIRED', 'Explicit confirmation is required for irreversible deletion', 422)
    return this.prisma.$transaction(async (tx) => {
      const currentActor = await this.resolveLiveActor(tx, actor.id)
      if (currentActor.adminLevel !== AdminLevel.OWNER) throw new DomainError('OWNER_PERMISSION_REQUIRED', 'Owner permission is required', 403)
      await this.lockTargetPersonThenHonor(tx, publicId)
      const honor = await tx.honor.findUnique({ where: { publicId }, include })
      if (!honor?.deletedAt) throw this.notFound()
      this.assertVersion(honor.version, input.expectedVersion)
      await tx.honor.delete({ where: { id: honor.id } })
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'recycle.honor.hard_deleted', targetType: 'Honor', targetId: honor.id, before: { version: honor.version, centerId: honor.centerId, deletedAt: honor.deletedAt.toISOString() }, after: { physicallyDeleted: true }, requestId: actor.requestId })
      return { deleted: true, id: honor.publicId }
    })
  }

  private centerWhere(actor: AdminActor) { if (actor.adminLevel === AdminLevel.OWNER) return {}; if (actor.adminLevel === AdminLevel.ADMIN && actor.adminCenterId) return { centerId: actor.adminCenterId }; throw this.scopeError() }
  private assertScope(actor: Pick<AdminActor, 'adminLevel' | 'adminCenterId'>, centerId: string) { if (actor.adminLevel !== AdminLevel.OWNER && (actor.adminLevel !== AdminLevel.ADMIN || actor.adminCenterId !== centerId)) throw this.scopeError() }
  private response(record: any) { const end = this.retentionEndsAt(record.deletedAt); const membership = record.person.membership; return { id: record.publicId, type: 'honor' as const, title: record.title, centerName: record.center.name, deletedAt: record.deletedAt.toISOString(), retentionEndsAt: end.toISOString(), version: record.version, restoreEligible: Date.now() < end.getTime() && record.center.active && membership?.endedAt === null && membership.centerId === record.centerId } }
  private retentionEndsAt(deletedAt: Date) { return new Date(deletedAt.getTime() + RETENTION_DAYS * 86_400_000) }
  private async resolveLiveActor(tx: Prisma.TransactionClient, accountId: string) {
    await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${accountId}::uuid FOR UPDATE`
    const actor = await tx.account.findUnique({ where: { id: accountId }, select: { status: true, adminLevel: true, adminCenterId: true } })
    if (!actor || actor.status !== 'ENABLED' || (actor.adminLevel !== AdminLevel.OWNER && actor.adminLevel !== AdminLevel.ADMIN)) throw new DomainError('FORBIDDEN', 'Administrator access is required', 403)
    if (actor.adminLevel === AdminLevel.ADMIN && !actor.adminCenterId) throw new DomainError('ADMIN_CENTER_SCOPE_REQUIRED', 'Administrator access requires a center scope', 403)
    return actor
  }
  private async lockTargetPersonThenHonor(tx: Prisma.TransactionClient, publicId: string) {
    const target = await tx.honor.findUnique({ where: { publicId }, select: { personId: true } })
    if (!target) throw this.notFound()
    await tx.$queryRaw`SELECT id FROM people WHERE id = ${target.personId}::uuid FOR UPDATE`
    await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "honors" WHERE "public_id" = ${publicId} FOR UPDATE`)
  }
  private assertVersion(actual: number, expected: number) { if (actual !== expected) throw this.versionConflict() }
  private scopeError() { return new DomainError('RECYCLE_CENTER_SCOPE_REQUIRED', 'Recycle record is outside the administrator center scope', 403) }
  private versionConflict() { return new DomainError('RECYCLE_VERSION_CONFLICT', 'Recycle record changed; refresh and retry', 409) }
  private notFound() { return new DomainError('RECYCLE_RECORD_NOT_FOUND', 'Recycle record not found', 404) }
}

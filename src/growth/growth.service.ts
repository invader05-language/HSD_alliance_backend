import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { AuditService } from '../audit/audit.service'
import { DomainError } from '../common/errors/domain-error'
import { PrismaService } from '../prisma/prisma.service'
import type { CreateGrowthRecordDto, DeleteGrowthRecordDto, UpdateGrowthRecordDto } from './dto/growth-record.dto'

interface GrowthActor { id: string; personId: string; requestId: string }

@Injectable()
export class GrowthService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async listMine(personId: string) {
    const records = await this.prisma.growthRecord.findMany({ where: { personId }, orderBy: [{ occurredOn: 'desc' }, { createdAt: 'desc' }] })
    return { items: records.map(growthResponse) }
  }

  async getMine(personId: string, id: string) {
    const record = await this.prisma.growthRecord.findFirst({ where: { id, personId } })
    if (!record) throw this.notFound()
    return growthResponse(record)
  }

  create(actor: GrowthActor, input: CreateGrowthRecordDto) {
    if (input.expectedVersion !== 0) throw this.versionConflict()
    return this.prisma.$transaction(async (tx) => {
      const record = await tx.growthRecord.create({ data: {
        personId: actor.personId,
        title: input.title.trim(),
        category: input.category.trim(),
        reflection: input.reflection.trim(),
        occurredOn: new Date(`${input.occurredOn}T00:00:00.000Z`),
      } })
      await this.audit.record(tx, {
        actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'growth-record.created', targetType: 'GrowthRecord', targetId: record.id,
        after: { title: record.title, category: record.category, occurredOn: input.occurredOn, version: record.version }, requestId: actor.requestId,
      })
      return growthResponse(record)
    })
  }

  update(actor: GrowthActor, id: string, input: UpdateGrowthRecordDto) {
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, id, actor.personId)
      const record = await tx.growthRecord.findFirst({ where: { id, personId: actor.personId } })
      if (!record) throw this.notFound()
      if (record.version !== input.expectedVersion) throw this.versionConflict()
      const updated = await tx.growthRecord.update({ where: { id: record.id }, data: {
        title: input.title.trim(), category: input.category.trim(), reflection: input.reflection.trim(),
        occurredOn: new Date(`${input.occurredOn}T00:00:00.000Z`), version: { increment: 1 },
      } })
      await this.audit.record(tx, {
        actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'growth-record.updated', targetType: 'GrowthRecord', targetId: record.id,
        before: { title: record.title, category: record.category, occurredOn: record.occurredOn.toISOString().slice(0, 10), version: record.version },
        after: { title: updated.title, category: updated.category, occurredOn: updated.occurredOn.toISOString().slice(0, 10), version: updated.version }, requestId: actor.requestId,
      })
      return growthResponse(updated)
    })
  }

  delete(actor: GrowthActor, id: string, input: DeleteGrowthRecordDto) {
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, id, actor.personId)
      const record = await tx.growthRecord.findFirst({ where: { id, personId: actor.personId } })
      if (!record) throw this.notFound()
      if (record.version !== input.expectedVersion) throw this.versionConflict()
      const deletedVersion = record.version + 1
      await this.audit.record(tx, {
        actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'growth-record.deleted', targetType: 'GrowthRecord', targetId: record.id,
        before: { title: record.title, category: record.category, occurredOn: record.occurredOn.toISOString().slice(0, 10), version: record.version },
        after: { deleted: true, version: deletedVersion }, requestId: actor.requestId,
      })
      await tx.growthRecord.delete({ where: { id: record.id } })
      return { id: record.id, deleted: true, version: deletedVersion }
    })
  }

  private lock(tx: Prisma.TransactionClient, id: string, personId: string) {
    return tx.$queryRaw(Prisma.sql`SELECT "id" FROM "growth_records" WHERE "id" = ${id}::uuid AND "person_id" = ${personId}::uuid FOR UPDATE`)
  }
  private versionConflict() { return new DomainError('GROWTH_RECORD_VERSION_CONFLICT', 'Growth record changed; refresh and retry', 409) }
  private notFound() { return new DomainError('GROWTH_RECORD_NOT_FOUND', 'Growth record not found', 404) }
}

function growthResponse(record: { id: string; title: string; category: string; reflection: string; occurredOn: Date; version: number; createdAt: Date; updatedAt: Date }) {
  return { id: record.id, title: record.title, category: record.category, reflection: record.reflection, occurredOn: record.occurredOn.toISOString().slice(0, 10), version: record.version, createdAt: record.createdAt.toISOString(), updatedAt: record.updatedAt.toISOString() }
}

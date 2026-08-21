import { Injectable } from '@nestjs/common'
import { AuditActorType, Prisma } from '@prisma/client'

export interface AuditEventInput {
  actorAccountId?: string
  actorType: AuditActorType
  action: string
  targetType: string
  targetId: string
  before?: Prisma.InputJsonValue
  after?: Prisma.InputJsonValue
  reason?: string
  requestId: string
}

@Injectable()
export class AuditService {
  async record(tx: Prisma.TransactionClient, event: AuditEventInput): Promise<void> {
    await tx.auditEvent.create({ data: event })
  }
}

import { Injectable } from '@nestjs/common'
import { Prisma, type OutboxEvent } from '@prisma/client'
import {
  ContentService,
  RECRUITMENT_AUTOMATION_ACTOR_ID,
} from '../content/content.service'
import { PrismaService } from '../prisma/prisma.service'
import { getEffectiveRecruitmentBatchStatus } from '../recruitment/recruitment-status'
import { isActivityRegistrationOpen } from '../activities/activity-registration'
import { AuditService } from '../audit/audit.service'

export { RECRUITMENT_AUTOMATION_ACTOR_ID }

const MAX_ATTEMPTS = 5
const LOCK_TIMEOUT_MINUTES = 5
const HANDLER = 'recruitment-opened-flash-draft-v1'
const ACTIVITY_HANDLER = 'activity-registration-opened-flash-draft-v1'

export type ClaimedOutboxEvent = Pick<
  OutboxEvent,
  | 'id'
  | 'sourceDomain'
  | 'sourceId'
  | 'eventType'
  | 'sourceVersion'
  | 'payload'
  | 'attempts'
  | 'requestId'
> & { lockedBy: string }

export type OutboxProcessResult = {
  eventId: string
  status: 'processed' | 'already_processed' | 'skipped' | 'retry_scheduled' | 'dead_lettered' | 'lease_lost'
}

@Injectable()
export class OutboxWorker {
  constructor(
    private readonly prisma: PrismaService,
    private readonly content: ContentService,
    private readonly audit: AuditService,
  ) {}

  async processNext(workerId: string): Promise<OutboxProcessResult | null> {
    const event = await this.claimNext(workerId)
    if (!event) return null

    return this.processClaimed(event)
  }

  async closeExpiredActivityRegistrations(now = new Date()): Promise<number> {
    const result = await this.prisma.activity.updateMany({
      where: {
        status: 'PUBLISHED',
        registrationOpen: true,
        registrationOverride: false,
        publishedRevision: { is: { registrationEndAt: { lte: now } } },
      },
      data: { registrationOpen: false, version: { increment: 1 } },
    })
    return result.count
  }

  async expireStaleUploads(now = new Date()): Promise<number> {
    const candidates = await this.prisma.upload.findMany({
      where: { status: 'UPLOADING', expiresAt: { lte: now } },
      select: { id: true, version: true },
      orderBy: { expiresAt: 'asc' },
      take: 100,
    })
    let expired = 0
    for (const candidate of candidates) {
      const changed = await this.prisma.$transaction(async (tx) => {
        const result = await tx.upload.updateMany({
          where: { id: candidate.id, version: candidate.version, status: 'UPLOADING', expiresAt: { lte: now } },
          data: { status: 'EXPIRED', failureCode: 'UPLOAD_INTENT_EXPIRED', version: { increment: 1 } },
        })
        if (result.count !== 1) return false
        await this.audit.record(tx, {
          actorAccountId: RECRUITMENT_AUTOMATION_ACTOR_ID,
          actorType: 'ACCOUNT', action: 'upload.expired', targetType: 'Upload', targetId: candidate.id,
          before: { status: 'uploading', version: candidate.version },
          after: { status: 'expired', version: candidate.version + 1, failureCode: 'UPLOAD_INTENT_EXPIRED' },
          requestId: `upload-expiry:${candidate.id}`,
        })
        return true
      })
      if (changed) expired += 1
    }
    return expired
  }

  async processClaimed(event: ClaimedOutboxEvent): Promise<OutboxProcessResult> {
    try {
      if (event.sourceDomain === 'recruitment-batch' && event.eventType === 'recruitment.batch.opened') return await this.handleRecruitmentOpened(event)
      if (event.sourceDomain === 'activity' && event.eventType === 'activity.registration.opened') return await this.handleActivityRegistrationOpened(event)
      throw new PermanentAutomationError(`Unsupported outbox event ${event.sourceDomain}:${event.eventType}`)
    } catch (error) {
      return this.recordFailure(event, error)
    }
  }

  async claimNext(workerId: string): Promise<ClaimedOutboxEvent | null> {
    const events = await this.prisma.$queryRaw<ClaimedOutboxEvent[]>(Prisma.sql`
      WITH candidate AS (
        SELECT "id"
        FROM "outbox_events"
        WHERE "processed_at" IS NULL
          AND "available_at" <= CURRENT_TIMESTAMP
          AND (
            "locked_at" IS NULL
            OR "locked_at" < CURRENT_TIMESTAMP - (${LOCK_TIMEOUT_MINUTES} * INTERVAL '1 minute')
          )
        ORDER BY "available_at" ASC, "created_at" ASC, "id" ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      UPDATE "outbox_events" AS event
      SET
        "attempts" = event."attempts" + 1,
        "locked_at" = CURRENT_TIMESTAMP,
        "locked_by" = ${workerId},
        "updated_at" = CURRENT_TIMESTAMP
      FROM candidate
      WHERE event."id" = candidate."id"
      RETURNING
        event."id",
        event."source_domain" AS "sourceDomain",
        event."source_id" AS "sourceId",
        event."event_type" AS "eventType",
        event."source_version" AS "sourceVersion",
        event."payload",
        event."attempts",
        event."request_id" AS "requestId",
        event."locked_by" AS "lockedBy"
    `)
    return events[0] ?? null
  }

  private handleRecruitmentOpened(event: ClaimedOutboxEvent): Promise<OutboxProcessResult> {
    return this.prisma.$transaction(async (tx) => {
      const priorReceipt = await tx.automationReceipt.findUnique({ where: { eventId: event.id } })
      if (priorReceipt) {
        await this.complete(tx, event)
        return { eventId: event.id, status: 'already_processed' }
      }

      const batch = await tx.recruitmentBatch.findUnique({ where: { id: event.sourceId } })
      if (!batch) {
        throw new PermanentAutomationError('Recruitment batch no longer exists')
      }
      if (getEffectiveRecruitmentBatchStatus(batch, new Date()).status !== 'open') {
        await tx.automationReceipt.create({
          data: {
            eventId: event.id,
            handler: HANDLER,
            outcome: 'SKIPPED',
            diagnostic: 'Recruitment batch is not open at handling time',
          },
        })
        await this.complete(tx, event)
        return { eventId: event.id, status: 'skipped' }
      }

      const payload = this.recruitmentPayload(event.payload)
      const document = await this.content.createSystemFlashDraft(tx, {
        id: RECRUITMENT_AUTOMATION_ACTOR_ID,
        automation: 'recruitment-flash-draft',
        requestId: event.requestId,
      }, {
        slug: `recruitment-batch-${event.sourceId}-v${event.sourceVersion}`,
        title: `${payload.name} 报名已开启`,
        tag: 'recruitment',
        internalTarget: '/recruitment',
      })
      await tx.automationReceipt.create({
        data: {
          eventId: event.id,
          handler: HANDLER,
          outcome: 'CREATED',
          contentDocumentId: document.id,
        },
      })
      await this.complete(tx, event)
      return { eventId: event.id, status: 'processed' }
    })
  }

  private recruitmentPayload(payload: Prisma.JsonValue): { name: string } {
    if (!payload || Array.isArray(payload) || typeof payload !== 'object') {
      throw new PermanentAutomationError('Recruitment event payload is invalid')
    }
    const name = payload.name
    if (typeof name !== 'string' || !name.trim()) {
      throw new PermanentAutomationError('Recruitment event payload name is invalid')
    }
    return { name: name.trim() }
  }

  private handleActivityRegistrationOpened(event: ClaimedOutboxEvent): Promise<OutboxProcessResult> {
    return this.prisma.$transaction(async (tx) => {
      const priorReceipt = await tx.automationReceipt.findUnique({ where: { eventId: event.id } })
      if (priorReceipt) { await this.complete(tx, event); return { eventId: event.id, status: 'already_processed' } }
      const activity = await tx.activity.findUnique({ where: { id: event.sourceId }, include: { publishedRevision: true } })
      if (!activity || activity.status !== 'PUBLISHED' || !isActivityRegistrationOpen(activity, new Date()) || activity.version !== event.sourceVersion) {
        await tx.automationReceipt.create({ data: { eventId: event.id, handler: ACTIVITY_HANDLER, outcome: 'SKIPPED', diagnostic: 'Activity registration is no longer publicly open' } })
        await this.complete(tx, event)
        return { eventId: event.id, status: 'skipped' }
      }
      const payload = this.activityPayload(event.payload)
      const document = await this.content.createSystemFlashDraft(tx, { id: RECRUITMENT_AUTOMATION_ACTOR_ID, automation: 'activity-registration-flash-draft', requestId: event.requestId }, {
        slug: `activity-registration-${payload.slug}-v${event.sourceVersion}`,
        title: `${payload.title} registration is open`, tag: 'activity', internalTarget: payload.route,
      })
      await tx.automationReceipt.create({ data: { eventId: event.id, handler: ACTIVITY_HANDLER, outcome: 'CREATED', contentDocumentId: document.id } })
      await this.complete(tx, event)
      return { eventId: event.id, status: 'processed' }
    })
  }

  private activityPayload(payload: Prisma.JsonValue): { title: string; slug: string; route: string } {
    if (!payload || Array.isArray(payload) || typeof payload !== 'object') throw new PermanentAutomationError('Activity event payload is invalid')
    const { title, slug, route } = payload
    if (typeof title !== 'string' || !title.trim() || typeof slug !== 'string' || !slug.trim() || typeof route !== 'string' || !route.startsWith('/activities/')) throw new PermanentAutomationError('Activity event payload is invalid')
    return { title: title.trim(), slug: slug.trim(), route }
  }

  private async complete(tx: Prisma.TransactionClient, event: ClaimedOutboxEvent): Promise<void> {
    const completed = await tx.outboxEvent.updateMany({
      where: { id: event.id, lockedBy: event.lockedBy, processedAt: null },
      data: {
        processedAt: new Date(),
        lockedAt: null,
        lockedBy: null,
        lastError: null,
      },
    })
    if (completed.count !== 1) throw new LeaseLostError()
  }

  private async recordFailure(event: ClaimedOutboxEvent, error: unknown): Promise<OutboxProcessResult> {
    const permanent = error instanceof PermanentAutomationError
    const exhausted = event.attempts >= MAX_ATTEMPTS
    const deadLettered = permanent || exhausted
    const delayMilliseconds = Math.min(60_000, 1_000 * (2 ** Math.max(0, event.attempts - 1)))
    const message = this.diagnostic(error)
    const recorded = await this.prisma.outboxEvent.updateMany({
      where: { id: event.id, lockedBy: event.lockedBy, processedAt: null },
      data: {
        availableAt: new Date(Date.now() + delayMilliseconds),
        lockedAt: null,
        lockedBy: null,
        lastError: message,
        ...(deadLettered ? { processedAt: new Date() } : {}),
      },
    })
    if (recorded.count !== 1) return { eventId: event.id, status: 'lease_lost' }
    return { eventId: event.id, status: deadLettered ? 'dead_lettered' : 'retry_scheduled' }
  }

  private diagnostic(error: unknown): string {
    const message = error instanceof Error ? error.message : 'Unknown automation failure'
    return message.replace(/[\r\n\t]+/g, ' ').slice(0, 1_000)
  }
}

class PermanentAutomationError extends Error {}
class LeaseLostError extends Error {
  constructor() {
    super('Outbox lease was lost before state could be persisted')
  }
}

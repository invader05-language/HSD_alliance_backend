import { Injectable } from '@nestjs/common'
import { Prisma, type RecruitmentBatch } from '@prisma/client'

interface RecruitmentBatchOpenedInput {
  batch: Pick<RecruitmentBatch, 'id' | 'name' | 'startAt' | 'endAt' | 'timezone' | 'version'>
  requestId: string
}

@Injectable()
export class OutboxService {
  enqueueRecruitmentBatchOpened(tx: Prisma.TransactionClient, input: RecruitmentBatchOpenedInput) {
    const { batch } = input
    return tx.outboxEvent.create({
      data: {
        sourceDomain: 'recruitment-batch',
        sourceId: batch.id,
        eventType: 'recruitment.batch.opened',
        sourceVersion: batch.version,
        payload: {
          batchId: batch.id,
          name: batch.name,
          startAt: batch.startAt.toISOString(),
          endAt: batch.endAt.toISOString(),
          timezone: batch.timezone,
        },
        requestId: input.requestId,
      },
    })
  }

  enqueueActivityRegistrationOpened(tx: Prisma.TransactionClient, input: {
    activity: { id: string; slug: string; version: number }
    revision: { title: string; registrationEndAt: Date | null }
    requestId: string
  }) {
    return tx.outboxEvent.create({ data: {
      sourceDomain: 'activity', sourceId: input.activity.id,
      eventType: 'activity.registration.opened', sourceVersion: input.activity.version,
      payload: {
        title: input.revision.title, slug: input.activity.slug, route: `/activities/${input.activity.slug}`,
        registrationEndAt: input.revision.registrationEndAt?.toISOString() ?? null, registrationOpen: true,
      },
      requestId: input.requestId,
    } })
  }
}

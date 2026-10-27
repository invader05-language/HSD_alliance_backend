import 'reflect-metadata'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.factory'
import { ContentService } from '../src/content/content.service'
import { OutboxService } from '../src/outbox/outbox.service'
import { OutboxWorker, RECRUITMENT_AUTOMATION_ACTOR_ID } from '../src/outbox/outbox.worker'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'
import { resetDatabase } from './helpers/database'
import { assertOpaqueRequestId } from './helpers/request-id'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for outbox tests')
if (new URL(testDatabaseUrl).pathname !== '/hsd_test') {
  throw new Error('TEST_DATABASE_URL must target the hsd_test database')
}
process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin

type LoginHeaders = {
  cookie: string
  origin: string
  'x-csrf-token': string
  'x-request-id': string
}

describe('transactional recruitment outbox automation', () => {
  const prisma = new PrismaClient()
  let app: NestFastifyApplication
  let outbox: OutboxService
  let worker: OutboxWorker
  let content: ContentService

  beforeAll(async () => {
    await prisma.$connect()
    app = await createApp()
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
    outbox = app.get(OutboxService)
    worker = app.get(OutboxWorker)
    content = app.get(ContentService)
  })

  beforeEach(async () => resetDatabase(prisma))

  afterAll(async () => {
    await app?.close()
    await prisma.$disconnect()
  })

  async function login(username: string): Promise<LoginHeaders> {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { account: username, password: 'safe-password' },
    })
    expect(response.statusCode).toBe(201)
    return {
      cookie: authCookies(response.headers['set-cookie']),
      origin: testOrigin,
      'x-csrf-token': response.json().csrfToken,
      'x-request-id': `outbox-${username}`,
    }
  }

  async function seedOwner() {
    const center = await prisma.center.create({ data: { slug: 'outbox-center', name: 'Outbox Center' } })
    const owner = await createLoginAccount(prisma, `outbox-owner-${Date.now()}`, { adminLevel: 'OWNER' })
    return { center, owner, headers: await login(owner.username) }
  }

  async function createBatch(headers: LoginHeaders, centerId: string) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/recruitment/batches',
      headers,
      payload: {
        name: '2026 Autumn Recruitment',
        startAt: new Date(Date.now() + 24 * 60 * 60 * 1_000).toISOString(),
        endAt: new Date(Date.now() + 48 * 60 * 60 * 1_000).toISOString(),
        timezone: 'Asia/Shanghai',
        openCenterIds: [centerId],
        responsibleAccountIds: [],
      },
    })
    expect(response.statusCode).toBe(201)
    const batch = response.json() as { id: string; version: number; endAt: string }
    await prisma.recruitmentInterviewSlot.create({
      data: {
        batchId: batch.id,
        startAt: new Date(new Date(batch.endAt).getTime() + 60 * 60 * 1_000),
        endAt: new Date(new Date(batch.endAt).getTime() + 90 * 60 * 1_000),
        capacity: null,
      },
    })
    return batch
  }

  async function command(
    headers: LoginHeaders,
    batchId: string,
    name: 'publish' | 'open-now' | 'close' | 'reopen',
    expectedVersion: number,
  ) {
    return app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${batchId}/${name}`,
      headers,
      payload: {
        expectedVersion,
        ...(['open-now', 'close', 'reopen'].includes(name) ? { confirmed: true } : {}),
      },
    })
  }

  async function openBatch() {
    const context = await seedOwner()
    const created = await createBatch(context.headers, context.center.id)
    const published = await command(context.headers, created.id, 'publish', created.version)
    expect(published.statusCode).toBe(200)
    const opened = await command(context.headers, created.id, 'open-now', published.json().version)
    expect(opened.statusCode).toBe(200)
    await prisma.outboxEvent.updateMany({
      where: { sourceDomain: 'recruitment-batch', sourceId: created.id },
      data: { availableAt: new Date(0) },
    })
    return {
      ...context,
      batchId: created.id,
      opened: opened.json() as { version: number },
      openedRequestId: assertOpaqueRequestId(opened),
    }
  }

  it('commits one PII-free semantic event in the same successful open transaction', async () => {
    const context = await openBatch()

    const events = await prisma.outboxEvent.findMany()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      sourceDomain: 'recruitment-batch',
      sourceId: context.batchId,
      eventType: 'recruitment.batch.opened',
      sourceVersion: context.opened.version,
      attempts: 0,
      requestId: context.openedRequestId,
      lockedAt: null,
      processedAt: null,
      lastError: null,
    })
    expect(events[0].availableAt).toBeInstanceOf(Date)
    expect(events[0].payload).toEqual({
      batchId: context.batchId,
      name: '2026 Autumn Recruitment',
      startAt: expect.any(String),
      endAt: expect.any(String),
      timezone: 'Asia/Shanghai',
    })
    const serialized = JSON.stringify(events[0].payload)
    expect(serialized).not.toContain(context.owner.id)
    expect(serialized).not.toContain(context.owner.username)
    expect(serialized).not.toMatch(/contact|student|account|person|responsible/i)
  })

  it('rolls back the batch opening, audit and event when enqueue persistence fails', async () => {
    const context = await seedOwner()
    const created = await createBatch(context.headers, context.center.id)
    const published = await command(context.headers, created.id, 'publish', created.version)
    const failure = vi.spyOn(outbox, 'enqueueRecruitmentBatchOpened')
      .mockRejectedValueOnce(new Error('injected outbox failure'))

    try {
      const opened = await command(context.headers, created.id, 'open-now', published.json().version)
      const batch = await prisma.recruitmentBatch.findUniqueOrThrow({ where: { id: created.id } })

      expect(opened.statusCode).toBe(500)
      expect(batch).toMatchObject({ version: published.json().version, manualOverride: 'NONE' })
      expect(await prisma.outboxEvent.count()).toBe(0)
      expect(await prisma.auditEvent.count({ where: { action: 'recruitment.batch.opened' } })).toBe(0)
    } finally {
      failure.mockRestore()
    }
  })

  it('uses a durable receipt to make replay idempotent', async () => {
    const context = await openBatch()
    const first = await worker.processNext('replay-worker')
    const event = await prisma.outboxEvent.findFirstOrThrow()
    await prisma.outboxEvent.update({
      where: { id: event.id },
      data: { processedAt: null, lockedAt: null, lockedBy: null },
    })
    const replay = await worker.processNext('replay-worker')

    expect(first).toMatchObject({ eventId: event.id, status: 'processed' })
    expect(replay).toMatchObject({ eventId: event.id, status: 'already_processed' })
    expect(await prisma.automationReceipt.count({ where: { eventId: event.id } })).toBe(1)
    expect(await prisma.contentDocument.count({ where: { kind: 'FLASH' } })).toBe(1)
    expect(await prisma.contentRevision.count()).toBe(1)
    expect(context.opened.version).toBe(event.sourceVersion)
  })

  it('creates a new draft for a newly eligible reopened source version', async () => {
    const context = await openBatch()
    await worker.processNext('version-worker')
    const closed = await command(context.headers, context.batchId, 'close', context.opened.version)
    expect(closed.statusCode).toBe(200)
    const reopened = await command(context.headers, context.batchId, 'reopen', closed.json().version)
    expect(reopened.statusCode).toBe(200)
    await prisma.outboxEvent.updateMany({
      where: { sourceDomain: 'recruitment-batch', sourceId: context.batchId, sourceVersion: reopened.json().version },
      data: { availableAt: new Date(0) },
    })
    await worker.processNext('version-worker')

    expect((await prisma.outboxEvent.findMany({ orderBy: { sourceVersion: 'asc' } }))
      .map(({ sourceVersion }) => sourceVersion)).toEqual([context.opened.version, reopened.json().version])
    expect(await prisma.automationReceipt.count()).toBe(2)
    expect(await prisma.contentDocument.count({ where: { kind: 'FLASH', status: 'DRAFT' } })).toBe(2)
  })

  it('records a diagnostic skip without drafting when the source is closed before handling', async () => {
    const context = await openBatch()
    const closed = await command(context.headers, context.batchId, 'close', context.opened.version)
    expect(closed.statusCode).toBe(200)
    const result = await worker.processNext('closed-worker')
    const event = await prisma.outboxEvent.findFirstOrThrow()
    const receipt = await prisma.automationReceipt.findUniqueOrThrow({ where: { eventId: event.id } })

    expect(result).toMatchObject({ eventId: event.id, status: 'skipped' })
    expect(receipt).toMatchObject({ outcome: 'SKIPPED', contentDocumentId: null })
    expect(receipt.diagnostic).toContain('not open')
    expect(event.processedAt).not.toBeNull()
    expect(await prisma.contentDocument.count()).toBe(0)
  })

  it('lets concurrent workers claim one event only', async () => {
    await openBatch()
    const results = await Promise.all([
      worker.processNext('concurrent-a'),
      worker.processNext('concurrent-b'),
      worker.processNext('concurrent-c'),
      worker.processNext('concurrent-d'),
    ])

    expect(results.filter((result) => result?.status === 'processed')).toHaveLength(1)
    expect(results.filter((result) => result === null)).toHaveLength(3)
    expect(await prisma.automationReceipt.count()).toBe(1)
    expect(await prisma.contentDocument.count()).toBe(1)
  })

  it('fences a former worker after a stale lease is reclaimed', async () => {
    await openBatch()
    const formerClaim = await worker.claimNext('former-worker')
    expect(formerClaim).toMatchObject({ lockedBy: 'former-worker', attempts: 1 })
    await prisma.outboxEvent.update({
      where: { id: formerClaim!.id },
      data: { lockedAt: new Date(0) },
    })
    const successorClaim = await worker.claimNext('successor-worker')
    expect(successorClaim).toMatchObject({
      id: formerClaim!.id,
      lockedBy: 'successor-worker',
      attempts: 2,
    })
    const handedOff = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: formerClaim!.id } })

    const formerResult = await worker.processClaimed(formerClaim!)
    const afterFormer = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: formerClaim!.id } })

    expect(formerResult).toEqual({ eventId: formerClaim!.id, status: 'lease_lost' })
    expect(afterFormer).toMatchObject({
      lockedBy: 'successor-worker',
      lockedAt: handedOff.lockedAt,
      attempts: 2,
      availableAt: handedOff.availableAt,
      processedAt: null,
      lastError: null,
    })
    expect(await prisma.automationReceipt.count()).toBe(0)
    expect(await prisma.contentDocument.count()).toBe(0)
    expect(await worker.processNext('third-worker')).toBeNull()

    expect(await worker.processClaimed(successorClaim!)).toEqual({
      eventId: formerClaim!.id,
      status: 'processed',
    })
    expect(await prisma.automationReceipt.count()).toBe(1)
    expect(await prisma.contentDocument.count()).toBe(1)
  })

  it('keeps the system automation actor draft-only and denies review or publication transitions', async () => {
    await openBatch()
    await worker.processNext('restricted-worker')
    const document = await prisma.contentDocument.findFirstOrThrow({ include: { workingRevision: true } })

    expect(document).toMatchObject({ kind: 'FLASH', status: 'DRAFT', version: 1 })
    expect(document.workingRevision).toMatchObject({
      title: '2026 Autumn Recruitment 报名已开启',
      tag: 'recruitment',
      internalTarget: '/recruitment',
      summary: null,
      blocks: [{ type: 'paragraph', text: '2026 Autumn Recruitment 报名已开启' }],
    })
    const systemActor = { id: RECRUITMENT_AUTOMATION_ACTOR_ID, requestId: 'system-transition-attempt' }
    await expect(content.submitContentForReview(
      systemActor, document.id, { expectedVersion: document.version },
    )).rejects.toMatchObject({ code: 'PORTAL_CONTENT_PERMISSION_REQUIRED' })
    await expect(content.approveContentForPublication(
      systemActor, document.id, { expectedVersion: document.version },
    )).rejects.toMatchObject({ code: 'PORTAL_CONTENT_PERMISSION_REQUIRED' })
    await expect(content.publishContent(
      systemActor, document.id, { expectedVersion: document.version, confirmed: true },
    )).rejects.toMatchObject({ code: 'PORTAL_CONTENT_PERMISSION_REQUIRED' })
    expect(await prisma.contentDocument.findUniqueOrThrow({ where: { id: document.id } }))
      .toMatchObject({ status: 'DRAFT', publishedAt: null, approvedAt: null })
    expect(await prisma.auditEvent.count({
      where: { action: { in: ['content.review.submitted', 'content.publication.approved', 'content.published'] } },
    })).toBe(0)
  })

  it('bounds transient retries and leaves permanent failure diagnostics visible', async () => {
    await openBatch()
    const failure = vi.spyOn(content, 'createSystemFlashDraft')
      .mockRejectedValue(new Error('injected automation failure'))

    try {
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        const event = await prisma.outboxEvent.findFirstOrThrow()
        await prisma.outboxEvent.update({ where: { id: event.id }, data: { availableAt: new Date(0) } })
        const result = await worker.processNext(`failure-${attempt}`)
        expect(result?.status).toBe(attempt === 5 ? 'dead_lettered' : 'retry_scheduled')
      }
      const event = await prisma.outboxEvent.findFirstOrThrow()
      expect(event).toMatchObject({ attempts: 5, lastError: 'injected automation failure' })
      expect(event.processedAt).not.toBeNull()
      expect(await prisma.automationReceipt.count()).toBe(0)
      expect(await prisma.contentDocument.count()).toBe(0)
      expect(await worker.processNext('after-dead-letter')).toBeNull()
    } finally {
      failure.mockRestore()
    }
  })

  it('dead-letters a permanent invalid-payload failure immediately with diagnostics', async () => {
    await openBatch()
    const event = await prisma.outboxEvent.findFirstOrThrow()
    await prisma.outboxEvent.update({
      where: { id: event.id },
      data: { payload: { batchId: event.sourceId } },
    })

    const result = await worker.processNext('permanent-failure-worker')
    const failed = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: event.id } })

    expect(result).toEqual({ eventId: event.id, status: 'dead_lettered' })
    expect(failed).toMatchObject({
      attempts: 1,
      lockedAt: null,
      lockedBy: null,
      lastError: 'Recruitment event payload name is invalid',
    })
    expect(failed.processedAt).not.toBeNull()
    expect(await prisma.automationReceipt.count()).toBe(0)
    expect(await prisma.contentDocument.count()).toBe(0)
  })

  it('processes an open activity registration event into a draft and keeps its payload free of member data', async () => {
    const { center, owner } = await seedOwner()
    const activity = await prisma.activity.create({ data: {
      centerId: center.id, slug: 'outbox-activity', status: 'PUBLISHED', version: 4,
      registrationOpen: true, createdByAccountId: owner.id, publishedAt: new Date(),
    } })
    const revision = await prisma.activityRevision.create({ data: {
      activityId: activity.id, revisionNumber: 1, title: 'Outbox Activity', type: 'workshop', date: '2026-10-01', time: '19:00-21:00',
      location: 'Lab', summary: 'Summary', content: 'Content', agenda: ['Welcome'], registrationEndAt: new Date('2040-10-01T00:00:00.000Z'),
      publicSnapshot: { slug: 'outbox-activity', title: 'Outbox Activity' }, createdByAccountId: owner.id,
    } })
    await prisma.activity.update({ where: { id: activity.id }, data: { workingRevisionId: revision.id, publishedRevisionId: revision.id } })
    await prisma.$transaction((tx) => outbox.enqueueActivityRegistrationOpened(tx, {
      activity: { id: activity.id, slug: activity.slug, version: activity.version }, revision, requestId: 'outbox-activity-event',
    }))
    await prisma.outboxEvent.updateMany({ where: { sourceDomain: 'activity' }, data: { availableAt: new Date(0) } })

    const result = await worker.processNext('activity-worker')
    const event = await prisma.outboxEvent.findFirstOrThrow({ where: { sourceDomain: 'activity' } })

    expect(result).toEqual({ eventId: event.id, status: 'processed' })
    const receipt = await prisma.automationReceipt.findUniqueOrThrow({ where: { eventId: event.id }, include: { contentDocument: { include: { workingRevision: true } } } })
    expect(event.payload).toEqual({ title: 'Outbox Activity', slug: 'outbox-activity', route: '/activities/outbox-activity', registrationEndAt: '2040-10-01T00:00:00.000Z', registrationOpen: true })
    expect(JSON.stringify(event.payload)).not.toMatch(/account|member|person|center|id/i)
    expect(receipt).toMatchObject({ outcome: 'CREATED', contentDocument: { status: 'DRAFT', workingRevision: { title: 'Outbox Activity registration is open', tag: 'activity', internalTarget: '/activities/outbox-activity' } } })
  })
})

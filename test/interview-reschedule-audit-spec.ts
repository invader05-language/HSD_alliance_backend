import 'reflect-metadata'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.factory'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'
import { resetDatabase } from './helpers/database'

const databaseUrl = process.env.TEST_DATABASE_URL
if (!databaseUrl || new URL(databaseUrl).pathname !== '/hsd_test' || new URL(databaseUrl).hostname !== '127.0.0.1') {
  throw new Error('Audit requires disposable loopback hsd_test database')
}
process.env.DATABASE_URL = databaseUrl
process.env.CORS_ORIGIN = testOrigin

describe('interview reschedule closure audit against deployed source', () => {
  const prisma = new PrismaClient()
  let app: NestFastifyApplication
  beforeAll(async () => {
    await prisma.$connect()
    app = await createApp()
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
  })
  beforeEach(async () => { await resetDatabase(prisma) })
  afterAll(async () => { await app?.close(); await prisma.$disconnect() })

  async function actor(name: string, owner = false) {
    const account = await createLoginAccount(prisma, name, { adminLevel: owner ? 'OWNER' : 'MEMBER' })
    const response = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { account: name, password: 'safe-password' } })
    expect(response.statusCode, response.body).toBe(201)
    return { account, headers: { cookie: authCookies(response.headers['set-cookie']), origin: testOrigin, 'x-csrf-token': response.json().csrfToken } }
  }
  async function context() {
    const center = await prisma.center.create({ data: { slug: 'new-media', name: 'New Media' } })
    const member = await actor('audit-member')
    const owner = await actor('audit-owner', true)
    const now = Date.now()
    const batch = await prisma.recruitmentBatch.create({ data: {
      name: 'Isolated interview audit', startAt: new Date(now - 3600000), endAt: new Date(now + 3600000),
      lifecycleStatus: 'PUBLISHED', publishedAt: new Date(now), openCenters: { create: { centerId: center.id } },
    } })
    const slots = []
    for (let n = 0; n < 3; n++) slots.push(await prisma.recruitmentInterviewSlot.create({ data: {
      batchId: batch.id, startAt: new Date(now + (24 + n) * 3600000), endAt: new Date(now + (24 + n) * 3600000 + 1800000), capacity: 1,
    } }))
    const payload = (slotIndex: number) => ({ contact: '13800000000', preferences: [{ centerId: center.id, rank: 1 }], acceptsAdjustment: true, interviewSlotId: slots[slotIndex].publicToken })
    const base = '/api/v1/recruitment/batches/' + batch.publicToken
    const adminBase = '/api/v1/admin/recruitment/batches/' + batch.id
    const submitted = await app.inject({ method: 'POST', url: base + '/applications', headers: member.headers, payload: payload(0) })
    expect(submitted.statusCode, submitted.body).toBe(201)
    return { center, member, owner, batch, slots, payload, base, adminBase, application: submitted.json() }
  }
  async function count(slotId: string) {
    return prisma.recruitmentInterviewSelection.count({ where: { slotId, status: 'CONFIRMED' } })
  }
  const shanghai = (date: Date) => new Date(date.getTime() + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ')

  it('updates capacity, member GET, admin list/detail and fresh CSV after editing the submitted application', async () => {
    const c = await context()
    const changed = await app.inject({ method: 'PATCH', url: c.base + '/applications/' + c.application.id, headers: c.member.headers, payload: { ...c.payload(1), expectedVersion: 1 } })
    expect(changed.statusCode, changed.body).toBe(200)
    expect(await count(c.slots[0].id)).toBe(0)
    expect(await count(c.slots[1].id)).toBe(1)
    const audit = await prisma.auditEvent.findFirstOrThrow({
      where: { targetId: c.application.id, action: 'recruitment.application.updated' },
    })
    expect(audit.before).toMatchObject({ interviewSelection: {
      slotId: c.slots[0].id,
      status: 'CONFIRMED',
      startAtSnapshot: c.slots[0].startAt.toISOString(),
      version: 1,
    } })
    expect(audit.after).toMatchObject({ interviewSelection: {
      slotId: c.slots[1].id,
      status: 'CONFIRMED',
      startAtSnapshot: c.slots[1].startAt.toISOString(),
      version: 2,
    } })
    const current = await app.inject({ method: 'GET', url: '/api/v1/recruitment/current' })
    expect(current.json().batch.interviewSlots.find((slot: any) => slot.id === c.slots[0].publicToken).remainingCapacity).toBe(1)
    expect(current.json().batch.interviewSlots.find((slot: any) => slot.id === c.slots[1].publicToken).remainingCapacity).toBe(0)
    const reads = await Promise.all([
      app.inject({ method: 'GET', url: c.base + '/my-application', headers: c.member.headers }),
      app.inject({ method: 'GET', url: c.adminBase + '/applications', headers: c.owner.headers }),
      app.inject({ method: 'GET', url: c.adminBase + '/applications/' + c.application.id, headers: c.owner.headers }),
      app.inject({ method: 'GET', url: c.adminBase + '/applications/export.csv', headers: c.owner.headers }),
    ])
    for (const response of reads) expect(response.statusCode, response.body).toBe(200)
    expect(reads[0].json().application.interviewSelection.startAt).toBe(c.slots[1].startAt.toISOString())
    expect(reads[1].json().items[0].interviewSelection.startAt).toBe(c.slots[1].startAt.toISOString())
    expect(reads[2].json().interviewSelection.startAt).toBe(c.slots[1].startAt.toISOString())
    expect(reads[3].body).toContain(shanghai(c.slots[1].startAt))
    expect(reads[3].body).not.toContain(shanghai(c.slots[0].startAt))
    expect(await prisma.recruitmentApplication.count()).toBe(1)
    expect(await prisma.recruitmentApplicationPreference.count()).toBe(1)
  })

  it('returns the new interview snapshot immediately from the PATCH used by the member page', async () => {
    const c = await context()
    const changed = await app.inject({ method: 'PATCH', url: c.base + '/applications/' + c.application.id, headers: c.member.headers, payload: { ...c.payload(1), expectedVersion: 1 } })
    expect(changed.statusCode, changed.body).toBe(200)
    expect(changed.json().interviewSelection.startAt).toBe(c.slots[1].startAt.toISOString())
  })

  it('returns a fresh snapshot from the dedicated interview endpoint and rejects stale versions', async () => {
    const c = await context()
    const url = c.base + '/applications/' + c.application.id + '/interview-slot'
    const changed = await app.inject({ method: 'PATCH', url, headers: c.member.headers, payload: { expectedApplicationVersion: 1, interviewSlotId: c.slots[1].publicToken } })
    expect(changed.statusCode, changed.body).toBe(200)
    expect(changed.json().interviewSelection.startAt).toBe(c.slots[1].startAt.toISOString())
    const stale = await app.inject({ method: 'PATCH', url, headers: c.member.headers, payload: { expectedApplicationVersion: 1, interviewSlotId: c.slots[2].publicToken } })
    expect(stale.statusCode).toBe(409)
    expect(await count(c.slots[1].id)).toBe(1)
    expect(await count(c.slots[2].id)).toBe(0)
  })

  it('serializes two moves to the last seat and preserves the losing applicants prior seat', async () => {
    const c = await context()
    const second = await actor('audit-second')
    const submitted = await app.inject({ method: 'POST', url: c.base + '/applications', headers: second.headers, payload: c.payload(2) })
    expect(submitted.statusCode, submitted.body).toBe(201)
    const attempts = await Promise.all([
      app.inject({ method: 'PATCH', url: c.base + '/applications/' + c.application.id, headers: c.member.headers, payload: { ...c.payload(1), expectedVersion: 1 } }),
      app.inject({ method: 'PATCH', url: c.base + '/applications/' + submitted.json().id, headers: second.headers, payload: { ...c.payload(1), expectedVersion: 1 } }),
    ])
    expect(attempts.map(r => r.statusCode).sort()).toEqual([200, 409])
    expect(await count(c.slots[1].id)).toBe(1)
    expect(await count(c.slots[0].id) + await count(c.slots[2].id)).toBe(1)
    expect(await prisma.recruitmentInterviewSelection.count()).toBe(2)
  })

  it('invalidates a changed admin slot, releases its seat, notifies the member and permits dedicated reselection after closure', async () => {
    const c = await context()
    await prisma.recruitmentBatch.update({ where: { id: c.batch.id }, data: { lifecycleStatus: 'CLOSED', manualOverride: 'FORCE_CLOSED', closedAt: new Date() } })
    const reconcile = await app.inject({ method: 'PUT', url: c.adminBase + '/interview-slots', headers: c.owner.headers, payload: {
      expectedBatchVersion: 1, confirmed: true, slots: c.slots.map((slot, index) => ({
        publicToken: slot.publicToken, startAt: new Date(slot.startAt.getTime() + (index === 0 ? 600000 : 0)).toISOString(),
        endAt: new Date(slot.endAt.getTime() + (index === 0 ? 600000 : 0)).toISOString(), capacity: 1, status: 'ACTIVE',
      })),
    } })
    expect(reconcile.statusCode, reconcile.body).toBe(200)
    expect(await count(c.slots[0].id)).toBe(0)
    expect((await prisma.recruitmentInterviewSelection.findUniqueOrThrow({ where: { applicationId: c.application.id } })).status).toBe('RESELECTION_REQUIRED')
    expect(await prisma.memberNotification.count({ where: { recipientAccountId: c.member.account.id } })).toBe(1)
    const discovery = await app.inject({ method: 'GET', url: '/api/v1/recruitment/current' })
    expect(discovery.json().batch).toBeNull()
    const normal = await app.inject({ method: 'PATCH', url: c.base + '/applications/' + c.application.id, headers: c.member.headers, payload: { ...c.payload(1), expectedVersion: 1 } })
    expect(normal.statusCode).toBe(409)
    const reselected = await app.inject({ method: 'PATCH', url: c.base + '/applications/' + c.application.id + '/interview-slot', headers: c.member.headers, payload: { expectedApplicationVersion: 1, interviewSlotId: c.slots[1].publicToken } })
    expect(reselected.statusCode, reselected.body).toBe(200)
    expect(reselected.json().interviewSelection).toMatchObject({ status: 'CONFIRMED', startAt: c.slots[1].startAt.toISOString() })
    expect(await count(c.slots[1].id)).toBe(1)
  })

  it('lists the authenticated members own closed-batch application and exposes its reselection context', async () => {
    const c = await context()
    await prisma.recruitmentBatch.update({ where: { id: c.batch.id }, data: { lifecycleStatus: 'CLOSED', manualOverride: 'FORCE_CLOSED', closedAt: new Date() } })

    const [mine, interviewContext] = await Promise.all([
      app.inject({ method: 'GET', url: '/api/v1/recruitment/applications/mine?page=1&pageSize=20', headers: c.member.headers }),
      app.inject({ method: 'GET', url: '/api/v1/recruitment/batches/' + c.batch.publicToken + '/my-interview-context', headers: c.member.headers }),
    ])

    expect(mine.statusCode, mine.body).toBe(200)
    expect(mine.json()).toMatchObject({ total: 1, items: [{ application: { id: c.application.id }, batch: { id: c.batch.publicToken, effectiveStatus: 'closed' } }] })
    expect(interviewContext.statusCode, interviewContext.body).toBe(200)
    expect(interviewContext.json()).toMatchObject({
      application: { id: c.application.id, interviewSelection: { status: 'CONFIRMED' } },
      batch: { id: c.batch.publicToken, effectiveStatus: 'closed' },
      canChangeInterview: false,
      changeBlockedReason: 'BATCH_NOT_OPEN',
    })

    const notOwner = await actor('audit-second')
    const forbiddenContext = await app.inject({ method: 'GET', url: '/api/v1/recruitment/batches/' + c.batch.publicToken + '/my-interview-context', headers: notOwner.headers })
    expect(forbiddenContext.statusCode).toBe(404)
  })
})

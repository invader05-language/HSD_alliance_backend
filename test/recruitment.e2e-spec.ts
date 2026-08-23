import 'reflect-metadata'
import { PrismaClient } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.factory'
import { AuditService } from '../src/audit/audit.service'
import { RecruitmentService } from '../src/recruitment/recruitment.service'
import { getEffectiveRecruitmentBatchStatus } from '../src/recruitment/recruitment-status'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'
import { personFixture, resetDatabase } from './helpers/database'

const testDatabaseUrl = process.env.TEST_DATABASE_URL

if (!testDatabaseUrl) {
  throw new Error('TEST_DATABASE_URL is required for recruitment API tests')
}

const testDatabaseTarget = new URL(testDatabaseUrl)
const isTestDatabase =
  testDatabaseTarget.pathname === '/hsd_test' ||
  testDatabaseTarget.searchParams.get('schema') === 'hsd_test'

if (!isTestDatabase) {
  throw new Error('TEST_DATABASE_URL must target the hsd_test database or schema')
}

process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin

type LoginHeaders = {
  cookie: string
  origin: string
  'x-csrf-token': string
  'x-request-id': string
}

const isoFromNow = (hours: number) => new Date(Date.now() + hours * 60 * 60 * 1_000).toISOString()
const UUID_PATTERN = /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/i

describe('recruitment batch administration', () => {
  const prisma = new PrismaClient()
  let app: NestFastifyApplication

  beforeAll(async () => {
    await prisma.$connect()
    app = await createApp()
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
  })

  beforeEach(async () => {
    await resetDatabase(prisma)
  })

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
      'x-request-id': `recruitment-${username}`,
    }
  }

  async function seedActors() {
    const media = await prisma.center.create({ data: { slug: 'new-media', name: 'New Media' } })
    const planning = await prisma.center.create({ data: { slug: 'planning', name: 'Planning' } })
    const inactive = await prisma.center.create({ data: { slug: 'inactive', name: 'Inactive', active: false } })
    const owner = await createLoginAccount(prisma, 'recruitment-owner', { adminLevel: 'OWNER' })
    const admin = await createLoginAccount(prisma, 'recruitment-admin', {
      adminLevel: 'ADMIN',
      adminCenterId: media.id,
    })
    const member = await createLoginAccount(prisma, 'recruitment-member')
    return {
      media,
      planning,
      inactive,
      owner,
      admin,
      member,
      ownerHeaders: await login(owner.username),
      adminHeaders: await login(admin.username),
      memberHeaders: await login(member.username),
    }
  }

  const batchPayload = (openCenterIds: string[], responsibleAccountIds: string[], offset = 24) => ({
    name: '2026 Autumn Recruitment',
    startAt: isoFromNow(offset),
    endAt: isoFromNow(offset + 24),
    timezone: 'Asia/Shanghai',
    openCenterIds,
    responsibleAccountIds,
  })

  async function createBatch(headers: LoginHeaders, payload: Record<string, unknown>) {
    return app.inject({
      method: 'POST',
      url: '/api/v1/admin/recruitment/batches',
      headers,
      payload,
    })
  }

  async function command(
    headers: LoginHeaders,
    batchId: string,
    name: string,
    payload: Record<string, unknown>,
  ) {
    return app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${batchId}/${name}`,
      headers,
      payload,
    })
  }

  async function seedApplicationContext(options: { formal?: boolean; mustChangePassword?: boolean } = {}) {
    const media = await prisma.center.create({ data: { slug: 'new-media', name: 'New Media' } })
    const baize = await prisma.center.create({ data: { slug: 'baize-development', name: 'Baize' } })
    const planning = await prisma.center.create({ data: { slug: 'tuowei-planning', name: 'Tuowei Planning' } })
    const closed = await prisma.center.create({ data: { slug: 'talent-development', name: 'Talent Development' } })
    const member = await createLoginAccount(prisma, `applicant-${Date.now()}`, {
      mustChangePassword: options.mustChangePassword,
    })
    if (options.formal) {
      await prisma.person.update({ where: { id: member.person.id }, data: { status: 'FORMAL_MEMBER' } })
    }
    const batch = await prisma.recruitmentBatch.create({
      data: {
        name: 'Current recruitment',
        startAt: new Date(Date.now() - 60 * 60 * 1_000),
        endAt: new Date(Date.now() + 60 * 60 * 1_000),
        lifecycleStatus: 'PUBLISHED',
        publishedAt: new Date(),
        openCenters: { create: [media, baize, planning].map(({ id }) => ({ centerId: id })) },
      },
    })
    return {
      batch,
      member,
      memberHeaders: await login(member.username),
      centers: { media, baize, planning, closed },
    }
  }

  const applicationPayload = (
    centerId: string,
    extra: Record<string, unknown> = {},
  ) => ({
    contact: '13800000000',
    preferences: [{ centerId, rank: 1 }],
    acceptsAdjustment: true,
    ...extra,
  })

  async function submitApplication(
    headers: LoginHeaders,
    batchId: string,
    payload: Record<string, unknown>,
  ) {
    return app.inject({
      method: 'POST',
      url: `/api/v1/recruitment/batches/${batchId}/applications`,
      headers,
      payload,
    })
  }

  async function seedScopedRoster() {
    const media = await prisma.center.create({ data: { slug: 'new-media', name: '新媒体' } })
    const planning = await prisma.center.create({ data: { slug: 'tuowei-planning', name: '拓维策划' } })
    const owner = await createLoginAccount(prisma, 'roster-owner', { adminLevel: 'OWNER' })
    const mediaAdmin = await createLoginAccount(prisma, 'roster-media-admin', {
      adminLevel: 'ADMIN',
      adminCenterId: media.id,
    })
    const batch = await prisma.recruitmentBatch.create({
      data: {
        name: "O'Brien (秋)*",
        startAt: new Date('2026-08-01T00:00:00.000Z'),
        endAt: new Date('2026-08-31T00:00:00.000Z'),
        openCenters: { create: [{ centerId: media.id }, { centerId: planning.id }] },
      },
    })
    const mediaPerson = await prisma.person.create({
      data: { ...personFixture('roster-key-media'), name: 'Roster Key Media Current' },
    })
    const planningPerson = await prisma.person.create({
      data: { ...personFixture('planning-current'), name: 'Planning Current' },
    })
    const mediaApplication = await prisma.recruitmentApplication.create({
      data: {
        batchId: batch.id,
        personId: mediaPerson.id,
        contact: '=2+2',
        baizeDirection: null,
        acceptsAdjustment: true,
        batchNameSnapshot: batch.name,
        batchVersionAtSubmission: 1,
        applicantProfileSnapshot: {
          name: '媒体快照姓名',
          studentId: 'snapshot-media-id',
          grade: '2026',
          className: '软件工程 1 班',
          contact: '=2+2',
        },
        centerConfigurationSnapshot: [],
        submittedAt: new Date('2026-08-05T01:00:00.000Z'),
        preferences: {
          create: {
            rank: 'FIRST',
            centerId: media.id,
            centerSnapshot: { centerId: media.id, slug: media.slug, name: media.name },
          },
        },
      },
    })
    const planningApplication = await prisma.recruitmentApplication.create({
      data: {
        batchId: batch.id,
        personId: planningPerson.id,
        contact: '13800000001',
        acceptsAdjustment: false,
        batchNameSnapshot: batch.name,
        batchVersionAtSubmission: 1,
        applicantProfileSnapshot: {
          name: '策划快照姓名',
          studentId: 'snapshot-planning-id',
          grade: '2026',
          className: '软件工程 2 班',
          contact: '13800000001',
        },
        centerConfigurationSnapshot: [],
        submittedAt: new Date('2026-08-05T02:00:00.000Z'),
        preferences: {
          create: {
            rank: 'FIRST',
            centerId: planning.id,
            centerSnapshot: { centerId: planning.id, slug: planning.slug, name: planning.name },
          },
        },
      },
    })
    return {
      media,
      planning,
      owner,
      mediaAdmin,
      batch,
      mediaApplication,
      planningApplication,
      ownerHeaders: await login(owner.username),
      mediaAdminHeaders: await login(mediaAdmin.username),
    }
  }

  it('lets only an owner create and publish a draft aggregate with transactional audit', async () => {
    const actors = await seedActors()
    const payload = batchPayload([actors.media.id, actors.planning.id], [actors.admin.id])

    const deniedAdmin = await createBatch(actors.adminHeaders, payload)
    const deniedMember = await createBatch(actors.memberHeaders, payload)
    const created = await createBatch(actors.ownerHeaders, payload)
    const deniedPublish = await command(actors.adminHeaders, created.json().id, 'publish', { expectedVersion: 1 })
    const published = await command(actors.ownerHeaders, created.json().id, 'publish', { expectedVersion: 1 })

    expect(deniedAdmin.statusCode).toBe(403)
    expect(deniedAdmin.json().code).toBe('OWNER_PERMISSION_REQUIRED')
    expect(deniedMember.statusCode).toBe(403)
    expect(deniedMember.json().code).toBe('OWNER_PERMISSION_REQUIRED')
    expect(deniedPublish.statusCode).toBe(403)
    expect(deniedPublish.json().code).toBe('OWNER_PERMISSION_REQUIRED')
    expect(created.statusCode).toBe(201)
    expect(created.json()).toMatchObject({
      name: payload.name,
      lifecycleStatus: 'DRAFT',
      manualOverride: 'NONE',
      version: 1,
      effectiveStatus: 'draft',
      applicationCount: 0,
      openCenters: expect.arrayContaining([
        expect.objectContaining({ id: actors.media.id }),
        expect.objectContaining({ id: actors.planning.id }),
      ]),
      responsibleAccounts: [expect.objectContaining({ id: actors.admin.id, username: actors.admin.username })],
    })
    expect(published.statusCode).toBe(200)
    expect(published.json()).toMatchObject({ lifecycleStatus: 'PUBLISHED', version: 2, effectiveStatus: 'upcoming' })
    expect(await prisma.recruitmentBatchOpenCenter.count({ where: { batchId: created.json().id } })).toBe(2)
    expect(await prisma.recruitmentBatchResponsibleAccount.count({ where: { batchId: created.json().id } })).toBe(1)
    expect(await prisma.auditEvent.findMany({
      where: { targetId: created.json().id },
      orderBy: { createdAt: 'asc' },
      select: { actorAccountId: true, action: true, requestId: true },
    })).toEqual([
      { actorAccountId: actors.owner.id, action: 'recruitment.batch.created', requestId: actors.ownerHeaders['x-request-id'] },
      { actorAccountId: actors.owner.id, action: 'recruitment.batch.published', requestId: actors.ownerHeaders['x-request-id'] },
    ])
  })

  it('rejects invalid windows, inactive or unknown centers, unknown responsible accounts, and unknown fields atomically', async () => {
    const actors = await seedActors()
    const invalidWindow = await createBatch(actors.ownerHeaders, {
      ...batchPayload([actors.media.id], []),
      startAt: isoFromNow(48),
      endAt: isoFromNow(24),
    })
    const inactiveCenter = await createBatch(actors.ownerHeaders, batchPayload([actors.inactive.id], []))
    const unknownCenter = await createBatch(
      actors.ownerHeaders,
      batchPayload(['10000000-0000-4000-8000-000000000099'], []),
    )
    const unknownAccount = await createBatch(
      actors.ownerHeaders,
      batchPayload([actors.media.id], ['10000000-0000-4000-8000-000000000098']),
    )
    const blankName = await createBatch(actors.ownerHeaders, {
      ...batchPayload([actors.media.id], []),
      name: '  ',
    })
    const unknownField = await createBatch(actors.ownerHeaders, {
      ...batchPayload([actors.media.id], []),
      lifecycleStatus: 'PUBLISHED',
    })

    expect(invalidWindow.json().code).toBe('BATCH_INVALID_WINDOW')
    expect(inactiveCenter.json().code).toBe('CENTER_INACTIVE')
    expect(unknownCenter.json().code).toBe('CENTER_NOT_FOUND')
    expect(unknownAccount.json().code).toBe('ACCOUNT_NOT_FOUND')
    expect(blankName.statusCode).toBe(400)
    expect(blankName.json().code).toBe('VALIDATION_FAILED')
    expect(unknownField.statusCode).toBe(400)
    expect(unknownField.json().code).toBe('VALIDATION_FAILED')
    expect(await prisma.recruitmentBatch.count()).toBe(0)
    expect(await prisma.auditEvent.count()).toBe(0)
  })

  it('updates configuration with optimistic locking and replaces aggregate links in the audit transaction', async () => {
    const actors = await seedActors()
    const created = await createBatch(actors.ownerHeaders, batchPayload([actors.media.id], []))
    const updated = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/recruitment/batches/${created.json().id}`,
      headers: { ...actors.ownerHeaders, 'x-request-id': 'batch-update-request' },
      payload: {
        expectedVersion: 1,
        name: 'Updated Recruitment',
        openCenterIds: [actors.planning.id],
        responsibleAccountIds: [actors.admin.id],
        reason: 'Configuration approved',
      },
    })
    const stale = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/recruitment/batches/${created.json().id}`,
      headers: actors.ownerHeaders,
      payload: { expectedVersion: 1, name: 'Stale overwrite' },
    })

    expect(updated.statusCode).toBe(200)
    expect(updated.json()).toMatchObject({
      name: 'Updated Recruitment',
      version: 2,
      openCenters: [expect.objectContaining({ id: actors.planning.id })],
      responsibleAccounts: [expect.objectContaining({ id: actors.admin.id })],
    })
    expect(stale.statusCode).toBe(409)
    expect(stale.json().code).toBe('BATCH_VERSION_CONFLICT')
    expect(await prisma.auditEvent.findFirstOrThrow({ where: { action: 'recruitment.batch.updated' } })).toMatchObject({
      actorAccountId: actors.owner.id,
      reason: 'Configuration approved',
      requestId: 'batch-update-request',
      before: expect.objectContaining({ name: '2026 Autumn Recruitment', version: 1 }),
      after: expect.objectContaining({ name: 'Updated Recruitment', version: 2 }),
    })
    expect(await prisma.auditEvent.count({ where: { action: 'recruitment.batch.updated' } })).toBe(1)
  })

  it('enforces confirmations and lifecycle transitions while incrementing versions and audit events', async () => {
    const actors = await seedActors()
    const created = await createBatch(actors.ownerHeaders, batchPayload([actors.media.id], []))
    const batchId = created.json().id
    const publish = await command(actors.ownerHeaders, batchId, 'publish', { expectedVersion: 1 })
    const unconfirmedOpen = await command(actors.ownerHeaders, batchId, 'open-now', { expectedVersion: 2 })
    const opened = await command(actors.ownerHeaders, batchId, 'open-now', { expectedVersion: 2, confirmed: true })
    const paused = await command(actors.ownerHeaders, batchId, 'pause', { expectedVersion: 3, reason: 'Reviewing' })
    const resumed = await command(actors.ownerHeaders, batchId, 'resume', { expectedVersion: 4 })
    const unconfirmedClose = await command(actors.ownerHeaders, batchId, 'close', { expectedVersion: 5 })
    const closed = await command(actors.ownerHeaders, batchId, 'close', { expectedVersion: 5, confirmed: true })
    const unconfirmedReopen = await command(actors.ownerHeaders, batchId, 'reopen', { expectedVersion: 6 })
    const reopened = await command(actors.ownerHeaders, batchId, 'reopen', { expectedVersion: 6, confirmed: true })
    const invalidPublish = await command(actors.ownerHeaders, batchId, 'publish', { expectedVersion: 7 })

    expect(publish.statusCode).toBe(200)
    expect(unconfirmedOpen.json().code).toBe('CONFIRMATION_REQUIRED')
    expect(opened.json()).toMatchObject({ effectiveStatus: 'open', manualOverride: 'FORCE_OPEN', version: 3 })
    expect(paused.json()).toMatchObject({ effectiveStatus: 'paused', manualOverride: 'PAUSED', version: 4 })
    expect(resumed.json()).toMatchObject({ effectiveStatus: 'open', version: 5 })
    expect(unconfirmedClose.json().code).toBe('CONFIRMATION_REQUIRED')
    expect(closed.json()).toMatchObject({ effectiveStatus: 'closed', lifecycleStatus: 'CLOSED', version: 6 })
    expect(unconfirmedReopen.json().code).toBe('CONFIRMATION_REQUIRED')
    expect(reopened.json()).toMatchObject({ effectiveStatus: 'open', lifecycleStatus: 'PUBLISHED', version: 7 })
    expect(invalidPublish.statusCode).toBe(409)
    expect(invalidPublish.json().code).toBe('BATCH_INVALID_TRANSITION')
    expect((await prisma.auditEvent.findMany({
      where: { targetId: batchId },
      orderBy: { createdAt: 'asc' },
      select: { action: true },
    })).map(({ action }) => action)).toEqual([
      'recruitment.batch.created',
      'recruitment.batch.published',
      'recruitment.batch.opened',
      'recruitment.batch.paused',
      'recruitment.batch.resumed',
      'recruitment.batch.closed',
      'recruitment.batch.reopened',
    ])
  })

  it('rejects reopening an expired batch until its deadline is extended', async () => {
    const actors = await seedActors()
    const batch = await prisma.recruitmentBatch.create({
      data: {
        name: 'Expired recruitment',
        startAt: new Date(Date.now() - 48 * 60 * 60 * 1_000),
        endAt: new Date(Date.now() - 24 * 60 * 60 * 1_000),
        lifecycleStatus: 'CLOSED',
        manualOverride: 'FORCE_CLOSED',
      },
    })

    const rejected = await command(actors.ownerHeaders, batch.id, 'reopen', { expectedVersion: 1, confirmed: true })

    expect(rejected.statusCode).toBe(409)
    expect(rejected.json().code).toBe('BATCH_INVALID_TRANSITION')
    expect((await prisma.recruitmentBatch.findUniqueOrThrow({ where: { id: batch.id } })).version).toBe(1)
    expect(await prisma.auditEvent.count({ where: { targetId: batch.id } })).toBe(0)
  })

  it('maps overlapping published schedules to a stable conflict without a partial audit', async () => {
    const actors = await seedActors()
    const first = await createBatch(actors.ownerHeaders, batchPayload([actors.media.id], [], 72))
    const second = await createBatch(actors.ownerHeaders, {
      ...batchPayload([actors.planning.id], [], 84),
      name: 'Overlapping recruitment',
    })
    const firstPublished = await command(actors.ownerHeaders, first.json().id, 'publish', { expectedVersion: 1 })
    const overlap = await command(actors.ownerHeaders, second.json().id, 'publish', { expectedVersion: 1 })

    expect(firstPublished.statusCode).toBe(200)
    expect(overlap.statusCode).toBe(409)
    expect(overlap.json().code).toBe('BATCH_SCHEDULE_OVERLAP')
    expect(await prisma.auditEvent.count({
      where: { targetId: second.json().id, action: 'recruitment.batch.published' },
    })).toBe(0)
    expect(await prisma.recruitmentBatch.findUniqueOrThrow({ where: { id: second.json().id } })).toMatchObject({
      lifecycleStatus: 'DRAFT',
      version: 1,
    })
  })

  it.each([
    {
      commandName: 'open-now',
      lifecycleStatus: 'PUBLISHED',
      manualOverride: 'NONE',
      payload: { expectedVersion: 1, confirmed: true },
    },
    {
      commandName: 'resume',
      lifecycleStatus: 'PUBLISHED',
      manualOverride: 'PAUSED',
      payload: { expectedVersion: 1 },
    },
    {
      commandName: 'reopen',
      lifecycleStatus: 'CLOSED',
      manualOverride: 'FORCE_CLOSED',
      payload: { expectedVersion: 1, confirmed: true },
    },
  ] as const)(
    'rejects pre-start $commandName when its forced-open interval would collide with a later automatic opening',
    async ({ commandName, lifecycleStatus, manualOverride, payload }) => {
      const actors = await seedActors()
      const now = new Date()
      const automatic = await prisma.recruitmentBatch.create({
        data: {
          name: 'Earlier automatic recruitment',
          startAt: new Date(now.getTime() + 60 * 60 * 1_000),
          endAt: new Date(now.getTime() + 4 * 60 * 60 * 1_000),
          lifecycleStatus: 'PUBLISHED',
          manualOverride: 'NONE',
        },
      })
      const candidate = await prisma.recruitmentBatch.create({
        data: {
          name: `Later ${commandName} recruitment`,
          startAt: new Date(now.getTime() + 6 * 60 * 60 * 1_000),
          endAt: new Date(now.getTime() + 10 * 60 * 60 * 1_000),
          lifecycleStatus,
          manualOverride,
        },
      })

      const response = await command(actors.ownerHeaders, candidate.id, commandName, payload)
      const persisted = await prisma.recruitmentBatch.findUniqueOrThrow({ where: { id: candidate.id } })
      const advancedAt = new Date(now.getTime() + 2 * 60 * 60 * 1_000)
      const openAfterAdvance = [automatic, persisted].filter(
        (batch) => getEffectiveRecruitmentBatchStatus(batch, advancedAt).status === 'open',
      )

      expect(response.statusCode).toBe(409)
      expect(response.json().code).toBe('BATCH_ALREADY_OPEN')
      expect(openAfterAdvance).toHaveLength(1)
      expect(openAfterAdvance[0].id).toBe(automatic.id)
      expect(persisted).toMatchObject({ version: 1, lifecycleStatus, manualOverride })
      expect(await prisma.auditEvent.count({ where: { targetId: candidate.id } })).toBe(0)
    },
  )

  it('rejects publishing an upcoming batch whose automatic interval overlaps an already forced-open batch', async () => {
    const actors = await seedActors()
    const now = new Date()
    const upcoming = await prisma.recruitmentBatch.create({
      data: {
        name: 'Earlier draft recruitment',
        startAt: new Date(now.getTime() + 60 * 60 * 1_000),
        endAt: new Date(now.getTime() + 4 * 60 * 60 * 1_000),
      },
    })
    const forced = await prisma.recruitmentBatch.create({
      data: {
        name: 'Later forced recruitment',
        startAt: new Date(now.getTime() + 6 * 60 * 60 * 1_000),
        endAt: new Date(now.getTime() + 10 * 60 * 60 * 1_000),
        lifecycleStatus: 'PUBLISHED',
      },
    })
    const opened = await command(actors.ownerHeaders, forced.id, 'open-now', {
      expectedVersion: 1,
      confirmed: true,
    })

    const published = await command(actors.ownerHeaders, upcoming.id, 'publish', { expectedVersion: 1 })
    const persisted = await prisma.recruitmentBatch.findUniqueOrThrow({ where: { id: upcoming.id } })
    const advancedAt = new Date(now.getTime() + 2 * 60 * 60 * 1_000)
    const forcedAfter = await prisma.recruitmentBatch.findUniqueOrThrow({ where: { id: forced.id } })
    const openAfterAdvance = [persisted, forcedAfter].filter(
      (batch) => getEffectiveRecruitmentBatchStatus(batch, advancedAt).status === 'open',
    )

    expect(opened.statusCode).toBe(200)
    expect(published.statusCode).toBe(409)
    expect(published.json().code).toBe('BATCH_ALREADY_OPEN')
    expect(openAfterAdvance).toHaveLength(1)
    expect(openAfterAdvance[0].id).toBe(forced.id)
    expect(persisted).toMatchObject({ lifecycleStatus: 'DRAFT', manualOverride: 'NONE', version: 1 })
    expect(await prisma.auditEvent.count({
      where: { targetId: upcoming.id, action: 'recruitment.batch.published' },
    })).toBe(0)
  })

  it('rejects moving an upcoming published interval into an already forced-open batch', async () => {
    const actors = await seedActors()
    const now = new Date()
    const forced = await prisma.recruitmentBatch.create({
      data: {
        name: 'Forced recruitment',
        startAt: new Date(now.getTime() + 6 * 60 * 60 * 1_000),
        endAt: new Date(now.getTime() + 10 * 60 * 60 * 1_000),
        lifecycleStatus: 'PUBLISHED',
      },
    })
    const upcoming = await prisma.recruitmentBatch.create({
      data: {
        name: 'Initially non-overlapping recruitment',
        startAt: new Date(now.getTime() + 12 * 60 * 60 * 1_000),
        endAt: new Date(now.getTime() + 14 * 60 * 60 * 1_000),
        lifecycleStatus: 'PUBLISHED',
      },
    })
    const opened = await command(actors.ownerHeaders, forced.id, 'open-now', {
      expectedVersion: 1,
      confirmed: true,
    })

    const updated = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/recruitment/batches/${upcoming.id}`,
      headers: actors.ownerHeaders,
      payload: {
        expectedVersion: 1,
        startAt: new Date(now.getTime() + 2 * 60 * 60 * 1_000).toISOString(),
        endAt: new Date(now.getTime() + 4 * 60 * 60 * 1_000).toISOString(),
      },
    })
    const persisted = await prisma.recruitmentBatch.findUniqueOrThrow({ where: { id: upcoming.id } })
    const forcedAfter = await prisma.recruitmentBatch.findUniqueOrThrow({ where: { id: forced.id } })
    const advancedAt = new Date(now.getTime() + 3 * 60 * 60 * 1_000)
    const openAfterAdvance = [persisted, forcedAfter].filter(
      (batch) => getEffectiveRecruitmentBatchStatus(batch, advancedAt).status === 'open',
    )

    expect(opened.statusCode).toBe(200)
    expect(updated.statusCode).toBe(409)
    expect(updated.json().code).toBe('BATCH_ALREADY_OPEN')
    expect(openAfterAdvance).toHaveLength(1)
    expect(openAfterAdvance[0].id).toBe(forced.id)
    expect(persisted).toMatchObject({
      startAt: upcoming.startAt,
      endAt: upcoming.endAt,
      lifecycleStatus: 'PUBLISHED',
      manualOverride: 'NONE',
      version: 1,
    })
    expect(await prisma.auditEvent.count({
      where: { targetId: upcoming.id, action: 'recruitment.batch.updated' },
    })).toBe(0)
  })

  it('serializes concurrent open-now commands so exactly one batch becomes effectively open', async () => {
    const actors = await seedActors()
    const first = await createBatch(actors.ownerHeaders, batchPayload([actors.media.id], [], 96))
    const second = await createBatch(actors.ownerHeaders, {
      ...batchPayload([actors.planning.id], [], 144),
      name: 'Later recruitment',
    })
    await command(actors.ownerHeaders, first.json().id, 'publish', { expectedVersion: 1 })
    await command(actors.ownerHeaders, second.json().id, 'publish', { expectedVersion: 1 })

    const responses = await Promise.all([
      command(actors.ownerHeaders, first.json().id, 'open-now', { expectedVersion: 2, confirmed: true }),
      command(actors.ownerHeaders, second.json().id, 'open-now', { expectedVersion: 2, confirmed: true }),
    ])

    expect(responses.filter(({ statusCode }) => statusCode === 200)).toHaveLength(1)
    expect(responses.filter(({ statusCode }) => statusCode === 409)).toHaveLength(1)
    expect(responses.map((response) => response.json().code)).toContain('BATCH_ALREADY_OPEN')
    const batches = await prisma.recruitmentBatch.findMany({ orderBy: { name: 'asc' } })
    expect(batches.filter(({ manualOverride }) => manualOverride === 'FORCE_OPEN')).toHaveLength(1)
    expect(await prisma.auditEvent.count({ where: { action: 'recruitment.batch.opened' } })).toBe(1)
  })

  it('allows scoped administrators to read batch metadata with only their first-choice application count', async () => {
    const actors = await seedActors()
    const batch = await prisma.recruitmentBatch.create({
      data: {
        name: 'Scoped recruitment',
        startAt: new Date(isoFromNow(24)),
        endAt: new Date(isoFromNow(48)),
        openCenters: {
          create: [{ centerId: actors.media.id }, { centerId: actors.planning.id }],
        },
        responsibleAccounts: { create: { accountId: actors.admin.id } },
      },
    })
    const batchId = batch.id
    for (const [index, center] of [actors.media, actors.planning].entries()) {
      const person = await prisma.person.create({ data: personFixture(`scope-applicant-${index}`) })
      await prisma.recruitmentApplication.create({
        data: {
          batchId,
          personId: person.id,
          contact: `1380000000${index}`,
          acceptsAdjustment: false,
          batchNameSnapshot: batch.name,
          batchVersionAtSubmission: 1,
          applicantProfileSnapshot: {},
          centerConfigurationSnapshot: [],
          preferences: {
            create: { rank: 'FIRST', centerId: center.id, centerSnapshot: { id: center.id, name: center.name } },
          },
        },
      })
    }

    const scopedList = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/recruitment/batches',
      headers: { cookie: actors.adminHeaders.cookie },
    })
    const scopedDetail = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/recruitment/batches/${batchId}`,
      headers: { cookie: actors.adminHeaders.cookie },
    })
    const ownerDetail = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/recruitment/batches/${batchId}`,
      headers: { cookie: actors.ownerHeaders.cookie },
    })
    const memberDenied = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/recruitment/batches',
      headers: { cookie: actors.memberHeaders.cookie },
    })

    expect(scopedList.statusCode).toBe(200)
    expect(scopedList.json()).toMatchObject({ page: 1, pageSize: 20, total: 1 })
    expect(scopedList.json().items).toEqual([expect.objectContaining({ id: batchId, applicationCount: 1 })])
    expect(scopedDetail.json()).toMatchObject({ id: batchId, applicationCount: 1 })
    expect(ownerDetail.json()).toMatchObject({ id: batchId, applicationCount: 2 })
    expect(memberDenied.statusCode).toBe(403)
    expect(memberDenied.json().code).toBe('FORBIDDEN')
    expect(scopedDetail.body).not.toMatch(/passwordHash|csrfTokenHash|tokenHash/)
  })

  it('rejects an administrator metadata read when the live account has no center scope', async () => {
    const unscoped = await createLoginAccount(prisma, 'unscoped-recruitment-admin', { adminLevel: 'ADMIN' })
    const headers = await login(unscoped.username)

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/recruitment/batches',
      headers: { cookie: headers.cookie },
    })

    expect(response.statusCode).toBe(403)
    expect(response.json().code).toBe('ADMIN_CENTER_SCOPE_REQUIRED')
  })

  it('forces a scoped admin to its first-choice group even if a query asks for another center', async () => {
    const context = await seedScopedRoster()

    const scoped = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/applications?firstChoiceCenterId=${context.planning.id}`,
      headers: { cookie: context.mediaAdminHeaders.cookie },
    })
    const owner = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/applications`,
      headers: { cookie: context.ownerHeaders.cookie },
    })

    expect(scoped.statusCode).toBe(200)
    expect(scoped.json()).toMatchObject({ page: 1, pageSize: 20, total: 1 })
    expect(scoped.json().items).toEqual([expect.objectContaining({ id: context.mediaApplication.id })])
    expect(scoped.body).not.toContain(context.planningApplication.id)
    expect(owner.statusCode).toBe(200)
    expect(owner.json().items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: context.mediaApplication.id }),
      expect.objectContaining({ id: context.planningApplication.id }),
    ]))
  })

  it('accepts the explicit roster page and page-size boundaries', async () => {
    const context = await seedScopedRoster()

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/applications?page=100000&pageSize=100`,
      headers: { cookie: context.ownerHeaders.cookie },
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({ page: 100000, pageSize: 100, total: 2, items: [] })
  })

  it('rejects oversized roster pages and page sizes before they reach Prisma', async () => {
    const context = await seedScopedRoster()

    const oversizedPage = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/applications?page=100001`,
      headers: { cookie: context.ownerHeaders.cookie },
    })
    const oversizedPageSize = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/applications?pageSize=101`,
      headers: { cookie: context.ownerHeaders.cookie },
    })

    expect(oversizedPage.statusCode).toBe(400)
    expect(oversizedPage.json()).toMatchObject({ code: 'VALIDATION_FAILED' })
    expect(oversizedPageSize.statusCode).toBe(400)
    expect(oversizedPageSize.json()).toMatchObject({ code: 'VALIDATION_FAILED' })
  })

  it('denies a guessed application detail outside the administrator first-choice scope', async () => {
    const context = await seedScopedRoster()

    const denied = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/applications/${context.planningApplication.id}`,
      headers: { cookie: context.mediaAdminHeaders.cookie },
    })
    const owner = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/applications/${context.planningApplication.id}`,
      headers: { cookie: context.ownerHeaders.cookie },
    })

    expect(denied.statusCode).toBe(403)
    expect(denied.json()).toMatchObject({ code: 'CENTER_SCOPE_FORBIDDEN' })
    expect(denied.body).not.toContain('策划快照姓名')
    expect(owner.statusCode).toBe(200)
    expect(owner.json()).toMatchObject({ id: context.planningApplication.id })
  })

  it('uses identical keyword, first-choice scope and submitted order for list and CSV', async () => {
    const context = await seedScopedRoster()
    const laterPerson = await prisma.person.create({
      data: { ...personFixture('roster-key-later'), name: 'Roster Key Later Current' },
    })
    const later = await prisma.recruitmentApplication.create({
      data: {
        batchId: context.batch.id,
        personId: laterPerson.id,
        contact: '13800000002',
        acceptsAdjustment: false,
        batchNameSnapshot: context.batch.name,
        batchVersionAtSubmission: 1,
        applicantProfileSnapshot: {
          name: '较晚媒体快照', studentId: 'snapshot-media-later', grade: '2026', className: '2 班', contact: '13800000002',
        },
        centerConfigurationSnapshot: [],
        submittedAt: new Date('2026-08-05T03:00:00.000Z'),
        preferences: {
          create: {
            rank: 'FIRST',
            centerId: context.media.id,
            centerSnapshot: { centerId: context.media.id, slug: context.media.slug, name: context.media.name },
          },
        },
      },
    })
    const query = `keyword=roster-key&firstChoiceCenterId=${context.planning.id}&sort=submittedAt.asc`

    const list = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/applications?${query}`,
      headers: { cookie: context.mediaAdminHeaders.cookie },
    })
    const csv = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/applications/export.csv?${query}`,
      headers: { cookie: context.mediaAdminHeaders.cookie },
    })

    expect(list.statusCode).toBe(200)
    expect(list.json().items.map((item: { id: string }) => item.id)).toEqual([
      context.mediaApplication.id,
      later.id,
    ])
    expect(csv.statusCode).toBe(200)
    expect(csv.body.indexOf('媒体快照姓名')).toBeLessThan(csv.body.indexOf('较晚媒体快照'))
    expect(csv.body).not.toContain('策划快照姓名')
  })

  it('exports exactly nine authorized columns as safe UTF-8 CSV', async () => {
    const context = await seedScopedRoster()

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/applications/export.csv`,
      headers: { cookie: context.mediaAdminHeaders.cookie },
    })

    expect(response.statusCode).toBe(200)
    expect(response.headers['content-type']).toContain('text/csv')
    expect(response.body.startsWith('\uFEFF"姓名","学号","联系方式","第一志愿","第二志愿","第三志愿","白泽方向","是否接受调剂","提交时间"')).toBe(true)
    expect(response.body).toContain('"\'=2+2"')
    const disposition = response.headers['content-disposition']
    const dispositionParts = disposition?.match(
      /^attachment; filename="([\x20-\x7E]+)"; filename\*=UTF-8''(.+)$/,
    )
    expect(dispositionParts).not.toBeNull()
    const [, asciiFilename = '', encodedFilename = ''] = dispositionParts ?? []
    expect(asciiFilename).toMatch(/^HSD-O'Brien \(-\)--roster-\d{8}-\d{4}\.csv$/)
    expect(encodedFilename).toMatch(/^(?:[A-Za-z0-9._~-]|%[0-9A-F]{2})+$/)
    expect(encodedFilename).not.toMatch(/[!'()*]/)
    expect(decodeURIComponent(encodedFilename))
      .toMatch(/^HSD-O'Brien \(秋\)--报名名单-\d{8}-\d{4}\.csv$/)
    expect(response.body).not.toMatch(/passwordHash|csrfToken|applicationId|batchId|grade|className/)
    const rows = response.body.slice(1).split('\r\n')
    expect(rows.every((row) => (row.match(/","/g) ?? []).length === 8)).toBe(true)
  })

  it('returns current and upcoming discovery with no UUIDs or responsible identities', async () => {
    const context = await seedApplicationContext()
    const owner = await createLoginAccount(prisma, 'public-batch-owner', { adminLevel: 'OWNER' })
    await prisma.recruitmentBatchResponsibleAccount.create({
      data: { batchId: context.batch.id, accountId: owner.id },
    })
    const upcoming = await prisma.recruitmentBatch.create({
      data: {
        name: 'Nearest upcoming recruitment',
        startAt: new Date(Date.now() + 2 * 60 * 60 * 1_000),
        endAt: new Date(Date.now() + 3 * 60 * 60 * 1_000),
        lifecycleStatus: 'PUBLISHED',
        openCenters: { create: { centerId: context.centers.media.id } },
      },
    })
    await prisma.recruitmentBatch.create({
      data: {
        name: 'Later upcoming recruitment',
        startAt: new Date(Date.now() + 4 * 60 * 60 * 1_000),
        endAt: new Date(Date.now() + 5 * 60 * 60 * 1_000),
        lifecycleStatus: 'PUBLISHED',
        openCenters: { create: { centerId: context.centers.planning.id } },
      },
    })

    const currentResponse = await app.inject({ method: 'GET', url: '/api/v1/recruitment/current' })
    const upcomingResponse = await app.inject({ method: 'GET', url: '/api/v1/recruitment/upcoming' })

    expect(currentResponse.statusCode).toBe(200)
    expect(upcomingResponse.statusCode).toBe(200)
    for (const body of [currentResponse.body, upcomingResponse.body]) {
      expect(body).not.toMatch(UUID_PATTERN)
      expect(body).not.toMatch(/responsibleAccount|studentId|username|adminLevel/)
    }
    expect(currentResponse.json()).toMatchObject({
      batch: {
        id: expect.any(String),
        effectiveStatus: 'open',
        openCenters: expect.arrayContaining([{ slug: 'baize-development', name: 'Baize' }]),
      },
    })
    expect(upcomingResponse.json()).toMatchObject({
      batch: { id: expect.any(String), effectiveStatus: 'upcoming' },
    })
  })

  it('returns null discovery results when no published batch matches', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/recruitment/current' })).json()).toEqual({ batch: null })
    expect((await app.inject({ method: 'GET', url: '/api/v1/recruitment/upcoming' })).json()).toEqual({ batch: null })
  })

  it('excludes an inactive configured center from public discovery', async () => {
    const context = await seedApplicationContext()
    await prisma.center.update({ where: { id: context.centers.planning.id }, data: { active: false } })

    const response = await app.inject({ method: 'GET', url: '/api/v1/recruitment/current' })

    expect(response.statusCode).toBe(200)
    expect(response.json().batch.openCenters).not.toContainEqual(
      expect.objectContaining({ slug: context.centers.planning.slug }),
    )
    expect(response.json().batch.openCenters).toEqual(expect.arrayContaining([
      { slug: context.centers.media.slug, name: context.centers.media.name },
      { slug: context.centers.baize.slug, name: context.centers.baize.name },
    ]))
  })

  it('rejects an inactive configured center and snapshots it as unavailable', async () => {
    const context = await seedApplicationContext()
    await prisma.center.update({ where: { id: context.centers.planning.id }, data: { active: false } })

    const rejected = await submitApplication(
      context.memberHeaders,
      context.batch.id,
      applicationPayload(context.centers.planning.id),
    )
    const submitted = await submitApplication(
      context.memberHeaders,
      context.batch.id,
      applicationPayload(context.centers.media.id),
    )
    const persisted = await prisma.recruitmentApplication.findUniqueOrThrow({
      where: { id: submitted.json().id },
      select: { centerConfigurationSnapshot: true },
    })
    const planningSnapshot = (persisted.centerConfigurationSnapshot as Array<{
      centerId: string
      slug: string
      name: string
      availableAtSubmission: boolean
    }>).find(({ centerId }) => centerId === context.centers.planning.id)

    expect(rejected.statusCode).toBe(422)
    expect(rejected.json().code).toBe('CENTER_NOT_AVAILABLE')
    expect(submitted.statusCode).toBe(201)
    expect(planningSnapshot).toEqual({
      centerId: context.centers.planning.id,
      slug: 'tuowei-planning',
      name: 'Tuowei Planning',
      availableAtSubmission: false,
    })
  })

  it.each([
    [1, 'HARMONYOS_DEVELOPMENT'],
    [2, 'BACKEND_ARCHITECTURE'],
    [3, 'EMBEDDED_DEVELOPMENT'],
  ] as const)('submits Baize at rank %i with a direction', async (rank, direction) => {
    const context = await seedApplicationContext()
    const centers = [context.centers.media, context.centers.planning]
    centers.splice(rank - 1, 0, context.centers.baize)
    const response = await submitApplication(context.memberHeaders, context.batch.id, {
      contact: '13800000000',
      preferences: centers.slice(0, rank).map((center, index) => ({ centerId: center.id, rank: index + 1 })),
      baizeDirection: direction,
      acceptsAdjustment: true,
    })

    expect(response.statusCode).toBe(201)
    expect(response.json().preferences.find((item: { rank: number }) => item.rank === rank).center.slug).toBe('baize-development')
    expect(response.body).not.toMatch(/applicantProfileSnapshot|centerConfigurationSnapshot|batchNameSnapshot|studentId/)
    expect(await prisma.person.findUniqueOrThrow({ where: { id: context.member.person.id } })).toMatchObject({
      status: 'PREPARATORY',
    })
    expect(await prisma.centerMembership.count({ where: { personId: context.member.person.id } })).toBe(0)
  })

  it('rejects invalid Baize use, rank ordering, duplicate and unavailable centers atomically', async () => {
    const context = await seedApplicationContext()
    const submit = (payload: Record<string, unknown>) =>
      submitApplication(context.memberHeaders, context.batch.id, payload)

    const missingDirection = await submit(applicationPayload(context.centers.baize.id))
    const strayDirection = await submit(applicationPayload(context.centers.media.id, {
      baizeDirection: 'BACKEND_ARCHITECTURE',
    }))
    const rankGap = await submit({
      contact: '13800000000',
      preferences: [
        { centerId: context.centers.media.id, rank: 1 },
        { centerId: context.centers.planning.id, rank: 3 },
      ],
      acceptsAdjustment: false,
    })
    const duplicate = await submit({
      contact: '13800000000',
      preferences: [
        { centerId: context.centers.media.id, rank: 1 },
        { centerId: context.centers.media.id, rank: 2 },
      ],
      acceptsAdjustment: false,
    })
    const unavailable = await submit(applicationPayload(context.centers.closed.id))

    expect(missingDirection.json().code).toBe('BAIZE_DIRECTION_REQUIRED')
    expect(strayDirection.json().code).toBe('BAIZE_DIRECTION_NOT_ALLOWED')
    expect(rankGap.json().code).toBe('PREFERENCE_RANK_INVALID')
    expect(duplicate.json().code).toBe('PREFERENCE_DUPLICATED')
    expect(unavailable.json().code).toBe('CENTER_NOT_AVAILABLE')
    expect(await prisma.recruitmentApplication.count()).toBe(0)
    expect(await prisma.auditEvent.count()).toBe(0)
  })

  it('uses the server-selected current batch and rejects formal applicants', async () => {
    const context = await seedApplicationContext({ formal: true })
    const upcoming = await prisma.recruitmentBatch.create({
      data: {
        name: 'Client nominated upcoming batch',
        startAt: new Date(Date.now() + 2 * 60 * 60 * 1_000),
        endAt: new Date(Date.now() + 3 * 60 * 60 * 1_000),
        lifecycleStatus: 'PUBLISHED',
        openCenters: { create: { centerId: context.centers.media.id } },
      },
    })

    const wrongBatch = await submitApplication(
      context.memberHeaders,
      upcoming.id,
      applicationPayload(context.centers.media.id),
    )
    const ineligible = await submitApplication(
      context.memberHeaders,
      context.batch.id,
      applicationPayload(context.centers.media.id),
    )

    expect(wrongBatch.json().code).toBe('BATCH_NOT_OPEN')
    expect(ineligible.json().code).toBe('APPLICANT_NOT_ELIGIBLE')
    expect(await prisma.recruitmentApplication.count()).toBe(0)
  })

  it('allows a not-admitted person to apply without changing identity or membership', async () => {
    const context = await seedApplicationContext()
    await prisma.person.update({
      where: { id: context.member.person.id },
      data: { status: 'NOT_ADMITTED' },
    })

    const response = await submitApplication(
      context.memberHeaders,
      context.batch.id,
      applicationPayload(context.centers.media.id),
    )

    expect(response.statusCode).toBe(201)
    expect(await prisma.person.findUniqueOrThrow({ where: { id: context.member.person.id } }))
      .toMatchObject({ status: 'NOT_ADMITTED' })
    expect(await prisma.centerMembership.count({ where: { personId: context.member.person.id } })).toBe(0)
  })

  it('accepts opaque discovery tokens and center slugs while preserving legacy UUID submission', async () => {
    const context = await seedApplicationContext()
    const legacyMember = await createLoginAccount(prisma, `legacy-applicant-${Date.now()}`)
    const legacyHeaders = await login(legacyMember.username)

    const discovery = await app.inject({ method: 'GET', url: '/api/v1/recruitment/current' })
    const publicBatchToken = discovery.json().batch.id as string
    const tokenSubmission = await submitApplication(
      context.memberHeaders,
      publicBatchToken,
      applicationPayload(context.centers.media.slug),
    )
    const legacySubmission = await submitApplication(
      legacyHeaders,
      context.batch.id,
      applicationPayload(context.centers.planning.id),
    )
    const persisted = await prisma.recruitmentApplication.findMany({
      orderBy: { submittedAt: 'asc' },
      include: { preferences: true },
    })

    expect(publicBatchToken).toMatch(/^[0-9a-f]{32}$/)
    expect(tokenSubmission.statusCode, tokenSubmission.body).toBe(201)
    expect(legacySubmission.statusCode, legacySubmission.body).toBe(201)
    expect(persisted).toHaveLength(2)
    expect(persisted.map(({ batchId }) => batchId)).toEqual([context.batch.id, context.batch.id])
    expect(persisted.map(({ preferences }) => preferences[0]?.centerId)).toEqual([
      context.centers.media.id,
      context.centers.planning.id,
    ])
  })

  it('uses the public batch token for the complete member application lifecycle', async () => {
    const context = await seedApplicationContext()
    const discovery = await app.inject({ method: 'GET', url: '/api/v1/recruitment/current' })
    const publicBatchToken = discovery.json().batch.id as string

    const submitted = await submitApplication(
      context.memberHeaders,
      publicBatchToken,
      applicationPayload(context.centers.media.id),
    )
    const read = await app.inject({
      method: 'GET',
      url: `/api/v1/recruitment/batches/${publicBatchToken}/my-application`,
      headers: { cookie: context.memberHeaders.cookie },
    })
    const edited = await app.inject({
      method: 'PATCH',
      url: `/api/v1/recruitment/batches/${publicBatchToken}/applications/${submitted.json().id}`,
      headers: { ...context.memberHeaders, 'x-request-id': 'public-token-application-edit' },
      payload: {
        expectedVersion: 1,
        ...applicationPayload(context.centers.planning.id),
      },
    })
    const withdrawn = await app.inject({
      method: 'POST',
      url: `/api/v1/recruitment/batches/${publicBatchToken}/applications/${submitted.json().id}/withdraw`,
      headers: { ...context.memberHeaders, 'x-request-id': 'public-token-application-withdraw' },
      payload: { expectedVersion: 2 },
    })
    const afterWithdraw = await app.inject({
      method: 'GET',
      url: `/api/v1/recruitment/batches/${publicBatchToken}/my-application`,
      headers: { cookie: context.memberHeaders.cookie },
    })

    expect(submitted.statusCode, submitted.body).toBe(201)
    expect(read.statusCode, read.body).toBe(200)
    expect(read.json()).toMatchObject({ application: { id: submitted.json().id, status: 'SUBMITTED', version: 1 } })
    expect(edited.statusCode, edited.body).toBe(200)
    expect(edited.json()).toMatchObject({ id: submitted.json().id, status: 'SUBMITTED', version: 2 })
    expect(withdrawn.statusCode, withdrawn.body).toBe(200)
    expect(withdrawn.json()).toMatchObject({ id: submitted.json().id, status: 'WITHDRAWN', version: 3 })
    expect(afterWithdraw.statusCode, afterWithdraw.body).toBe(200)
    expect(afterWithdraw.json()).toMatchObject({
      application: { id: submitted.json().id, status: 'WITHDRAWN', version: 3 },
    })
  })

  it('binds submission to the same deterministic current batch returned by discovery', async () => {
    const context = await seedApplicationContext()
    const corruptedSecondOpen = await prisma.recruitmentBatch.create({
      data: {
        name: 'Later force-open recruitment',
        startAt: new Date(Date.now() + 2 * 60 * 60 * 1_000),
        endAt: new Date(Date.now() + 3 * 60 * 60 * 1_000),
        lifecycleStatus: 'PUBLISHED',
        manualOverride: 'FORCE_OPEN',
        openCenters: { create: { centerId: context.centers.media.id } },
      },
    })

    const discovery = await app.inject({ method: 'GET', url: '/api/v1/recruitment/current' })
    const submitToOtherOpen = await submitApplication(
      context.memberHeaders,
      corruptedSecondOpen.id,
      applicationPayload(context.centers.media.id),
    )

    expect(discovery.json().batch.id).toBe(context.batch.publicToken)
    expect(submitToOtherOpen.statusCode).toBe(409)
    expect(submitToOtherOpen.json().code).toBe('BATCH_NOT_OPEN')
    expect(await prisma.recruitmentApplication.count()).toBe(0)
  })

  it('isolates own reads and rejects a mismatched application URL without leaking ownership', async () => {
    const context = await seedApplicationContext()
    const first = await submitApplication(
      context.memberHeaders,
      context.batch.id,
      applicationPayload(context.centers.media.id),
    )
    const second = await createLoginAccount(prisma, 'second-recruitment-applicant')
    const secondHeaders = await login(second.username)
    const secondSubmit = await submitApplication(
      secondHeaders,
      context.batch.id,
      applicationPayload(context.centers.planning.id),
    )

    const detail = await app.inject({
      method: 'GET',
      url: `/api/v1/recruitment/batches/${context.batch.id}/my-application`,
      headers: { cookie: secondHeaders.cookie },
    })
    const write = await app.inject({
      method: 'PATCH',
      url: `/api/v1/recruitment/batches/${context.batch.id}/applications/${first.json().id}`,
      headers: secondHeaders,
      payload: { expectedVersion: 1, ...applicationPayload(context.centers.planning.id) },
    })

    expect(first.statusCode).toBe(201)
    expect(secondSubmit.statusCode).toBe(201)
    expect(detail.json()).toMatchObject({ application: { id: secondSubmit.json().id } })
    expect(detail.body).not.toContain(first.json().id)
    expect(write.statusCode).toBe(403)
    expect(write.json().code).toBe('APPLICATION_OWNERSHIP_FORBIDDEN')
  })

  it('keeps snapshots immutable until a versioned edit and preserves one row through withdraw and resubmit', async () => {
    const context = await seedApplicationContext()
    const submitted = await submitApplication(
      context.memberHeaders,
      context.batch.id,
      applicationPayload(context.centers.media.id),
    )
    const original = await prisma.recruitmentApplication.findUniqueOrThrow({
      where: { id: submitted.json().id },
      include: { preferences: { orderBy: { rank: 'asc' } } },
    })
    await prisma.person.update({
      where: { id: context.member.person.id },
      data: { name: 'Changed live name', contact: 'live-contact-changed' },
    })
    await prisma.recruitmentBatch.update({
      where: { id: context.batch.id },
      data: {
        name: 'Changed live batch',
        version: { increment: 1 },
        openCenters: { create: { centerId: context.centers.closed.id } },
      },
    })
    const unchanged = await prisma.recruitmentApplication.findUniqueOrThrow({
      where: { id: submitted.json().id },
      include: { preferences: { orderBy: { rank: 'asc' } } },
    })

    expect(unchanged.applicantProfileSnapshot).toEqual(original.applicantProfileSnapshot)
    expect(unchanged.batchNameSnapshot).toBe(original.batchNameSnapshot)
    expect(unchanged.centerConfigurationSnapshot).toEqual(original.centerConfigurationSnapshot)
    expect(unchanged.preferences[0].centerSnapshot).toEqual(original.preferences[0].centerSnapshot)

    const edited = await app.inject({
      method: 'PATCH',
      url: `/api/v1/recruitment/batches/${context.batch.id}/applications/${submitted.json().id}`,
      headers: { ...context.memberHeaders, 'x-request-id': 'application-edit-request' },
      payload: {
        expectedVersion: 1,
        contact: '13900000000',
        preferences: [
          { centerId: context.centers.planning.id, rank: 1 },
          { centerId: context.centers.closed.id, rank: 2 },
        ],
        acceptsAdjustment: false,
      },
    })
    const withdrawn = await app.inject({
      method: 'POST',
      url: `/api/v1/recruitment/batches/${context.batch.id}/applications/${submitted.json().id}/withdraw`,
      headers: { ...context.memberHeaders, 'x-request-id': 'application-withdraw-request' },
      payload: { expectedVersion: 2 },
    })
    const resubmitted = await app.inject({
      method: 'PATCH',
      url: `/api/v1/recruitment/batches/${context.batch.id}/applications/${submitted.json().id}`,
      headers: { ...context.memberHeaders, 'x-request-id': 'application-resubmit-request' },
      payload: { expectedVersion: 3, ...applicationPayload(context.centers.media.id) },
    })

    expect(edited.json()).toMatchObject({ id: submitted.json().id, status: 'SUBMITTED', version: 2 })
    expect(withdrawn.json()).toMatchObject({ id: submitted.json().id, status: 'WITHDRAWN', version: 3 })
    expect(resubmitted.json()).toMatchObject({ id: submitted.json().id, status: 'SUBMITTED', version: 4 })
    expect(await prisma.recruitmentApplication.count({
      where: { batchId: context.batch.id, personId: context.member.person.id },
    })).toBe(1)
    const persisted = await prisma.recruitmentApplication.findUniqueOrThrow({ where: { id: submitted.json().id } })
    expect(persisted).toMatchObject({
      batchNameSnapshot: 'Changed live batch',
      status: 'SUBMITTED',
      version: 4,
      withdrawnAt: null,
    })
    expect(persisted.applicantProfileSnapshot).toMatchObject({
      name: 'Changed live name',
      contact: '13800000000',
    })
    expect((persisted.centerConfigurationSnapshot as unknown[])).toHaveLength(4)
    expect((await prisma.auditEvent.findMany({
      where: { targetId: submitted.json().id },
      orderBy: { createdAt: 'asc' },
      select: { action: true, actorAccountId: true, requestId: true, before: true, after: true },
    }))).toEqual([
      expect.objectContaining({ action: 'recruitment.application.submitted', actorAccountId: context.member.id }),
      expect.objectContaining({ action: 'recruitment.application.updated', requestId: 'application-edit-request' }),
      expect.objectContaining({ action: 'recruitment.application.withdrawn', requestId: 'application-withdraw-request' }),
      expect.objectContaining({ action: 'recruitment.application.submitted', requestId: 'application-resubmit-request' }),
    ])
  })

  it('rejects stale writes and all member mutations once the batch is paused', async () => {
    const context = await seedApplicationContext()
    const submitted = await submitApplication(
      context.memberHeaders,
      context.batch.id,
      applicationPayload(context.centers.media.id),
    )
    const edited = await app.inject({
      method: 'PATCH',
      url: `/api/v1/recruitment/batches/${context.batch.id}/applications/${submitted.json().id}`,
      headers: context.memberHeaders,
      payload: { expectedVersion: 1, ...applicationPayload(context.centers.planning.id) },
    })
    const stale = await app.inject({
      method: 'PATCH',
      url: `/api/v1/recruitment/batches/${context.batch.id}/applications/${submitted.json().id}`,
      headers: context.memberHeaders,
      payload: { expectedVersion: 1, ...applicationPayload(context.centers.media.id) },
    })
    await prisma.recruitmentBatch.update({
      where: { id: context.batch.id },
      data: { manualOverride: 'PAUSED', version: { increment: 1 } },
    })
    const lockedEdit = await app.inject({
      method: 'PATCH',
      url: `/api/v1/recruitment/batches/${context.batch.id}/applications/${submitted.json().id}`,
      headers: context.memberHeaders,
      payload: { expectedVersion: 2, ...applicationPayload(context.centers.media.id) },
    })
    const lockedWithdraw = await app.inject({
      method: 'POST',
      url: `/api/v1/recruitment/batches/${context.batch.id}/applications/${submitted.json().id}/withdraw`,
      headers: context.memberHeaders,
      payload: { expectedVersion: 2 },
    })
    await prisma.recruitmentBatch.update({
      where: { id: context.batch.id },
      data: { lifecycleStatus: 'CLOSED', manualOverride: 'FORCE_CLOSED', version: { increment: 1 } },
    })
    const closedEdit = await app.inject({
      method: 'PATCH',
      url: `/api/v1/recruitment/batches/${context.batch.id}/applications/${submitted.json().id}`,
      headers: context.memberHeaders,
      payload: { expectedVersion: 2, ...applicationPayload(context.centers.media.id) },
    })

    expect(edited.statusCode).toBe(200)
    expect(stale.json().code).toBe('APPLICATION_VERSION_CONFLICT')
    expect(lockedEdit.json().code).toBe('APPLICATION_LOCKED')
    expect(lockedWithdraw.json().code).toBe('APPLICATION_LOCKED')
    expect(closedEdit.json().code).toBe('APPLICATION_LOCKED')
    expect(await prisma.auditEvent.count({ where: { targetId: submitted.json().id } })).toBe(2)
  })

  it('enforces CSRF and blocks password-change-restricted sessions from application routes', async () => {
    const context = await seedApplicationContext({ mustChangePassword: true })
    const restrictedRead = await app.inject({
      method: 'GET',
      url: `/api/v1/recruitment/batches/${context.batch.id}/my-application`,
      headers: { cookie: context.memberHeaders.cookie },
    })
    const restrictedWrite = await submitApplication(
      context.memberHeaders,
      context.batch.id,
      applicationPayload(context.centers.media.id),
    )
    await prisma.account.update({ where: { id: context.member.id }, data: { mustChangePassword: false } })
    const unrestrictedHeaders = await login(context.member.username)
    const csrfRejected = await app.inject({
      method: 'POST',
      url: `/api/v1/recruitment/batches/${context.batch.id}/applications`,
      headers: { cookie: unrestrictedHeaders.cookie },
      payload: applicationPayload(context.centers.media.id),
    })

    expect(restrictedRead.json().code).toBe('PASSWORD_CHANGE_REQUIRED')
    expect(restrictedWrite.json().code).toBe('PASSWORD_CHANGE_REQUIRED')
    expect(csrfRejected.json().code).toBe('CSRF_ORIGIN_REJECTED')
    expect(await prisma.recruitmentApplication.count()).toBe(0)
  })

  it('serializes duplicate submits into one durable row and one submit audit', async () => {
    const context = await seedApplicationContext()
    const responses = await Promise.all(Array.from({ length: 5 }, (_, index) => submitApplication(
      { ...context.memberHeaders, 'x-request-id': `concurrent-application-${index}` },
      context.batch.id,
      applicationPayload(context.centers.media.id),
    )))

    expect(responses.filter((response) => response.statusCode === 201)).toHaveLength(1)
    expect(responses.filter((response) => response.statusCode === 409)).toHaveLength(4)
    expect(responses.filter((response) => response.statusCode === 409).map((response) => response.json().code))
      .toEqual(Array(4).fill('APPLICATION_ALREADY_EXISTS'))
    expect(await prisma.recruitmentApplication.count()).toBe(1)
    expect(await prisma.auditEvent.count({ where: { action: 'recruitment.application.submitted' } })).toBe(1)
  })

  it('rolls back a submission and its preferences when submit audit persistence fails', async () => {
    const context = await seedApplicationContext()
    const audit = app.get(AuditService)
    const failure = vi.spyOn(audit, 'record').mockRejectedValueOnce(new Error('injected submit audit failure'))

    try {
      const response = await submitApplication(
        context.memberHeaders,
        context.batch.id,
        applicationPayload(context.centers.media.id),
      )

      expect(response.statusCode).toBe(500)
      expect(await prisma.recruitmentApplication.count()).toBe(0)
      expect(await prisma.recruitmentApplicationPreference.count()).toBe(0)
      expect(await prisma.auditEvent.count()).toBe(0)
    } finally {
      failure.mockRestore()
    }
  })

  it('rolls back application fields, preferences and version when update audit persistence fails', async () => {
    const context = await seedApplicationContext()
    const submitted = await submitApplication(
      context.memberHeaders,
      context.batch.id,
      applicationPayload(context.centers.media.id),
    )
    const before = await prisma.recruitmentApplication.findUniqueOrThrow({
      where: { id: submitted.json().id },
      include: { preferences: { orderBy: { rank: 'asc' } } },
    })
    const audit = app.get(AuditService)
    const failure = vi.spyOn(audit, 'record').mockRejectedValueOnce(new Error('injected update audit failure'))

    try {
      const response = await app.inject({
        method: 'PATCH',
        url: `/api/v1/recruitment/batches/${context.batch.id}/applications/${submitted.json().id}`,
        headers: context.memberHeaders,
        payload: { expectedVersion: 1, ...applicationPayload(context.centers.planning.id) },
      })
      const after = await prisma.recruitmentApplication.findUniqueOrThrow({
        where: { id: submitted.json().id },
        include: { preferences: { orderBy: { rank: 'asc' } } },
      })

      expect(response.statusCode).toBe(500)
      expect(after).toEqual(before)
      expect(await prisma.auditEvent.count({ where: { targetId: submitted.json().id } })).toBe(1)
    } finally {
      failure.mockRestore()
    }
  })

  it('rolls back withdrawal status, timestamp and version when withdraw audit persistence fails', async () => {
    const context = await seedApplicationContext()
    const submitted = await submitApplication(
      context.memberHeaders,
      context.batch.id,
      applicationPayload(context.centers.media.id),
    )
    const before = await prisma.recruitmentApplication.findUniqueOrThrow({ where: { id: submitted.json().id } })
    const audit = app.get(AuditService)
    const failure = vi.spyOn(audit, 'record').mockRejectedValueOnce(new Error('injected withdraw audit failure'))

    try {
      const response = await app.inject({
        method: 'POST',
        url: `/api/v1/recruitment/batches/${context.batch.id}/applications/${submitted.json().id}/withdraw`,
        headers: context.memberHeaders,
        payload: { expectedVersion: 1 },
      })
      const after = await prisma.recruitmentApplication.findUniqueOrThrow({ where: { id: submitted.json().id } })

      expect(response.statusCode).toBe(500)
      expect(after).toEqual(before)
      expect(after).toMatchObject({ status: 'SUBMITTED', version: 1, withdrawnAt: null })
      expect(await prisma.auditEvent.count({ where: { targetId: submitted.json().id } })).toBe(1)
    } finally {
      failure.mockRestore()
    }
  })

  it('revalidates the live account inside the application transaction before writing or auditing', async () => {
    const context = await seedApplicationContext()
    const recruitment = app.get(RecruitmentService)
    await prisma.account.update({ where: { id: context.member.id }, data: { status: 'DISABLED' } })

    await expect(recruitment.submitApplication({
      id: context.member.id,
      personId: context.member.person.id,
      adminLevel: 'MEMBER',
      adminCenterId: null,
      requestId: 'stale-application-actor',
    }, context.batch.id, applicationPayload(context.centers.media.id), new Date()))
      .rejects.toMatchObject({ code: 'UNAUTHENTICATED' })
    expect(await prisma.recruitmentApplication.count()).toBe(0)
    expect(await prisma.auditEvent.count()).toBe(0)
  })

  it('revalidates a stale owner actor inside the mutation transaction before writing or auditing', async () => {
    const actors = await seedActors()
    const recruitment = app.get(RecruitmentService)
    await prisma.account.update({
      where: { id: actors.owner.id },
      data: { adminLevel: 'MEMBER', version: { increment: 1 } },
    })

    await expect(recruitment.createBatch(
      { id: actors.owner.id, requestId: 'stale-owner-batch-request' },
      batchPayload([actors.media.id], []),
    )).rejects.toMatchObject({ code: 'OWNER_PERMISSION_REQUIRED' })
    expect(await prisma.recruitmentBatch.count()).toBe(0)
    expect(await prisma.auditEvent.count()).toBe(0)
  })

  it('does not expose the archive endpoint before terminal application results exist', async () => {
    const actors = await seedActors()
    const created = await createBatch(actors.ownerHeaders, batchPayload([actors.media.id], []))

    const archive = await command(actors.ownerHeaders, created.json().id, 'archive', {
      expectedVersion: 1,
      confirmed: true,
    })

    expect(archive.statusCode).toBe(404)
  })
})

import 'reflect-metadata'
import { PrismaClient, type RecruitmentApplicationStatus } from '@prisma/client'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.factory'
import { assertOpaqueRequestId } from './helpers/request-id'
import { AuditService } from '../src/audit/audit.service'
import { authCookies, createLoginAccount, testOrigin } from './helpers/auth'
import { resetDatabase } from './helpers/database'

const testDatabaseUrl = process.env.TEST_DATABASE_URL

if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for assessment API tests')

const testDatabaseTarget = new URL(testDatabaseUrl)
const isTestDatabase = testDatabaseTarget.pathname === '/hsd_test'
  || testDatabaseTarget.searchParams.get('schema') === 'hsd_test'

if (!isTestDatabase) throw new Error('TEST_DATABASE_URL must target the hsd_test database or schema')

process.env.DATABASE_URL = testDatabaseUrl
process.env.CORS_ORIGIN = testOrigin

type LoginHeaders = {
  cookie: string
  origin: string
  'x-csrf-token': string
  'x-request-id': string
}

describe('recruitment assessment HTTP API', () => {
  const prisma = new PrismaClient()
  let app: NestFastifyApplication

  beforeAll(async () => {
    await prisma.$connect()
    app = await createApp()
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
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
      'x-request-id': `assessment-${username}`,
    }
  }

  async function createApplication(input: {
    batchId: string
    batchName: string
    personId: string
    firstCenterId: string
    laterCenterIds?: string[]
    acceptsAdjustment?: boolean
    status?: RecruitmentApplicationStatus
  }) {
    const centerIds = [input.firstCenterId, ...(input.laterCenterIds ?? [])]
    const centers = await prisma.center.findMany({ where: { id: { in: centerIds } } })
    const byId = new Map(centers.map((center) => [center.id, center]))
    const ranks = ['FIRST', 'SECOND', 'THIRD'] as const
    return prisma.recruitmentApplication.create({
      data: {
        batchId: input.batchId,
        personId: input.personId,
        contact: '13800000000',
        acceptsAdjustment: input.acceptsAdjustment ?? true,
        status: input.status ?? 'SUBMITTED',
        batchNameSnapshot: input.batchName,
        batchVersionAtSubmission: 1,
        applicantProfileSnapshot: { personId: input.personId },
        centerConfigurationSnapshot: [],
        preferences: {
          create: centerIds.map((centerId, index) => {
            const center = byId.get(centerId)
            if (!center) throw new Error(`Missing fixture center ${centerId}`)
            return {
              rank: ranks[index],
              centerId,
              centerSnapshot: { id: center.id, slug: center.slug, name: center.name },
            }
          }),
        },
      },
    })
  }

  async function seedAssessmentContext() {
    const baize = await prisma.center.create({ data: { slug: 'baize-development', name: 'Baize' } })
    const media = await prisma.center.create({ data: { slug: 'new-media', name: 'New Media' } })
    const planning = await prisma.center.create({ data: { slug: 'tuowei-planning', name: 'Planning' } })
    const talent = await prisma.center.create({ data: { slug: 'talent-development', name: 'Talent' } })
    const owner = await createLoginAccount(prisma, 'assessment-owner', { adminLevel: 'OWNER' })
    const mediaAdmin = await createLoginAccount(prisma, 'assessment-media-admin', {
      adminLevel: 'ADMIN',
      adminCenterId: media.id,
    })
    const member = await createLoginAccount(prisma, 'assessment-member')
    const mediaCandidate = await createLoginAccount(prisma, 'assessment-media-candidate')
    const planningCandidate = await createLoginAccount(prisma, 'assessment-planning-candidate')
    const batch = await prisma.recruitmentBatch.create({
      data: {
        name: 'Assessment batch',
        startAt: new Date(Date.now() - 60 * 60 * 1_000),
        endAt: new Date(Date.now() + 60 * 60 * 1_000),
        lifecycleStatus: 'PUBLISHED',
        publishedAt: new Date(),
        openCenters: { create: [baize, media, planning].map(({ id }) => ({ centerId: id })) },
      },
    })
    const mediaApplication = await createApplication({
      batchId: batch.id,
      batchName: batch.name,
      personId: mediaCandidate.person.id,
      firstCenterId: media.id,
      laterCenterIds: [baize.id, talent.id],
    })
    const planningApplication = await createApplication({
      batchId: batch.id,
      batchName: batch.name,
      personId: planningCandidate.person.id,
      firstCenterId: planning.id,
      laterCenterIds: [media.id, baize.id],
    })
    return {
      centers: { baize, media, planning, talent },
      owner,
      mediaAdmin,
      member,
      mediaCandidate,
      planningCandidate,
      batch,
      mediaApplication,
      planningApplication,
      ownerHeaders: await login(owner.username),
      mediaAdminHeaders: await login(mediaAdmin.username),
      memberHeaders: await login(member.username),
    }
  }

  it('groups candidates by first preference and restricts a center administrator to that center', async () => {
    const context = await seedAssessmentContext()

    const scoped = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments`,
      headers: { cookie: context.mediaAdminHeaders.cookie },
    })
    const owner = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments`,
      headers: { cookie: context.ownerHeaders.cookie },
    })
    const member = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments`,
      headers: { cookie: context.memberHeaders.cookie },
    })

    expect(scoped.statusCode).toBe(200)
    expect(scoped.json()).toMatchObject({ currentRound: 1, status: 'ASSESSING', version: 1 })
    expect(scoped.json().items.map(({ applicationId }: { applicationId: string }) => applicationId))
      .toEqual([context.mediaApplication.id])
    expect(scoped.json().items[0].preferences).toHaveLength(3)
    expect(owner.statusCode).toBe(200)
    expect(owner.json().items.map(({ applicationId }: { applicationId: string }) => applicationId).sort())
      .toEqual([context.mediaApplication.id, context.planningApplication.id].sort())
    expect(member.statusCode).toBe(403)
  })

  it('returns an actionable assessment batch workflow contract that distinguishes open, incomplete, and adjustment-blocked rounds', async () => {
    const context = await seedAssessmentContext()
    const detail = () => app.inject({
      method: 'GET',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments`,
      headers: { cookie: context.ownerHeaders.cookie },
    })

    const open = await detail()
    expect(open.statusCode).toBe(200)
    expect(open.json()).toMatchObject({
      batch: { id: context.batch.id, name: context.batch.name, lifecycleStatus: 'open' },
      currentRound: 1,
      status: 'ASSESSING',
      pending: 2,
      adjustmentPending: 0,
      canAdvance: false,
      advanceBlocker: { code: 'ASSESSMENT_BATCH_NOT_CLOSED', count: 0 },
      nextAction: 'CLOSE_BATCH',
    })

    const failed = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/${context.mediaApplication.id}/round-results`,
      headers: context.ownerHeaders,
      payload: { expectedVersion: 1, round: 1, outcome: 'FAILED' },
    })
    expect(failed.statusCode).toBe(201)
    await prisma.recruitmentBatch.update({
      where: { id: context.batch.id },
      data: { lifecycleStatus: 'CLOSED', manualOverride: 'FORCE_CLOSED', closedAt: new Date() },
    })

    const incomplete = await detail()
    expect(incomplete.statusCode).toBe(200)
    expect(incomplete.json()).toMatchObject({
      batch: { id: context.batch.id, name: context.batch.name, lifecycleStatus: 'closed' },
      pending: 1,
      adjustmentPending: 1,
      canAdvance: false,
      advanceBlocker: { code: 'ASSESSMENT_ROUND_INCOMPLETE', count: 1 },
      nextAction: 'RECORD_CURRENT_ROUND_RESULTS',
    })

    const passed = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/${context.planningApplication.id}/round-results`,
      headers: context.ownerHeaders,
      payload: { expectedVersion: 2, round: 1, outcome: 'PASSED' },
    })
    expect(passed.statusCode).toBe(201)

    const adjustmentBlocked = await detail()
    expect(adjustmentBlocked.statusCode).toBe(200)
    expect(adjustmentBlocked.json()).toMatchObject({
      pending: 0,
      adjustmentPending: 1,
      canAdvance: false,
      advanceBlocker: { code: 'ASSESSMENT_ADJUSTMENT_PENDING', count: 1 },
      nextAction: 'DECIDE_ADJUSTMENTS',
    })
  })

  it('returns executable lifecycle and adjustment actions without claiming an absent assessment state can advance', async () => {
    const context = await seedAssessmentContext()
    const detail = () => app.inject({
      method: 'GET',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments`,
      headers: { cookie: context.ownerHeaders.cookie },
    })

    await prisma.recruitmentBatch.update({
      where: { id: context.batch.id },
      data: { lifecycleStatus: 'DRAFT', manualOverride: 'NONE' },
    })
    expect((await detail()).json()).toMatchObject({
      batch: { lifecycleStatus: 'draft' },
      canAdvance: false,
      nextAction: 'PUBLISH_BATCH',
    })

    await prisma.recruitmentBatch.update({
      where: { id: context.batch.id },
      data: {
        lifecycleStatus: 'PUBLISHED',
        manualOverride: 'NONE',
        startAt: new Date(Date.now() + 60 * 60 * 1_000),
        endAt: new Date(Date.now() + 2 * 60 * 60 * 1_000),
      },
    })
    expect((await detail()).json()).toMatchObject({
      batch: { lifecycleStatus: 'upcoming' },
      canAdvance: false,
      nextAction: 'OPEN_BATCH',
    })

    await prisma.recruitmentBatch.update({
      where: { id: context.batch.id },
      data: { lifecycleStatus: 'ARCHIVED', manualOverride: 'NONE' },
    })
    expect((await detail()).json()).toMatchObject({
      batch: { lifecycleStatus: 'archived' },
      canAdvance: false,
      nextAction: 'NONE',
    })

    await prisma.recruitmentApplicationPreference.deleteMany({ where: { application: { batchId: context.batch.id } } })
    await prisma.recruitmentApplication.deleteMany({ where: { batchId: context.batch.id } })
    await prisma.recruitmentAssessmentBatch.deleteMany({ where: { batchId: context.batch.id } })
    expect(await prisma.recruitmentAssessmentBatch.findUnique({ where: { batchId: context.batch.id } })).toBeNull()
    await prisma.recruitmentBatch.update({
      where: { id: context.batch.id },
      data: { lifecycleStatus: 'CLOSED', manualOverride: 'FORCE_CLOSED', closedAt: new Date() },
    })
    expect((await detail()).json()).toMatchObject({
      batch: { lifecycleStatus: 'closed' },
      pending: 0,
      canAdvance: false,
      advanceBlocker: { code: 'ASSESSMENT_ROUND_INCOMPLETE', count: 0 },
      nextAction: 'RECORD_CURRENT_ROUND_RESULTS',
    })

    await prisma.recruitmentBatch.update({
      where: { id: context.batch.id },
      data: {
        lifecycleStatus: 'PUBLISHED',
        manualOverride: 'NONE',
        startAt: new Date(Date.now() - 60 * 60 * 1_000),
        endAt: new Date(Date.now() + 60 * 60 * 1_000),
      },
    })
    const adjustmentMediaApplication = await createApplication({
      batchId: context.batch.id,
      batchName: context.batch.name,
      personId: context.mediaCandidate.person.id,
      firstCenterId: context.centers.media.id,
      laterCenterIds: [context.centers.baize.id, context.centers.talent.id],
    })
    const adjustmentPlanningApplication = await createApplication({
      batchId: context.batch.id,
      batchName: context.batch.name,
      personId: context.planningCandidate.person.id,
      firstCenterId: context.centers.planning.id,
      laterCenterIds: [context.centers.media.id, context.centers.baize.id],
    })
    const adjustmentDetail = () => app.inject({
      method: 'GET',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments`,
      headers: { cookie: context.ownerHeaders.cookie },
    })
    expect((await app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/${adjustmentMediaApplication.id}/round-results`,
      headers: context.ownerHeaders,
      payload: { expectedVersion: 1, round: 1, outcome: 'FAILED' },
    })).statusCode).toBe(201)
    expect((await app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/${adjustmentPlanningApplication.id}/round-results`,
      headers: context.ownerHeaders,
      payload: { expectedVersion: 2, round: 1, outcome: 'PASSED' },
    })).statusCode).toBe(201)
    await prisma.recruitmentBatch.update({
      where: { id: context.batch.id },
      data: { lifecycleStatus: 'CLOSED', manualOverride: 'FORCE_CLOSED', closedAt: new Date() },
    })
    expect((await adjustmentDetail()).json()).toMatchObject({
      adjustmentPending: 1,
      canAdvance: false,
      advanceBlocker: { code: 'ASSESSMENT_ADJUSTMENT_PENDING', count: 1 },
      nextAction: 'DECIDE_ADJUSTMENTS',
    })

    expect((await app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/${adjustmentMediaApplication.id}/adjustment-proposals`,
      headers: context.ownerHeaders,
      payload: { expectedVersion: 3, targetCenterId: context.centers.talent.id },
    })).statusCode).toBe(201)
    expect((await adjustmentDetail()).json()).toMatchObject({
      adjustmentPending: 1,
      canAdvance: false,
      advanceBlocker: { code: 'ASSESSMENT_ADJUSTMENT_PENDING', count: 1 },
      nextAction: 'DECIDE_ADJUSTMENTS',
    })
  })

  it('lists every active non-Baize adjustment target from the authoritative catalog', async () => {
    const context = await seedAssessmentContext()
    const unselected = await prisma.center.create({
      data: { slug: 'innovation-lab', name: 'Innovation Lab' },
    })
    const inactive = await prisma.center.create({
      data: { slug: 'inactive-adjustment', name: 'Inactive Adjustment', active: false },
    })

    const scoped = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/adjustment-targets`,
      headers: { cookie: context.mediaAdminHeaders.cookie },
    })
    const owner = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/adjustment-targets`,
      headers: { cookie: context.ownerHeaders.cookie },
    })
    const member = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/adjustment-targets`,
      headers: { cookie: context.memberHeaders.cookie },
    })

    const expected = [context.centers.media, context.centers.planning, context.centers.talent, unselected]
      .map(({ id, slug, name }) => ({ id, slug, name }))
      .sort((left, right) => left.slug.localeCompare(right.slug))
    expect(scoped.statusCode).toBe(200)
    expect(scoped.json()).toEqual({ items: expected })
    expect(owner.statusCode).toBe(200)
    expect(owner.json()).toEqual({ items: expected })
    expect(member.statusCode).toBe(403)
    expect(scoped.body).not.toContain(context.mediaCandidate.person.studentId)
    expect(scoped.body).not.toContain(inactive.id)
    expect(scoped.body).not.toContain(context.centers.baize.id)
  })

  it('appends one immutable round result with optimistic versioning and an audit record', async () => {
    const context = await seedAssessmentContext()

    const recorded = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/${context.mediaApplication.id}/round-results`,
      headers: context.mediaAdminHeaders,
      payload: {
        expectedVersion: 1,
        round: 1,
        outcome: 'PASSED',
        internalNote: 'private panel note',
      },
    })
    const overwrite = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/${context.mediaApplication.id}/round-results`,
      headers: context.mediaAdminHeaders,
      payload: {
        expectedVersion: 2,
        round: 1,
        outcome: 'FAILED',
        internalNote: 'replace the original',
      },
    })

    expect(recorded.statusCode).toBe(201)
    expect(recorded.json()).toMatchObject({
      version: 2,
      result: { round: 1, outcome: 'PASSED', internalNote: 'private panel note' },
    })
    expect(overwrite.statusCode).toBe(409)
    expect(overwrite.json().code).toBe('ROUND_RESULT_ALREADY_RECORDED')
    expect(await prisma.recruitmentRoundResult.findMany({
      where: { applicationId: context.mediaApplication.id },
      select: { round: true, outcome: true, internalNote: true },
    })).toEqual([{ round: 1, outcome: 'PASSED', internalNote: 'private panel note' }])
    expect(await prisma.auditEvent.findMany({
      where: { action: 'recruitment.assessment.round-recorded' },
      select: { actorAccountId: true, requestId: true, targetId: true },
    })).toEqual([{
      actorAccountId: context.mediaAdmin.id,
      requestId: assertOpaqueRequestId(recorded),
      targetId: context.mediaApplication.id,
    }])
  })

  it('advances only a closed batch and requires three rounds only for a first-choice Baize candidate', async () => {
    const context = await seedAssessmentContext()
    const baizeCandidate = await createLoginAccount(prisma, 'assessment-baize-candidate')
    const baizeApplication = await createApplication({
      batchId: context.batch.id,
      batchName: context.batch.name,
      personId: baizeCandidate.person.id,
      firstCenterId: context.centers.baize.id,
      laterCenterIds: [context.centers.media.id, context.centers.planning.id],
    })
    const record = (applicationId: string, expectedVersion: number, round: number) => app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/${applicationId}/round-results`,
      headers: context.ownerHeaders,
      payload: { expectedVersion, round, outcome: 'PASSED' },
    })
    const advance = (expectedVersion: number) => app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/advance`,
      headers: context.ownerHeaders,
      payload: { expectedVersion, confirmed: true },
    })

    expect((await record(context.mediaApplication.id, 1, 1)).statusCode).toBe(201)
    expect((await record(context.planningApplication.id, 2, 1)).statusCode).toBe(201)
    expect((await record(baizeApplication.id, 3, 1)).statusCode).toBe(201)

    const whileOpen = await advance(4)
    expect(whileOpen.statusCode).toBe(409)
    expect(whileOpen.json().code).toBe('ASSESSMENT_BATCH_NOT_CLOSED')

    await prisma.recruitmentBatch.update({
      where: { id: context.batch.id },
      data: { lifecycleStatus: 'CLOSED', manualOverride: 'FORCE_CLOSED', closedAt: new Date() },
    })
    const roundTwo = await advance(4)
    expect(roundTwo.json()).toMatchObject({ currentRound: 2, status: 'ASSESSING', version: 5 })
    expect((await record(baizeApplication.id, 5, 2)).statusCode).toBe(201)
    const roundThree = await advance(6)
    expect(roundThree.json()).toMatchObject({ currentRound: 3, status: 'ASSESSING', version: 7 })
    expect((await record(baizeApplication.id, 7, 3)).statusCode).toBe(201)
    const ready = await advance(8)
    expect(ready.json()).toMatchObject({ currentRound: 3, status: 'READY_TO_PUBLISH', version: 9 })

    expect(await prisma.recruitmentRoundResult.findMany({
      where: { applicationId: context.mediaApplication.id },
      select: { round: true },
    })).toEqual([{ round: 1 }])
    expect(await prisma.auditEvent.count({ where: { action: 'recruitment.assessment.round-advanced' } })).toBe(3)
  })

  it('accepts one center-scoped adjustment proposal to an unlisted non-Baize center', async () => {
    const context = await seedAssessmentContext()
    const failed = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/${context.mediaApplication.id}/round-results`,
      headers: context.mediaAdminHeaders,
      payload: { expectedVersion: 1, round: 1, outcome: 'FAILED' },
    })
    expect(failed.statusCode).toBe(201)

    const baize = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/${context.mediaApplication.id}/adjustment-proposals`,
      headers: context.mediaAdminHeaders,
      payload: { expectedVersion: 2, targetCenterId: context.centers.baize.id },
    })
    const unlisted = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/${context.mediaApplication.id}/adjustment-proposals`,
      headers: context.mediaAdminHeaders,
      payload: { expectedVersion: 2, targetCenterId: context.centers.talent.id },
    })
    const replacement = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/${context.mediaApplication.id}/adjustment-proposals`,
      headers: context.mediaAdminHeaders,
      payload: { expectedVersion: 3, targetCenterId: context.centers.planning.id },
    })

    expect(baize.statusCode).toBe(422)
    expect(baize.json().code).toBe('ADJUSTMENT_TARGET_FORBIDDEN')
    expect(unlisted.statusCode).toBe(201)
    expect(unlisted.json()).toMatchObject({
      version: 3,
      proposal: { targetCenter: { id: context.centers.talent.id } },
    })
    expect(replacement.statusCode).toBe(409)
    expect(replacement.json().code).toBe('ADJUSTMENT_PROPOSAL_ALREADY_EXISTS')
    expect(await prisma.recruitmentAdjustmentProposal.findMany({
      select: { applicationId: true, targetCenterId: true, suggestedByAccountId: true },
    })).toEqual([{
      applicationId: context.mediaApplication.id,
      targetCenterId: context.centers.talent.id,
      suggestedByAccountId: context.mediaAdmin.id,
    }])
  })

  it('rejects an inactive center as an adjustment proposal target without consuming assessment state', async () => {
    const context = await seedAssessmentContext()
    const inactive = await prisma.center.create({
      data: { slug: 'inactive-proposal-target', name: 'Inactive Proposal Target', active: false },
    })
    expect((await app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/${context.mediaApplication.id}/round-results`,
      headers: context.mediaAdminHeaders,
      payload: { expectedVersion: 1, round: 1, outcome: 'FAILED' },
    })).statusCode).toBe(201)

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/${context.mediaApplication.id}/adjustment-proposals`,
      headers: context.mediaAdminHeaders,
      payload: { expectedVersion: 2, targetCenterId: inactive.id },
    })

    expect(response.statusCode).toBe(422)
    expect(response.json().code).toBe('CENTER_INACTIVE')
    expect(await prisma.recruitmentAdjustmentProposal.count()).toBe(0)
    expect(await prisma.recruitmentAssessmentBatch.findUniqueOrThrow({
      where: { batchId: context.batch.id },
      select: { version: true },
    })).toEqual({ version: 2 })
  })

  it('lets only the owner admit to another non-Baize target or eliminate without another interview', async () => {
    const context = await seedAssessmentContext()
    const secondCandidate = await createLoginAccount(prisma, 'assessment-second-adjustment-candidate')
    const secondApplication = await createApplication({
      batchId: context.batch.id,
      batchName: context.batch.name,
      personId: secondCandidate.person.id,
      firstCenterId: context.centers.media.id,
      acceptsAdjustment: true,
    })
    const mutate = (path: string, headers: LoginHeaders, payload: Record<string, unknown>) => app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/${path}`,
      headers,
      payload,
    })

    expect((await mutate(`${context.mediaApplication.id}/round-results`, context.ownerHeaders, {
      expectedVersion: 1,
      round: 1,
      outcome: 'FAILED',
    })).statusCode).toBe(201)
    expect((await mutate(`${secondApplication.id}/round-results`, context.ownerHeaders, {
      expectedVersion: 2,
      round: 1,
      outcome: 'FAILED',
    })).statusCode).toBe(201)
    expect((await mutate(`${context.mediaApplication.id}/adjustment-proposals`, context.mediaAdminHeaders, {
      expectedVersion: 3,
      targetCenterId: context.centers.talent.id,
    })).statusCode).toBe(201)
    expect((await mutate(`${secondApplication.id}/adjustment-proposals`, context.mediaAdminHeaders, {
      expectedVersion: 4,
      targetCenterId: context.centers.planning.id,
    })).statusCode).toBe(201)

    const deniedAdmin = await mutate(`${context.mediaApplication.id}/adjustment-decisions`, context.mediaAdminHeaders, {
      expectedVersion: 5,
      decision: 'ADMITTED',
      targetCenterId: context.centers.planning.id,
    })
    const forbiddenBaize = await mutate(`${context.mediaApplication.id}/adjustment-decisions`, context.ownerHeaders, {
      expectedVersion: 5,
      decision: 'ADMITTED',
      targetCenterId: context.centers.baize.id,
    })
    const admittedElsewhere = await mutate(
      `${context.mediaApplication.id}/adjustment-decisions`,
      context.ownerHeaders,
      { expectedVersion: 5, decision: 'ADMITTED', targetCenterId: context.centers.planning.id },
    )
    const eliminated = await mutate(`${secondApplication.id}/adjustment-decisions`, context.ownerHeaders, {
      expectedVersion: 6,
      decision: 'NOT_ADMITTED',
    })

    expect(deniedAdmin.statusCode).toBe(403)
    expect(deniedAdmin.json().code).toBe('OWNER_PERMISSION_REQUIRED')
    expect(forbiddenBaize.statusCode).toBe(422)
    expect(forbiddenBaize.json().code).toBe('ADJUSTMENT_TARGET_FORBIDDEN')
    expect(admittedElsewhere.json()).toMatchObject({
      version: 6,
      decision: { decision: 'ADMITTED', targetCenter: { id: context.centers.planning.id } },
    })
    expect(eliminated.json()).toMatchObject({
      version: 7,
      decision: { decision: 'NOT_ADMITTED', targetCenter: null },
    })
    expect(await prisma.recruitmentRoundResult.count()).toBe(2)
    expect(await prisma.recruitmentAdjustmentDecision.findMany({
      orderBy: { createdAt: 'asc' },
      select: { applicationId: true, decision: true, targetCenterId: true },
    })).toEqual([
      {
        applicationId: context.mediaApplication.id,
        decision: 'ADMITTED',
        targetCenterId: context.centers.planning.id,
      },
      { applicationId: secondApplication.id, decision: 'NOT_ADMITTED', targetCenterId: null },
    ])
  })

  it('allows the owner to record a direct final adjustment decision without a proposal', async () => {
    const context = await seedAssessmentContext()

    const failed = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/${context.mediaApplication.id}/round-results`,
      headers: context.ownerHeaders,
      payload: { expectedVersion: 1, round: 1, outcome: 'FAILED' },
    })
    expect(failed.statusCode).toBe(201)

    await prisma.recruitmentBatch.update({
      where: { id: context.batch.id },
      data: { lifecycleStatus: 'CLOSED', manualOverride: 'FORCE_CLOSED', closedAt: new Date() },
    })

    const decision = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/${context.mediaApplication.id}/adjustment-decisions`,
      headers: context.ownerHeaders,
      payload: {
        expectedVersion: 2,
        decision: 'ADMITTED',
        targetCenterId: context.centers.talent.id,
      },
    })

    expect(decision.statusCode).toBe(201)
    expect(decision.json()).toMatchObject({
      version: 3,
      decision: {
        decision: 'ADMITTED',
        targetCenter: { id: context.centers.talent.id },
      },
    })
    expect(await prisma.recruitmentAdjustmentProposal.count()).toBe(0)
  })

  it('allows the owner to record a direct non-admission decision without a proposal', async () => {
    const context = await seedAssessmentContext()

    const failed = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/${context.mediaApplication.id}/round-results`,
      headers: context.ownerHeaders,
      payload: { expectedVersion: 1, round: 1, outcome: 'FAILED' },
    })
    expect(failed.statusCode).toBe(201)

    await prisma.recruitmentBatch.update({
      where: { id: context.batch.id },
      data: { lifecycleStatus: 'CLOSED', manualOverride: 'FORCE_CLOSED', closedAt: new Date() },
    })

    const decision = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/${context.mediaApplication.id}/adjustment-decisions`,
      headers: context.ownerHeaders,
      payload: {
        expectedVersion: 2,
        decision: 'NOT_ADMITTED',
        targetCenterId: null,
      },
    })

    expect(decision.statusCode).toBe(201)
    expect(decision.json()).toMatchObject({
      version: 3,
      decision: {
        decision: 'NOT_ADMITTED',
        targetCenter: null,
      },
    })
    expect(await prisma.recruitmentAdjustmentProposal.count()).toBe(0)
  })

  it('rejects an inactive center as an owner adjustment decision target after a valid proposal', async () => {
    const context = await seedAssessmentContext()
    const inactive = await prisma.center.create({
      data: { slug: 'inactive-decision-target', name: 'Inactive Decision Target', active: false },
    })
    const recordFailed = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/${context.mediaApplication.id}/round-results`,
      headers: context.mediaAdminHeaders,
      payload: { expectedVersion: 1, round: 1, outcome: 'FAILED' },
    })
    const validProposal = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/${context.mediaApplication.id}/adjustment-proposals`,
      headers: context.mediaAdminHeaders,
      payload: { expectedVersion: 2, targetCenterId: context.centers.talent.id },
    })
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/${context.mediaApplication.id}/adjustment-decisions`,
      headers: context.ownerHeaders,
      payload: { expectedVersion: 3, decision: 'ADMITTED', targetCenterId: inactive.id },
    })

    expect(recordFailed.statusCode).toBe(201)
    expect(validProposal.statusCode).toBe(201)
    expect(response.statusCode).toBe(422)
    expect(response.json().code).toBe('CENTER_INACTIVE')
    expect(await prisma.recruitmentAdjustmentDecision.count()).toBe(0)
    expect(await prisma.recruitmentAssessmentBatch.findUniqueOrThrow({
      where: { batchId: context.batch.id },
      select: { version: true },
    })).toEqual({ version: 3 })
  })

  it('publishes closed results atomically and exposes only each candidate own safe projection', async () => {
    const context = await seedAssessmentContext()
    const rejectedCandidate = await createLoginAccount(prisma, 'assessment-rejected-candidate')
    const rejectedApplication = await createApplication({
      batchId: context.batch.id,
      batchName: context.batch.name,
      personId: rejectedCandidate.person.id,
      firstCenterId: context.centers.media.id,
      acceptsAdjustment: false,
    })
    const mutate = (path: string, payload: Record<string, unknown>) => app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/${path}`,
      headers: context.ownerHeaders,
      payload,
    })
    expect((await mutate(`${context.mediaApplication.id}/round-results`, {
      expectedVersion: 1,
      round: 1,
      outcome: 'PASSED',
      internalNote: 'never expose this panel note',
    })).statusCode).toBe(201)
    expect((await mutate(`${context.planningApplication.id}/round-results`, {
      expectedVersion: 2,
      round: 1,
      outcome: 'FAILED',
    })).statusCode).toBe(201)
    expect((await mutate(`${rejectedApplication.id}/round-results`, {
      expectedVersion: 3,
      round: 1,
      outcome: 'FAILED',
    })).statusCode).toBe(201)
    expect((await mutate(`${context.planningApplication.id}/adjustment-proposals`, {
      expectedVersion: 4,
      targetCenterId: context.centers.talent.id,
    })).statusCode).toBe(201)
    expect((await mutate(`${context.planningApplication.id}/adjustment-decisions`, {
      expectedVersion: 5,
      decision: 'ADMITTED',
      targetCenterId: context.centers.media.id,
    })).statusCode).toBe(201)
    await prisma.recruitmentBatch.update({
      where: { id: context.batch.id },
      data: { lifecycleStatus: 'CLOSED', manualOverride: 'FORCE_CLOSED', closedAt: new Date() },
    })
    expect((await app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/advance`,
      headers: context.ownerHeaders,
      payload: { expectedVersion: 6, confirmed: true },
    })).json()).toMatchObject({ status: 'READY_TO_PUBLISH', version: 7 })

    await prisma.recruitmentBatch.update({
      where: { id: context.batch.id },
      data: { lifecycleStatus: 'PUBLISHED', manualOverride: 'FORCE_OPEN', closedAt: null },
    })
    const whileOpen = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/publish`,
      headers: context.ownerHeaders,
      payload: { expectedVersion: 7, confirmed: true },
    })
    expect(whileOpen.statusCode).toBe(409)
    expect(whileOpen.json().code).toBe('ASSESSMENT_BATCH_NOT_CLOSED')
    await prisma.recruitmentBatch.update({
      where: { id: context.batch.id },
      data: { lifecycleStatus: 'CLOSED', manualOverride: 'FORCE_CLOSED', closedAt: new Date() },
    })

    const published = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/publish`,
      headers: context.ownerHeaders,
      payload: { expectedVersion: 7, confirmed: true },
    })
    expect(published.statusCode).toBe(201)
    expect(published.json()).toMatchObject({
      status: 'PUBLISHED',
      version: 8,
      summary: { admitted: 2, notAdmitted: 1, total: 3 },
    })

    const directPerson = await prisma.person.findUniqueOrThrow({ where: { id: context.mediaCandidate.person.id } })
    const adjustedPerson = await prisma.person.findUniqueOrThrow({ where: { id: context.planningCandidate.person.id } })
    const rejectedPerson = await prisma.person.findUniqueOrThrow({ where: { id: rejectedCandidate.person.id } })
    expect([directPerson.status, adjustedPerson.status, rejectedPerson.status])
      .toEqual(['FORMAL_MEMBER', 'FORMAL_MEMBER', 'NOT_ADMITTED'])
    expect(await prisma.centerMembership.findMany({
      orderBy: { personId: 'asc' },
      select: { personId: true, centerId: true, source: true },
    })).toEqual([
      { personId: context.mediaCandidate.person.id, centerId: context.centers.media.id, source: 'RECRUITMENT' },
      { personId: context.planningCandidate.person.id, centerId: context.centers.media.id, source: 'ADJUSTMENT' },
    ].sort((left, right) => left.personId.localeCompare(right.personId)))
    expect(await prisma.recruitmentFinalResult.count()).toBe(3)
    expect(await prisma.auditEvent.count({ where: { action: 'recruitment.assessment.results-published' } })).toBe(1)
    expect([directPerson.publicProfileEnabled, adjustedPerson.publicProfileEnabled])
      .toEqual([false, false])
    const publishedPersonIds = [
      context.mediaCandidate.person.id,
      context.planningCandidate.person.id,
    ].sort()
    expect(await prisma.$queryRaw<Array<{
      personId: string
      membershipId: string
      recruitmentFinalResultId: string
    }>>`
      SELECT
        person_id AS "personId",
        membership_id AS "membershipId",
        recruitment_final_result_id AS "recruitmentFinalResultId"
      FROM public_member_projections
      ORDER BY person_id ASC
    `).toEqual(publishedPersonIds.map((personId) => expect.objectContaining({ personId })))

    const directHeaders = await login(context.mediaCandidate.username)
    const rejectedHeaders = await login(rejectedCandidate.username)
    const unrelatedHeaders = await login(context.member.username)
    const directResult = await app.inject({
      method: 'GET',
      url: '/api/v1/recruitment/results/me',
      headers: { cookie: directHeaders.cookie },
    })
    const rejectedResult = await app.inject({
      method: 'GET',
      url: '/api/v1/recruitment/results/me',
      headers: { cookie: rejectedHeaders.cookie },
    })
    const unrelatedResult = await app.inject({
      method: 'GET',
      url: '/api/v1/recruitment/results/me',
      headers: { cookie: unrelatedHeaders.cookie },
    })
    expect(directResult.json()).toMatchObject({
      items: [{ decision: 'ADMITTED', finalCenter: { id: context.centers.media.id } }],
    })
    expect(rejectedResult.json()).toMatchObject({ items: [{ decision: 'NOT_ADMITTED', finalCenter: null }] })
    expect(unrelatedResult.json()).toEqual({ items: [] })
    expect(directResult.body).not.toContain('internalNote')
    expect(directResult.body).not.toContain('never expose this panel note')
    expect(directResult.body).not.toContain(context.planningApplication.id)

    const beforeConsent = await app.inject({ method: 'GET', url: '/api/v1/public/members' })
    expect(beforeConsent.body).not.toContain(context.mediaCandidate.person.id)
    expect(beforeConsent.body).not.toContain(context.planningCandidate.person.id)
    expect(beforeConsent.body).not.toContain(rejectedCandidate.person.id)
    const directConsent = await app.inject({
      method: 'PATCH',
      url: '/api/v1/members/me',
      headers: directHeaders,
      payload: { expectedVersion: 2, publicProfileEnabled: true },
    })
    const adjustedHeaders = await login(context.planningCandidate.username)
    const adjustedConsent = await app.inject({
      method: 'PATCH',
      url: '/api/v1/members/me',
      headers: adjustedHeaders,
      payload: { expectedVersion: 2, publicProfileEnabled: true },
    })
    const publicMembers = await app.inject({ method: 'GET', url: '/api/v1/public/members' })
    expect(directConsent.statusCode).toBe(200)
    expect(adjustedConsent.statusCode).toBe(200)
    expect(publicMembers.json().items).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: context.mediaCandidate.person.name, publicId: expect.any(String) }),
      expect.objectContaining({ name: context.planningCandidate.person.name, publicId: expect.any(String) }),
    ]))
    expect(publicMembers.body).not.toContain(context.mediaCandidate.person.id)
    expect(publicMembers.body).not.toContain(context.planningCandidate.person.id)
    expect(publicMembers.body).not.toContain(rejectedCandidate.person.id)
    expect(await prisma.account.count({ where: { id: rejectedCandidate.id, status: 'ENABLED' } })).toBe(1)
    expect(await prisma.centerMembership.count({ where: { personId: rejectedCandidate.person.id } })).toBe(0)
  })

  it('allows result entry while paused and closed', async () => {
    const context = await seedAssessmentContext()
    await prisma.recruitmentBatch.update({
      where: { id: context.batch.id },
      data: { manualOverride: 'PAUSED' },
    })
    const paused = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/${context.mediaApplication.id}/round-results`,
      headers: context.mediaAdminHeaders,
      payload: { expectedVersion: 1, round: 1, outcome: 'PASSED' },
    })
    await prisma.recruitmentBatch.update({
      where: { id: context.batch.id },
      data: { lifecycleStatus: 'CLOSED', manualOverride: 'FORCE_CLOSED', closedAt: new Date() },
    })
    const closed = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/${context.planningApplication.id}/round-results`,
      headers: context.ownerHeaders,
      payload: { expectedVersion: 2, round: 1, outcome: 'PASSED' },
    })

    expect(paused.statusCode).toBe(201)
    expect(closed.statusCode).toBe(201)
    expect(await prisma.recruitmentRoundResult.count()).toBe(2)
  })

  it('rolls back final results and all identity projections when publication audit persistence fails', async () => {
    const context = await seedAssessmentContext()
    const record = (applicationId: string, expectedVersion: number) => app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/${applicationId}/round-results`,
      headers: context.ownerHeaders,
      payload: { expectedVersion, round: 1, outcome: 'PASSED' },
    })
    expect((await record(context.mediaApplication.id, 1)).statusCode).toBe(201)
    expect((await record(context.planningApplication.id, 2)).statusCode).toBe(201)
    await prisma.recruitmentBatch.update({
      where: { id: context.batch.id },
      data: { lifecycleStatus: 'CLOSED', manualOverride: 'FORCE_CLOSED', closedAt: new Date() },
    })
    expect((await app.inject({
      method: 'POST',
      url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/advance`,
      headers: context.ownerHeaders,
      payload: { expectedVersion: 3, confirmed: true },
    })).statusCode).toBe(201)
    const auditFailure = vi.spyOn(app.get(AuditService), 'record')
      .mockRejectedValueOnce(new Error('injected publication audit failure'))

    try {
      const response = await app.inject({
        method: 'POST',
        url: `/api/v1/admin/recruitment/batches/${context.batch.id}/assessments/publish`,
        headers: context.ownerHeaders,
        payload: { expectedVersion: 4, confirmed: true },
      })

      expect(response.statusCode).toBe(500)
      expect(await prisma.recruitmentFinalResult.count()).toBe(0)
      expect(await prisma.centerMembership.count()).toBe(0)
      expect(await prisma.$queryRaw<Array<{ count: bigint }>>`
        SELECT COUNT(*)::bigint AS count FROM public_member_projections
      `).toEqual([{ count: 0n }])
      expect(await prisma.person.count({
        where: {
          id: { in: [context.mediaCandidate.person.id, context.planningCandidate.person.id] },
          status: 'PREPARATORY',
        },
      })).toBe(2)
      expect(await prisma.recruitmentApplication.count({
        where: { batchId: context.batch.id, status: 'PROCESSING' },
      })).toBe(2)
      expect(await prisma.recruitmentAssessmentBatch.findUniqueOrThrow({
        where: { batchId: context.batch.id },
        select: { status: true, version: true, publishedAt: true },
      })).toEqual({ status: 'READY_TO_PUBLISH', version: 4, publishedAt: null })
    } finally {
      auditFailure.mockRestore()
    }
  })
})

import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { AuditService } from '../audit/audit.service'
import { DomainError } from '../common/errors/domain-error'
import { PrismaService } from '../prisma/prisma.service'
import { OutboxService } from '../outbox/outbox.service'
import { CreateRecruitmentBatchDto } from './dto/create-recruitment-batch.dto'
import { ListRecruitmentApplicationsDto } from './dto/list-recruitment-applications.dto'
import { ListRecruitmentLifecycleEventsDto } from './dto/list-recruitment-lifecycle-events.dto'
import { RecruitmentBatchCommandDto } from './dto/recruitment-batch-command.dto'
import { UpdateRecruitmentBatchDto } from './dto/update-recruitment-batch.dto'
import { SubmitApplicationDto } from './dto/submit-application.dto'
import { UpdateApplicationDto } from './dto/update-application.dto'
import { WithdrawApplicationDto } from './dto/withdraw-application.dto'
import { ChangeInterviewSlotDto, ReconcileInterviewSlotsDto } from './dto/interview-slot.dto'
import { ListMyApplicationsDto } from './dto/list-my-applications.dto'
import {
  assertBaizeDirectionRequirement,
  assertDistinctCenterIds,
  assertLifecycleTransition,
  assertOrderedPreferenceRanks,
  getEffectiveRecruitmentBatchStatus,
  type BatchLifecycleCommand,
  type BatchStatusInput,
} from './recruitment-status'
import {
  assertCapacityChangeAllowed,
  assertInterviewSlotInput,
  assertNormalInterviewSelectionChangeAllowed,
  assertPublishInterviewSlotsReady,
  hasDisruptiveInterviewSlotChange,
  isInterviewSlotSelectable,
} from './interview-slot-rules'

interface OwnerActor {
  id: string
  requestId: string
}

export interface RecruitmentActor {
  id: string
  personId: string
  adminLevel: string
  adminCenterId: string | null
  requestId: string
}

interface BatchListInput {
  page: number
  pageSize: number
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

const batchInclude = {
  openCenters: {
    include: { center: true },
    orderBy: { center: { name: 'asc' as const } },
  },
  responsibleAccounts: {
    include: {
      account: {
        select: {
          id: true,
          username: true,
          status: true,
          adminLevel: true,
          person: { select: { id: true, name: true } },
        },
      },
    },
    orderBy: { account: { username: 'asc' as const } },
  },
  interviewSlots: {
    include: { selections: { where: { status: 'CONFIRMED' as const }, select: { applicationId: true } } },
    orderBy: { startAt: 'asc' as const },
  },
} satisfies Prisma.RecruitmentBatchInclude

const applicationBatchInclude = {
  openCenters: {
    include: { center: true },
    orderBy: { center: { name: 'asc' as const } },
  },
  interviewSlots: {
    include: { selections: { where: { status: 'CONFIRMED' as const }, select: { applicationId: true } } },
    orderBy: { startAt: 'asc' as const },
  },
} satisfies Prisma.RecruitmentBatchInclude

const applicationInclude = {
  batch: true,
  interviewSelection: { include: { slot: true } },
  preferences: {
    include: { center: true },
    orderBy: { rank: 'asc' as const },
  },
} satisfies Prisma.RecruitmentApplicationInclude

// Historical FIRST-choice administration may read the original grade only.
// Keep later assessment notes out of this query and out of member application paths.
const adminApplicationInclude = {
  ...applicationInclude,
  roundResults: { where: { round: 1 }, select: { round: true, outcome: true, internalNote: true, createdAt: true } },
} satisfies Prisma.RecruitmentApplicationInclude

type BatchAggregate = Prisma.RecruitmentBatchGetPayload<{ include: typeof batchInclude }>
type ApplicationBatchAggregate = Prisma.RecruitmentBatchGetPayload<{ include: typeof applicationBatchInclude }>
type ApplicationAggregate = Prisma.RecruitmentApplicationGetPayload<{ include: typeof applicationInclude }>
type AdminApplicationAggregate = Prisma.RecruitmentApplicationGetPayload<{ include: typeof adminApplicationInclude }>
type BatchWriter = PrismaService | Prisma.TransactionClient

const preferenceRanks = ['FIRST', 'SECOND', 'THIRD'] as const
const rankNumbers = { FIRST: 1, SECOND: 2, THIRD: 3 } as const

const commandAction: Record<BatchLifecycleCommand, string> = {
  publish: 'recruitment.batch.published',
  'open-now': 'recruitment.batch.opened',
  pause: 'recruitment.batch.paused',
  resume: 'recruitment.batch.resumed',
  close: 'recruitment.batch.closed',
  reopen: 'recruitment.batch.reopened',
  archive: 'recruitment.batch.archived',
}

@Injectable()
export class RecruitmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  async getCurrentOpenBatch(now = new Date()) {
    const candidates = await this.prisma.recruitmentBatch.findMany({
      where: {
        lifecycleStatus: 'PUBLISHED',
        manualOverride: { in: ['NONE', 'FORCE_OPEN'] },
        endAt: { gt: now },
      },
      include: applicationBatchInclude,
      orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
    })
    const batch = candidates.find(
      (candidate) => getEffectiveRecruitmentBatchStatus(candidate, now).status === 'open',
    )
    return { batch: batch ? this.toPublicBatch(batch, now) : null }
  }

  async getUpcomingBatch(now = new Date()) {
    const batch = await this.prisma.recruitmentBatch.findFirst({
      where: {
        lifecycleStatus: 'PUBLISHED',
        manualOverride: 'NONE',
        startAt: { gt: now },
        endAt: { gt: now },
      },
      include: applicationBatchInclude,
      orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
    })
    return { batch: batch ? this.toPublicBatch(batch, now) : null }
  }

  async getMyApplication(actor: RecruitmentActor, batchId: string, now = new Date()) {
    await this.assertReadableApplicant(actor)
    const batch = await this.findApplicationBatch(this.prisma, batchId)
    const internalBatchId = batch.id
    const application = await this.prisma.recruitmentApplication.findUnique({
      where: { batchId_personId: { batchId: internalBatchId, personId: actor.personId } },
      include: applicationInclude,
    })
    return { application: application ? this.toMyApplication(application, now) : null }
  }

  async listMyApplications(actor: RecruitmentActor, input: ListMyApplicationsDto, now = new Date()) {
    await this.assertReadableApplicant(actor)
    const where = { personId: actor.personId }
    const [total, applications] = await Promise.all([
      this.prisma.recruitmentApplication.count({ where }),
      this.prisma.recruitmentApplication.findMany({
        where,
        include: applicationInclude,
        orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      }),
    ])
    return {
      page: input.page,
      pageSize: input.pageSize,
      total,
      items: applications.map((application) => ({
        application: this.toMyApplication(application, now),
        batch: {
          id: application.batch.publicToken,
          name: application.batchNameSnapshot,
          startAt: application.batch.startAt.toISOString(),
          endAt: application.batch.endAt.toISOString(),
          timezone: application.batch.timezone,
          effectiveStatus: getEffectiveRecruitmentBatchStatus(application.batch, now).status,
          effectiveStatusReason: getEffectiveRecruitmentBatchStatus(application.batch, now).reason,
        },
      })),
    }
  }

  async getMyInterviewContext(actor: RecruitmentActor, batchId: string, now = new Date()) {
    await this.assertReadableApplicant(actor)
    const identity = await this.findApplicationBatch(this.prisma, batchId)
    const [batch, application] = await Promise.all([
      this.prisma.recruitmentBatch.findUniqueOrThrow({ where: { id: identity.id }, include: applicationBatchInclude }),
      this.prisma.recruitmentApplication.findUnique({
        where: { batchId_personId: { batchId: identity.id, personId: actor.personId } },
        include: applicationInclude,
      }),
    ])
    if (!application) throw new DomainError('RECRUITMENT_APPLICATION_NOT_FOUND', 'Recruitment application does not exist', 404)

    const status = getEffectiveRecruitmentBatchStatus(batch, now).status
    const selection = application.interviewSelection
    let changeBlockedReason: string | null = null
    if (application.status !== 'SUBMITTED' || !selection || selection.status === 'RELEASED') {
      changeBlockedReason = 'APPLICATION_LOCKED'
    } else if (batch.lifecycleStatus === 'ARCHIVED') {
      changeBlockedReason = 'BATCH_ARCHIVED'
    } else if (selection.status !== 'RESELECTION_REQUIRED' && status !== 'open') {
      changeBlockedReason = 'BATCH_NOT_OPEN'
    } else if (selection.status !== 'RESELECTION_REQUIRED' && selection.startAtSnapshot <= now) {
      changeBlockedReason = 'INTERVIEW_STARTED'
    } else {
      const available = batch.interviewSlots.some((slot) => isInterviewSlotSelectable({
        ...slot,
        confirmedCount: slot.selections.filter(({ applicationId }) => applicationId !== application.id).length,
      }, now))
      if (!available) changeBlockedReason = 'NO_AVAILABLE_SLOT'
    }
    return {
      application: this.toMyApplication(application, now),
      batch: this.toPublicBatch(batch, now),
      canChangeInterview: changeBlockedReason === null,
      changeBlockedReason,
    }
  }

  async submitApplication(
    actor: RecruitmentActor,
    batchId: string,
    input: SubmitApplicationDto,
    now = new Date(),
  ) {
    this.assertRequestId(actor.requestId)
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.lockBatchConfiguration(tx)
        const person = await this.assertLiveApplicant(tx, actor)
        const batch = await this.lockApplicationBatch(tx, batchId)
        const internalBatchId = batch.id
        this.assertBatchAcceptingSubmissions(batch, now, 'BATCH_NOT_OPEN')
        if (await this.findCurrentOpenBatchId(tx, now) !== batch.id) {
          throw new DomainError('BATCH_NOT_OPEN', 'The selected recruitment batch is not the current open batch', 409)
        }

        const existing = await tx.recruitmentApplication.findUnique({
          where: { batchId_personId: { batchId: internalBatchId, personId: actor.personId } },
          select: { id: true },
        })
        if (existing) {
          throw new DomainError('APPLICATION_ALREADY_EXISTS', 'An application already exists for this batch', 409)
        }

        const prepared = await this.prepareApplicationInput(tx, batch, person, input, now, undefined, getEffectiveRecruitmentBatchStatus(batch, now).status)
        const application = await tx.recruitmentApplication.create({
          data: {
            batchId: internalBatchId,
            personId: actor.personId,
            contact: input.contact,
            baizeDirection: input.baizeDirection,
            acceptsAdjustment: input.acceptsAdjustment,
            status: 'SUBMITTED',
            version: 1,
            batchNameSnapshot: batch.name,
            batchVersionAtSubmission: batch.version,
            applicantProfileSnapshot: prepared.applicantProfileSnapshot,
            centerConfigurationSnapshot: prepared.centerConfigurationSnapshot,
            submittedAt: now,
            preferences: { create: prepared.preferences },
            ...(prepared.interviewSlot ? {
              interviewSelection: {
                create: this.selectionCreateData(prepared.interviewSlot, now),
              },
            } : {}),
          },
          include: applicationInclude,
        })
        await this.audit.record(tx, {
          actorAccountId: actor.id,
          actorType: 'ACCOUNT',
          action: 'recruitment.application.submitted',
          targetType: 'RecruitmentApplication',
          targetId: application.id,
          after: this.applicationAuditSnapshot(application),
          requestId: actor.requestId,
        })
        return this.toMyApplication(application, now)
      }, { timeout: 15_000 })
    } catch (error) {
      throw this.toApplicationPersistenceError(error) ?? error
    }
  }

  async updateMyApplication(
    actor: RecruitmentActor,
    batchId: string,
    applicationId: string,
    input: UpdateApplicationDto,
    now = new Date(),
  ) {
    this.assertRequestId(actor.requestId)
    return this.prisma.$transaction(async (tx) => {
      await this.lockBatchConfiguration(tx)
      const person = await this.assertLiveApplicant(tx, actor)
      const batch = await this.lockApplicationBatch(tx, batchId)
      const internalBatchId = batch.id
      await this.lockOwnApplication(tx, internalBatchId, actor.personId)
      const application = await tx.recruitmentApplication.findUnique({
        where: { batchId_personId: { batchId: internalBatchId, personId: actor.personId } },
        include: applicationInclude,
      })
      if (!application) {
        throw new DomainError('RECRUITMENT_APPLICATION_NOT_FOUND', 'Recruitment application does not exist', 404)
      }
      if (application.id !== applicationId) {
        throw new DomainError('APPLICATION_OWNERSHIP_FORBIDDEN', 'The application is not owned by this session', 403)
      }
      this.assertApplicationMutable(batch, application.status, now)
      this.assertApplicationVersion(application.version, input.expectedVersion)

      const prepared = await this.prepareApplicationInput(tx, batch, person, input, now, application.interviewSelection, getEffectiveRecruitmentBatchStatus(batch, now).status)
      const wasWithdrawn = application.status === 'WITHDRAWN'
      const updated = await tx.recruitmentApplication.update({
        where: { batchId_personId: { batchId: internalBatchId, personId: actor.personId } },
        data: {
          contact: input.contact,
          baizeDirection: input.baizeDirection ?? null,
          acceptsAdjustment: input.acceptsAdjustment,
          status: 'SUBMITTED',
          version: { increment: 1 },
          batchNameSnapshot: batch.name,
          batchVersionAtSubmission: batch.version,
          applicantProfileSnapshot: prepared.applicantProfileSnapshot,
          centerConfigurationSnapshot: prepared.centerConfigurationSnapshot,
          submittedAt: wasWithdrawn ? now : application.submittedAt,
          withdrawnAt: null,
          preferences: {
            deleteMany: {},
            create: prepared.preferences,
          },
        },
        include: applicationInclude,
      })
      if (prepared.interviewSlot && (!application.interviewSelection || application.interviewSelection.slotId !== prepared.interviewSlot.id || application.interviewSelection.status !== 'CONFIRMED')) {
        await this.saveInterviewSelection(tx, updated.id, prepared.interviewSlot, now, application.interviewSelection?.version ?? 0)
      }
      const refreshed = await tx.recruitmentApplication.findUniqueOrThrow({
        where: { id: application.id },
        include: applicationInclude,
      })
      await this.audit.record(tx, {
        actorAccountId: actor.id,
        actorType: 'ACCOUNT',
        action: wasWithdrawn ? 'recruitment.application.submitted' : 'recruitment.application.updated',
        targetType: 'RecruitmentApplication',
        targetId: application.id,
        before: this.applicationAuditSnapshot(application),
        after: this.applicationAuditSnapshot(refreshed),
        requestId: actor.requestId,
      })
      return this.toMyApplication(refreshed, now)
    }, { timeout: 15_000 })
  }

  async withdrawMyApplication(
    actor: RecruitmentActor,
    batchId: string,
    applicationId: string,
    input: WithdrawApplicationDto,
    now = new Date(),
  ) {
    this.assertRequestId(actor.requestId)
    return this.prisma.$transaction(async (tx) => {
      await this.lockBatchConfiguration(tx)
      await this.assertLiveApplicant(tx, actor)
      const batch = await this.lockApplicationBatch(tx, batchId)
      const internalBatchId = batch.id
      await this.lockOwnApplication(tx, internalBatchId, actor.personId)
      const application = await tx.recruitmentApplication.findUnique({
        where: { batchId_personId: { batchId: internalBatchId, personId: actor.personId } },
        include: applicationInclude,
      })
      if (!application) {
        throw new DomainError('RECRUITMENT_APPLICATION_NOT_FOUND', 'Recruitment application does not exist', 404)
      }
      if (application.id !== applicationId) {
        throw new DomainError('APPLICATION_OWNERSHIP_FORBIDDEN', 'The application is not owned by this session', 403)
      }
      this.assertApplicationMutable(batch, application.status, now)
      if (application.status !== 'SUBMITTED') {
        throw new DomainError('APPLICATION_LOCKED', 'The application cannot be withdrawn in its current state', 409)
      }
      this.assertApplicationVersion(application.version, input.expectedVersion)

      const updated = await tx.recruitmentApplication.update({
        where: { batchId_personId: { batchId: internalBatchId, personId: actor.personId } },
        data: {
          status: 'WITHDRAWN',
          withdrawnAt: now,
          version: { increment: 1 },
        },
        include: applicationInclude,
      })
      if (application.interviewSelection) {
        await tx.recruitmentInterviewSelection.update({
          where: { applicationId: application.id },
          data: { status: 'RELEASED', version: { increment: 1 }, invalidatedAt: now, invalidationReason: 'APPLICATION_WITHDRAWN' },
        })
      }
      const refreshed = await tx.recruitmentApplication.findUniqueOrThrow({ where: { id: application.id }, include: applicationInclude })
      await this.audit.record(tx, {
        actorAccountId: actor.id,
        actorType: 'ACCOUNT',
        action: 'recruitment.application.withdrawn',
        targetType: 'RecruitmentApplication',
        targetId: application.id,
        before: this.applicationAuditSnapshot(application),
        after: this.applicationAuditSnapshot(refreshed),
        requestId: actor.requestId,
      })
      return this.toMyApplication(refreshed, now)
    }, { timeout: 15_000 })
  }

  async createBatch(actor: OwnerActor, input: CreateRecruitmentBatchDto) {
    this.assertRequestId(actor.requestId)
    const startAt = new Date(input.startAt)
    const endAt = new Date(input.endAt)
    this.assertValidWindow(startAt, endAt)

    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.lockBatchConfiguration(tx)
        await this.assertLiveOwner(tx, actor.id)
        await this.assertCenters(tx, input.openCenterIds)
        await this.assertAccounts(tx, input.responsibleAccountIds)

        const batch = await tx.recruitmentBatch.create({
          data: {
            name: input.name.trim(),
            startAt,
            endAt,
            timezone: input.timezone,
            lifecycleStatus: 'DRAFT',
            manualOverride: 'NONE',
            version: 1,
            openCenters: {
              create: input.openCenterIds.map((centerId) => ({ centerId })),
            },
            responsibleAccounts: {
              create: input.responsibleAccountIds.map((accountId) => ({ accountId })),
            },
          },
          include: batchInclude,
        })
        await this.audit.record(tx, {
          actorAccountId: actor.id,
          actorType: 'ACCOUNT',
          action: 'recruitment.batch.created',
          targetType: 'RecruitmentBatch',
          targetId: batch.id,
          after: this.auditSnapshot(batch),
          requestId: actor.requestId,
        })
        return this.toAdminBatch(batch, 0, new Date())
      }, { timeout: 15_000 })
    } catch (error) {
      throw this.toBatchPersistenceError(error) ?? error
    }
  }

  async updateBatch(actor: OwnerActor, batchId: string, input: UpdateRecruitmentBatchDto) {
    this.assertRequestId(actor.requestId)
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.lockBatchConfiguration(tx)
        await this.assertLiveOwner(tx, actor.id)
        const batch = await this.findBatch(tx, batchId)
        this.assertMutableBatch(batch)
        this.assertVersion(batch.version, input.expectedVersion)

        await tx.$queryRaw`SELECT id FROM recruitment_batches WHERE id = ${batchId}::uuid FOR UPDATE`
        if (await tx.recruitmentRoundPublication.count({ where: { batchId } })) {
          throw new DomainError('ASSESSMENT_ROUND_ALREADY_PUBLISHED', 'Published assessment batches cannot change enrollment configuration', 409)
        }

        const startAt = input.startAt ? new Date(input.startAt) : batch.startAt
        const endAt = input.endAt ? new Date(input.endAt) : batch.endAt
        this.assertValidWindow(startAt, endAt)
        if (input.openCenterIds) await this.assertCenters(tx, input.openCenterIds)
        if (input.responsibleAccountIds) await this.assertAccounts(tx, input.responsibleAccountIds)

        const now = new Date()
        const candidate = {
          lifecycleStatus: batch.lifecycleStatus,
          manualOverride: batch.manualOverride,
          startAt,
          endAt,
        }
        await this.assertNoProjectedOpenIntervalOverlap(tx, batch.id, candidate, now)

        const updated = await tx.recruitmentBatch.update({
          where: { id: batch.id },
          data: {
            ...(input.name !== undefined ? { name: input.name.trim() } : {}),
            ...(input.startAt !== undefined ? { startAt } : {}),
            ...(input.endAt !== undefined ? { endAt } : {}),
            ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
            version: { increment: 1 },
            ...(input.openCenterIds !== undefined ? {
              openCenters: {
                deleteMany: {},
                create: input.openCenterIds.map((centerId) => ({ centerId })),
              },
            } : {}),
            ...(input.responsibleAccountIds !== undefined ? {
              responsibleAccounts: {
                deleteMany: {},
                create: input.responsibleAccountIds.map((accountId) => ({ accountId })),
              },
            } : {}),
          },
          include: batchInclude,
        })
        await this.audit.record(tx, {
          actorAccountId: actor.id,
          actorType: 'ACCOUNT',
          action: 'recruitment.batch.updated',
          targetType: 'RecruitmentBatch',
          targetId: batch.id,
          before: this.auditSnapshot(batch),
          after: this.auditSnapshot(updated),
          ...(input.reason ? { reason: input.reason.trim() } : {}),
          requestId: actor.requestId,
        })
        const applicationCount = await tx.recruitmentApplication.count({ where: { batchId } })
        return this.toAdminBatch(updated, applicationCount, now)
      }, { timeout: 15_000 })
    } catch (error) {
      throw this.toBatchPersistenceError(error) ?? error
    }
  }

  async executeBatchCommand(
    actor: OwnerActor,
    batchId: string,
    command: BatchLifecycleCommand,
    input: RecruitmentBatchCommandDto,
  ) {
    this.assertRequestId(actor.requestId)
    if (['open-now', 'close', 'reopen', 'archive'].includes(command) && input.confirmed !== true) {
      throw new DomainError('CONFIRMATION_REQUIRED', 'This recruitment batch command requires confirmation', 422)
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.lockBatchConfiguration(tx)
        await this.assertLiveOwner(tx, actor.id)
        await tx.$queryRaw`SELECT id FROM recruitment_batches WHERE id = ${batchId}::uuid FOR UPDATE`
        const batch = await this.findBatch(tx, batchId)
        this.assertMutableBatch(batch)
        this.assertVersion(batch.version, input.expectedVersion)

        const now = new Date()
        const current = getEffectiveRecruitmentBatchStatus(batch, now).status
        assertLifecycleTransition(current, command)
        if (['reopen', 'open-now', 'resume'].includes(command) && await tx.recruitmentRoundPublication.count({ where: { batchId } })) {
          throw new DomainError('ASSESSMENT_ROUND_ALREADY_PUBLISHED', 'Published assessment batches cannot reopen enrollment', 409)
        }
        if (command === 'publish') {
          const publishSlots = await tx.recruitmentInterviewSlot.findMany({
            where: { batchId: batch.id },
            include: { selections: { where: { status: 'CONFIRMED' }, select: { applicationId: true } } },
          })
          assertPublishInterviewSlotsReady(publishSlots.map((slot) => ({
            startAt: slot.startAt,
            endAt: slot.endAt,
            status: slot.status,
            capacity: slot.capacity,
            confirmedCount: slot.selections.length,
          })), now)
        }
        if (command === 'reopen' && batch.endAt <= now) {
          throw new DomainError(
            'BATCH_INVALID_TRANSITION',
            'Extend the recruitment deadline before reopening this batch',
            409,
          )
        }
        if (command === 'archive') await this.assertArchiveReady(tx, batch.id)

        const next = this.nextLifecycleState(batch, command, now)
        await this.assertNoProjectedOpenIntervalOverlap(tx, batch.id, next, now)

        const updated = await tx.recruitmentBatch.update({
          where: { id: batch.id },
          data: {
            lifecycleStatus: next.lifecycleStatus,
            manualOverride: next.manualOverride,
            version: { increment: 1 },
            publishedAt: next.publishedAt,
            actualOpenedAt: next.actualOpenedAt,
            closedAt: next.closedAt,
            archivedAt: next.archivedAt,
          },
          include: batchInclude,
        })
        await this.audit.record(tx, {
          actorAccountId: actor.id,
          actorType: 'ACCOUNT',
          action: commandAction[command],
          targetType: 'RecruitmentBatch',
          targetId: batch.id,
          before: this.auditSnapshot(batch),
          after: this.auditSnapshot(updated),
          ...(input.reason ? { reason: input.reason.trim() } : {}),
          requestId: actor.requestId,
        })
        if (current !== 'open' && getEffectiveRecruitmentBatchStatus(updated, now).status === 'open') {
          await this.outbox.enqueueRecruitmentBatchOpened(tx, {
            batch: updated,
            requestId: actor.requestId,
          })
        }
        const applicationCount = await tx.recruitmentApplication.count({ where: { batchId } })
        return this.toAdminBatch(updated, applicationCount, now)
      }, { timeout: 15_000 })
    } catch (error) {
      throw this.toBatchPersistenceError(error) ?? error
    }
  }

  async listBatches(accountId: string, input: BatchListInput) {
    const actor = await this.readAdminActor(accountId)
    const [total, batches] = await this.prisma.$transaction([
      this.prisma.recruitmentBatch.count(),
      this.prisma.recruitmentBatch.findMany({
        include: batchInclude,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      }),
    ])
    const now = new Date()
    const counts = await this.scopedApplicationCounts(
      this.prisma,
      actor,
      batches.map(({ id }) => id),
    )
    const items = batches.map((batch) => this.toAdminBatch(
      batch,
      counts.get(batch.id) ?? 0,
      now,
    ))
    return { page: input.page, pageSize: input.pageSize, total, items }
  }

  async getBatch(accountId: string, batchId: string) {
    const actor = await this.readAdminActor(accountId)
    const batch = await this.prisma.recruitmentBatch.findUnique({
      where: { id: batchId },
      include: batchInclude,
    })
    if (!batch) {
      throw new DomainError('RECRUITMENT_BATCH_NOT_FOUND', 'Recruitment batch does not exist', 404)
    }
    const applicationCount = await this.scopedApplicationCount(this.prisma, actor, batch.id)
    return this.toAdminBatch(batch, applicationCount, new Date())
  }

  async listBatchLifecycleEvents(
    accountId: string,
    batchId: string,
    query: ListRecruitmentLifecycleEventsDto,
  ) {
    await this.readAdminActor(accountId)
    const batch = await this.prisma.recruitmentBatch.findUnique({
      where: { id: batchId },
      select: { id: true },
    })
    if (!batch) {
      throw new DomainError('RECRUITMENT_BATCH_NOT_FOUND', 'Recruitment batch does not exist', 404)
    }
    return this.audit.listBatchLifecycleEvents(batch.id, query)
  }

  async listApplications(
    accountId: string,
    batchId: string,
    query: ListRecruitmentApplicationsDto,
  ) {
    const actor = await this.readAdminActor(accountId)
    await this.assertRosterBatch(batchId)
    const roster = this.buildRosterQuery(actor, batchId, query)
    const [total, applications] = await this.prisma.$transaction([
      this.prisma.recruitmentApplication.count({ where: roster.where }),
      this.prisma.recruitmentApplication.findMany({
        where: roster.where,
        include: adminApplicationInclude,
        orderBy: roster.orderBy,
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
    ])
    return {
      page: query.page,
      pageSize: query.pageSize,
      total,
      items: applications.map((application) => this.toAdminApplication(application)),
    }
  }

  async getApplication(accountId: string, batchId: string, applicationId: string) {
    const actor = await this.readAdminActor(accountId)
    await this.assertRosterBatch(batchId)
    const query = new ListRecruitmentApplicationsDto()
    const roster = this.buildRosterQuery(actor, batchId, query)
    const application = await this.prisma.recruitmentApplication.findFirst({
      where: { ...roster.where, id: applicationId },
      include: adminApplicationInclude,
    })
    if (application) return this.toAdminApplication(application)

    const existsInBatch = await this.prisma.recruitmentApplication.findFirst({
      where: { batchId, id: applicationId },
      select: { id: true },
    })
    if (existsInBatch && actor.adminLevel === 'ADMIN') {
      throw new DomainError(
        'CENTER_SCOPE_FORBIDDEN',
        'Recruitment application is outside the administrator first-choice scope',
        403,
      )
    }
    throw new DomainError('RECRUITMENT_APPLICATION_NOT_FOUND', 'Recruitment application does not exist', 404)
  }

  async listApplicationsForCsv(
    accountId: string,
    batchId: string,
    query: ListRecruitmentApplicationsDto,
  ) {
    const actor = await this.readAdminActor(accountId)
    const batch = await this.assertRosterBatch(batchId)
    const roster = this.buildRosterQuery(actor, batchId, query)
    const applications = await this.prisma.recruitmentApplication.findMany({
      where: roster.where,
      include: adminApplicationInclude,
      orderBy: roster.orderBy,
    })
    return {
      batch,
      applications: applications.map((application) => this.toAdminApplication(application)),
    }
  }

  private async assertReadableApplicant(actor: RecruitmentActor): Promise<void> {
    const account = await this.prisma.account.findUnique({
      where: { id: actor.id },
      select: { status: true, personId: true },
    })
    if (!account || account.status !== 'ENABLED' || account.personId !== actor.personId) {
      throw new DomainError('UNAUTHENTICATED', 'Authentication is required', 401)
    }
  }

  private async assertLiveApplicant(tx: Prisma.TransactionClient, actor: RecruitmentActor) {
    await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${actor.id}::uuid FOR UPDATE`
    const account = await tx.account.findUnique({
      where: { id: actor.id },
      select: {
        status: true,
        personId: true,
        person: {
          select: {
            id: true,
            name: true,
            studentId: true,
            grade: true,
            className: true,
            status: true,
          },
        },
      },
    })
    if (!account || account.status !== 'ENABLED' || account.personId !== actor.personId) {
      throw new DomainError('UNAUTHENTICATED', 'Authentication is required', 401)
    }
    return account.person
  }

  private async lockApplicationBatch(
    tx: Prisma.TransactionClient,
    batchId: string,
  ): Promise<ApplicationBatchAggregate> {
    const batchIdentity = await this.findApplicationBatch(tx, batchId)
    await tx.$queryRaw`SELECT id FROM recruitment_batches WHERE id = ${batchIdentity.id}::uuid FOR UPDATE`
    const batch = await tx.recruitmentBatch.findUnique({
      where: { id: batchIdentity.id },
      include: applicationBatchInclude,
    })
    if (!batch) {
      throw new DomainError('RECRUITMENT_BATCH_NOT_FOUND', 'Recruitment batch does not exist', 404)
    }
    return batch
  }

  private async findApplicationBatch(
    writer: BatchWriter,
    batchId: string,
  ): Promise<{ id: string }> {
    const identifier = batchId.trim()
    const batch = UUID_PATTERN.test(identifier)
      ? await writer.recruitmentBatch.findUnique({ where: { id: identifier }, select: { id: true } })
      : await writer.recruitmentBatch.findUnique({ where: { publicToken: identifier }, select: { id: true } })
    if (!batch) {
      throw new DomainError('RECRUITMENT_BATCH_NOT_FOUND', 'Recruitment batch does not exist', 404)
    }
    return batch
  }

  private async lockOwnApplication(
    tx: Prisma.TransactionClient,
    batchId: string,
    personId: string,
  ): Promise<void> {
    await tx.$queryRaw`
      SELECT id FROM recruitment_applications
      WHERE batch_id = ${batchId}::uuid AND person_id = ${personId}::uuid
      FOR UPDATE
    `
  }

  private async findCurrentOpenBatchId(
    writer: BatchWriter,
    now: Date,
  ): Promise<string | undefined> {
    const candidates = await writer.recruitmentBatch.findMany({
      where: {
        lifecycleStatus: 'PUBLISHED',
        manualOverride: { in: ['NONE', 'FORCE_OPEN'] },
        endAt: { gt: now },
      },
      select: {
        id: true,
        lifecycleStatus: true,
        manualOverride: true,
        startAt: true,
        endAt: true,
      },
      orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
    })
    return candidates.find(
      (candidate) => getEffectiveRecruitmentBatchStatus(candidate, now).status === 'open',
    )?.id
  }

  private assertBatchAcceptingSubmissions(
    batch: ApplicationBatchAggregate,
    now: Date,
    code: 'BATCH_NOT_OPEN' | 'APPLICATION_LOCKED',
  ): void {
    if (getEffectiveRecruitmentBatchStatus(batch, now).status !== 'open') {
      throw new DomainError(
        code,
        code === 'APPLICATION_LOCKED'
          ? 'The application is locked because recruitment is not open'
          : 'The selected recruitment batch is not open',
        409,
      )
    }
  }

  private assertApplicationMutable(
    batch: ApplicationBatchAggregate,
    status: ApplicationAggregate['status'],
    now: Date,
  ): void {
    this.assertBatchAcceptingSubmissions(batch, now, 'APPLICATION_LOCKED')
    if (!['SUBMITTED', 'WITHDRAWN'].includes(status)) {
      throw new DomainError('APPLICATION_LOCKED', 'The application cannot be changed in its current state', 409)
    }
  }

  private assertApplicationVersion(actual: number, expected: number): void {
    if (actual !== expected) {
      throw new DomainError(
        'APPLICATION_VERSION_CONFLICT',
        'The application has changed; refresh and retry',
        409,
      )
    }
  }

  private async prepareApplicationInput(
    tx: Prisma.TransactionClient,
    batch: ApplicationBatchAggregate,
    person: {
      name: string
      studentId: string
      grade: string
      className: string
      status: string
    },
    input: SubmitApplicationDto,
    now: Date,
    existingSelection?: { slotId: string; status: string; version: number; startAtSnapshot?: Date } | null,
    batchStatus?: string,
  ) {
    if (person.status === 'FORMAL_MEMBER') {
      throw new DomainError('APPLICANT_NOT_ELIGIBLE', 'Formal members cannot submit recruitment applications', 422)
    }
    const centerIdentifiers = input.preferences.map(({ centerId }) => centerId.trim())
    assertOrderedPreferenceRanks(input.preferences.map(({ rank }) => rank))
    assertDistinctCenterIds(centerIdentifiers)
    const centers = await tx.center.findMany({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
    const centersById = new Map(centers.map((center) => [center.id, center]))
    const centersBySlug = new Map(centers.map((center) => [center.slug, center]))
    const openCenterIds = new Set(batch.openCenters.map(({ centerId }) => centerId))
    const selectedCenters = centerIdentifiers.map((centerIdentifier) => {
      const center = UUID_PATTERN.test(centerIdentifier)
        ? centersById.get(centerIdentifier)
        : centersBySlug.get(centerIdentifier)
      if (!center) throw new DomainError('CENTER_NOT_FOUND', 'Center does not exist', 404)
      if (!center.active || !openCenterIds.has(center.id)) {
        throw new DomainError('CENTER_NOT_AVAILABLE', 'Center is not available in this recruitment batch', 422)
      }
      return center
    })
    await tx.$queryRaw(Prisma.sql`
      SELECT id FROM centers
      WHERE id IN (${Prisma.join(selectedCenters.map((center) => Prisma.sql`${center.id}::uuid`))})
      FOR SHARE
    `)
    assertBaizeDirectionRequirement(selectedCenters.map(({ slug }) => slug), input.baizeDirection)

    const interviewSlot = await this.prepareInterviewSlotSelection(tx, batch.id, input.interviewSlotId, now, existingSelection)
    if (existingSelection?.status === 'CONFIRMED' && interviewSlot && interviewSlot.id !== existingSelection.slotId) {
      assertNormalInterviewSelectionChangeAllowed(batchStatus ?? 'open', now, existingSelection.startAtSnapshot ?? now)
    }
    return {
      applicantProfileSnapshot: {
        name: person.name,
        studentId: person.studentId,
        grade: person.grade,
        className: person.className,
        contact: input.contact,
      },
      centerConfigurationSnapshot: centers.map((center) => ({
        centerId: center.id,
        slug: center.slug,
        name: center.name,
        availableAtSubmission: center.active && openCenterIds.has(center.id),
      })),
      preferences: input.preferences.map(({ rank }, index) => ({
        rank: preferenceRanks[rank - 1],
        centerId: selectedCenters[index].id,
        centerSnapshot: {
          centerId: selectedCenters[index].id,
          slug: selectedCenters[index].slug,
          name: selectedCenters[index].name,
        },
      })),
      interviewSlot,
    }
  }

  async changeInterviewSlot(
    actor: RecruitmentActor,
    batchId: string,
    applicationId: string,
    input: ChangeInterviewSlotDto,
    now = new Date(),
  ) {
    this.assertRequestId(actor.requestId)
    return this.prisma.$transaction(async (tx) => {
      await this.lockBatchConfiguration(tx)
      await this.assertLiveApplicant(tx, actor)
      const batch = await this.lockApplicationBatch(tx, batchId)
      await this.lockOwnApplication(tx, batch.id, actor.personId)
      const application = await tx.recruitmentApplication.findUnique({
        where: { batchId_personId: { batchId: batch.id, personId: actor.personId } },
        include: applicationInclude,
      })
      if (!application) throw new DomainError('RECRUITMENT_APPLICATION_NOT_FOUND', 'Recruitment application does not exist', 404)
      if (application.id !== applicationId) throw new DomainError('APPLICATION_OWNERSHIP_FORBIDDEN', 'The application is not owned by this session', 403)
      if (application.status !== 'SUBMITTED') throw new DomainError('APPLICATION_LOCKED', 'Only a submitted application can confirm an interview slot', 409)
      this.assertApplicationVersion(application.version, input.expectedApplicationVersion)
      if (!application.interviewSelection) throw new DomainError('INTERVIEW_SLOT_REQUIRED', 'Choose an interview slot', 422)
      const batchStatus = getEffectiveRecruitmentBatchStatus(batch, now).status
      if (application.interviewSelection.status !== 'RESELECTION_REQUIRED') {
        assertNormalInterviewSelectionChangeAllowed(batchStatus, now, application.interviewSelection.startAtSnapshot)
      }
      const slot = await tx.recruitmentInterviewSlot.findFirst({
        where: { batchId: batch.id, publicToken: input.interviewSlotId },
        include: { selections: { where: { status: 'CONFIRMED' }, select: { applicationId: true } } },
      })
      if (!slot) throw new DomainError('INTERVIEW_SLOT_NOT_FOUND', 'Interview slot does not exist for this batch', 404)
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "recruitment_interview_slots" WHERE "id" = ${slot.id}::uuid FOR UPDATE`)
      const confirmedCount = slot.selections.filter(({ applicationId: id }) => id !== application.id).length
      if (!isInterviewSlotSelectable({ ...slot, confirmedCount }, now)) throw new DomainError('INTERVIEW_SLOT_UNAVAILABLE', 'Interview slot is retired, started, or full', 409)
      const updated = await tx.recruitmentApplication.update({
        where: { id: application.id },
        data: { version: { increment: 1 } },
        include: applicationInclude,
      })
      await this.saveInterviewSelection(tx, application.id, slot, now, application.interviewSelection.version)
      const refreshed = await tx.recruitmentApplication.findUniqueOrThrow({ where: { id: application.id }, include: applicationInclude })
      await this.audit.record(tx, {
        actorAccountId: actor.id,
        actorType: 'ACCOUNT',
        action: 'recruitment.application.interview_slot_changed',
        targetType: 'RecruitmentApplication',
        targetId: application.id,
        before: this.applicationAuditSnapshot(application),
        after: this.applicationAuditSnapshot(refreshed),
        requestId: actor.requestId,
      })
      return this.toMyApplication(refreshed, now)
    }, { timeout: 15_000 })
  }

  async reconcileInterviewSlots(actor: OwnerActor, batchId: string, input: ReconcileInterviewSlotsDto) {
    this.assertRequestId(actor.requestId)
    return this.prisma.$transaction(async (tx) => {
      await this.lockBatchConfiguration(tx)
      await this.assertLiveOwner(tx, actor.id)
      const batch = await this.lockApplicationBatch(tx, batchId)
      this.assertVersion(batch.version, input.expectedBatchVersion)
      if (batch.lifecycleStatus === 'ARCHIVED') throw new DomainError('BATCH_IMMUTABLE', 'Archived batches cannot change interview slots', 409)
      const now = new Date()
      const existing = await tx.recruitmentInterviewSlot.findMany({
        where: { batchId: batch.id },
        include: { selections: { where: { status: 'CONFIRMED' }, select: { applicationId: true } } },
      })
      const byToken = new Map(existing.map((slot) => [slot.publicToken, slot]))
      const seen = new Set<string>()
      for (const raw of input.slots) {
        const parsed = assertInterviewSlotInput(raw)
        const prior = raw.publicToken ? byToken.get(raw.publicToken) : undefined
        if (raw.publicToken && !prior) throw new DomainError('INTERVIEW_SLOT_NOT_FOUND', 'Interview slot does not exist for this batch', 404)
        if (prior) {
          seen.add(prior.id)
          assertCapacityChangeAllowed(parsed.capacity, prior.selections.length)
          const disruptive = hasDisruptiveInterviewSlotChange(prior, { ...parsed, status: raw.status ?? prior.status })
          if (disruptive && prior.selections.length > 0 && input.confirmed !== true) {
            throw new DomainError('INTERVIEW_SLOT_CHANGE_REQUIRES_CONFIRMATION', 'Confirm disruptive interview slot changes', 409)
          }
          if (disruptive && prior.selections.length > 0 && (raw.status ?? 'ACTIVE') === 'ACTIVE') {
            const replacement = await tx.recruitmentInterviewSlot.create({
              data: {
                batchId: batch.id,
                startAt: parsed.startAt,
                endAt: parsed.endAt,
                capacity: parsed.capacity,
                status: 'ACTIVE',
              },
            })
            await tx.recruitmentInterviewSlot.update({
              where: { id: prior.id },
              data: { status: 'RETIRED', retiredAt: now, replacementSlotId: replacement.id, version: { increment: 1 } },
            })
            await this.invalidateInterviewSelections(tx, prior.id, now, 'INTERVIEW_SLOT_CHANGED')
          } else {
            await tx.recruitmentInterviewSlot.update({
              where: { id: prior.id },
              data: {
                startAt: parsed.startAt,
                endAt: parsed.endAt,
                capacity: parsed.capacity,
                status: raw.status ?? prior.status,
                ...(raw.status === 'RETIRED' ? { retiredAt: now } : {}),
                version: { increment: 1 },
              },
            })
            if (disruptive && prior.selections.length > 0) await this.invalidateInterviewSelections(tx, prior.id, now, 'INTERVIEW_SLOT_CHANGED')
          }
        } else {
          await tx.recruitmentInterviewSlot.create({ data: { batchId: batch.id, startAt: parsed.startAt, endAt: parsed.endAt, capacity: parsed.capacity, status: raw.status ?? 'ACTIVE' } })
        }
      }
      for (const prior of existing) {
        if (!seen.has(prior.id) && prior.status === 'ACTIVE') {
          if (prior.selections.length > 0) await this.invalidateInterviewSelections(tx, prior.id, now, 'INTERVIEW_SLOT_RETIRED')
          await tx.recruitmentInterviewSlot.update({ where: { id: prior.id }, data: { status: 'RETIRED', retiredAt: now, version: { increment: 1 } } })
        }
      }
      const updated = await tx.recruitmentBatch.update({ where: { id: batch.id }, data: { version: { increment: 1 } }, include: batchInclude })
      const applicationCount = await tx.recruitmentApplication.count({ where: { batchId: batch.id } })
      return this.toAdminBatch(updated, applicationCount, now)
    }, { timeout: 20_000 })
  }

  private async invalidateInterviewSelections(tx: Prisma.TransactionClient, slotId: string, now: Date, reason: string) {
    const affected = await tx.recruitmentInterviewSelection.findMany({ where: { slotId, status: 'CONFIRMED' }, select: { applicationId: true, version: true, application: { select: { person: { select: { account: { select: { id: true } } } } } } } })
    if (await tx.recruitmentRoundPublicationItem.count({ where: { applicationId: { in: affected.map(selection => selection.applicationId) } } })) {
      throw new DomainError('ASSESSMENT_ROUND_ALREADY_PUBLISHED', 'Published candidates cannot be forced to reselect an interview slot', 409)
    }
    for (const selection of affected) {
      await tx.recruitmentInterviewSelection.update({ where: { applicationId: selection.applicationId }, data: { status: 'RESELECTION_REQUIRED', invalidatedAt: now, invalidationReason: reason, version: { increment: 1 } } })
      const accountId = selection.application.person.account?.id
      if (accountId) {
        const dedupeKey = `interview-reselection:${selection.applicationId}:${reason}:${selection.version}`
        await tx.memberNotification.upsert({
          where: { dedupeKey },
          create: { recipientAccountId: accountId, type: 'INTERVIEW_RESELECTION_REQUIRED', title: '面试时段需要重新确认', body: '你选择的面试时段发生变化，请重新选择可用时段。', actionPath: '/member/applications', metadata: { applicationId: selection.applicationId, reason }, dedupeKey },
          update: {},
        })
      }
    }
  }

  private async prepareInterviewSlotSelection(
    tx: Prisma.TransactionClient,
    batchId: string,
    token: string | undefined,
    now: Date,
    existingSelection?: { slotId: string; status: string; version: number } | null,
  ) {
    const [slotCount, activeSlotCount] = await Promise.all([
      tx.recruitmentInterviewSlot.count({ where: { batchId } }),
      tx.recruitmentInterviewSlot.count({ where: { batchId, status: 'ACTIVE' } }),
    ])
    if (activeSlotCount === 0) {
      if (slotCount > 0 || existingSelection?.status === 'RESELECTION_REQUIRED') {
        throw new DomainError('INTERVIEW_SLOT_REQUIRED', 'Choose an interview slot before resubmitting', 422)
      }
      return null
    }
    if (!token && existingSelection?.status === 'CONFIRMED') return null
    if (!token) throw new DomainError('INTERVIEW_SLOT_REQUIRED', 'Choose exactly one interview slot', 422)
    const slot = await tx.recruitmentInterviewSlot.findFirst({
      where: { batchId, publicToken: token },
      include: { selections: { where: { status: 'CONFIRMED' }, select: { applicationId: true } } },
    })
    if (!slot) throw new DomainError('INTERVIEW_SLOT_NOT_FOUND', 'Interview slot does not exist for this batch', 404)
    await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "recruitment_interview_slots" WHERE "id" = ${slot.id}::uuid FOR UPDATE`)
    const sameConfirmedSlot = existingSelection?.status === 'CONFIRMED' && existingSelection.slotId === slot.id
    const confirmedCount = slot.selections.length - (sameConfirmedSlot ? 1 : 0)
    if (!sameConfirmedSlot && !isInterviewSlotSelectable({ ...slot, confirmedCount }, now)) {
      throw new DomainError('INTERVIEW_SLOT_UNAVAILABLE', 'Interview slot is retired, started, or full', 409)
    }
    return slot
  }

  private selectionCreateData(slot: { id: string; version: number; startAt: Date; endAt: Date }, now: Date) {
    return {
      slotId: slot.id,
      status: 'CONFIRMED' as const,
      slotVersionAtSelection: slot.version,
      startAtSnapshot: slot.startAt,
      endAtSnapshot: slot.endAt,
      timezoneSnapshot: 'Asia/Shanghai',
      selectedAt: now,
      version: 1,
    }
  }

  private async saveInterviewSelection(
    tx: Prisma.TransactionClient,
    applicationId: string,
    slot: { id: string; version: number; startAt: Date; endAt: Date },
    now: Date,
    currentVersion: number,
  ) {
    await tx.recruitmentInterviewSelection.upsert({
      where: { applicationId },
      create: { applicationId, ...this.selectionCreateData(slot, now) },
      update: {
        ...this.selectionCreateData(slot, now),
        version: currentVersion + 1,
        invalidatedAt: null,
        invalidationReason: null,
      },
    })
  }

  private toPublicBatch(batch: ApplicationBatchAggregate, now: Date) {
    const effective = getEffectiveRecruitmentBatchStatus(batch, now)
    return {
      id: batch.publicToken,
      name: batch.name,
      startAt: batch.startAt.toISOString(),
      endAt: batch.endAt.toISOString(),
      timezone: batch.timezone,
      effectiveStatus: effective.status,
      effectiveStatusReason: effective.reason,
      openCenters: batch.openCenters
        .filter(({ center }) => center.active)
        .map(({ center }) => ({
          slug: center.slug,
          name: center.name,
        })),
      interviewSlots: batch.interviewSlots.filter(({ status, startAt }) => status === 'ACTIVE' && startAt > now).map((slot) => ({
        id: slot.publicToken,
        startAt: slot.startAt.toISOString(),
        endAt: slot.endAt.toISOString(),
        timezone: 'Asia/Shanghai',
        capacity: slot.capacity,
        remainingCapacity: slot.capacity === null ? null : Math.max(0, slot.capacity - slot.selections.length),
      })),
    }
  }

  private toMyApplication(application: ApplicationAggregate, now: Date) {
    const effective = getEffectiveRecruitmentBatchStatus(application.batch, now)
    return {
      id: application.id,
      batchId: application.batchId,
      contact: application.contact,
      baizeDirection: application.baizeDirection,
      acceptsAdjustment: application.acceptsAdjustment,
      status: application.status,
      version: application.version,
      submittedAt: application.submittedAt.toISOString(),
      withdrawnAt: application.withdrawnAt?.toISOString() ?? null,
      locked: effective.status !== 'open' || !['SUBMITTED', 'WITHDRAWN'].includes(application.status),
      preferences: application.preferences.map(({ rank, center }) => ({
        rank: rankNumbers[rank],
        center: { id: center.id, slug: center.slug, name: center.name },
      })),
      interviewSelection: application.interviewSelection ? {
        id: application.interviewSelection.slot.publicToken,
        status: application.interviewSelection.status,
        startAt: application.interviewSelection.startAtSnapshot.toISOString(),
        endAt: application.interviewSelection.endAtSnapshot.toISOString(),
        timezone: application.interviewSelection.timezoneSnapshot,
      } : null,
    }
  }

  private applicationAuditSnapshot(application: ApplicationAggregate): Prisma.InputJsonValue {
    return {
      id: application.id,
      batchId: application.batchId,
      personId: application.personId,
      contact: application.contact,
      baizeDirection: application.baizeDirection,
      acceptsAdjustment: application.acceptsAdjustment,
      status: application.status,
      version: application.version,
      batchNameSnapshot: application.batchNameSnapshot,
      batchVersionAtSubmission: application.batchVersionAtSubmission,
      applicantProfileSnapshot: application.applicantProfileSnapshot,
      centerConfigurationSnapshot: application.centerConfigurationSnapshot,
      submittedAt: application.submittedAt.toISOString(),
      withdrawnAt: application.withdrawnAt?.toISOString() ?? null,
      preferences: application.preferences.map((preference) => ({
        rank: preference.rank,
        centerId: preference.centerId,
        centerSnapshot: preference.centerSnapshot,
      })),
      interviewSelection: application.interviewSelection ? {
        slotId: application.interviewSelection.slotId,
        status: application.interviewSelection.status,
        startAtSnapshot: application.interviewSelection.startAtSnapshot.toISOString(),
        endAtSnapshot: application.interviewSelection.endAtSnapshot.toISOString(),
        timezoneSnapshot: application.interviewSelection.timezoneSnapshot,
        version: application.interviewSelection.version,
      } : null,
    } as Prisma.InputJsonObject
  }

  private async lockBatchConfiguration(tx: Prisma.TransactionClient): Promise<void> {
    await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(7345702)')
  }

  private async assertLiveOwner(tx: Prisma.TransactionClient, accountId: string): Promise<void> {
    const actor = await tx.account.findUnique({
      where: { id: accountId },
      select: { status: true, adminLevel: true, mustChangePassword: true },
    })
    if (!actor || actor.status !== 'ENABLED' || actor.adminLevel !== 'OWNER' || actor.mustChangePassword) {
      throw new DomainError('OWNER_PERMISSION_REQUIRED', 'Owner permission is required', 403)
    }
  }

  private async readAdminActor(accountId: string) {
    const actor = await this.prisma.account.findUnique({
      where: { id: accountId },
      select: { status: true, adminLevel: true, adminCenterId: true },
    })
    if (!actor || actor.status !== 'ENABLED' || !['ADMIN', 'OWNER'].includes(actor.adminLevel)) {
      throw new DomainError('FORBIDDEN', 'Administrator access is required', 403)
    }
    if (actor.adminLevel === 'ADMIN' && !actor.adminCenterId) {
      throw new DomainError('CENTER_SCOPE_FORBIDDEN', 'Administrator has no recruitment center scope', 403)
    }
    return actor
  }

  private buildRosterQuery(
    actor: { adminLevel: string; adminCenterId: string | null },
    batchId: string,
    query: ListRecruitmentApplicationsDto,
  ) {
    if (actor.adminLevel === 'ADMIN' && !actor.adminCenterId) {
      throw new DomainError('CENTER_SCOPE_FORBIDDEN', 'Administrator has no recruitment center scope', 403)
    }
    const firstChoiceCenterId = actor.adminLevel === 'OWNER'
      ? query.firstChoiceCenterId
      : actor.adminCenterId
    const where: Prisma.RecruitmentApplicationWhereInput = {
      batchId,
      ...(query.status ? { status: query.status } : {}),
      ...(firstChoiceCenterId ? {
        preferences: { some: { rank: 'FIRST', centerId: firstChoiceCenterId } },
      } : {}),
      ...(query.keyword ? {
        person: {
          OR: [
            { name: { contains: query.keyword, mode: 'insensitive' } },
            { studentId: { contains: query.keyword, mode: 'insensitive' } },
          ],
        },
      } : {}),
    }
    const orderBy: Prisma.RecruitmentApplicationOrderByWithRelationInput = {
      submittedAt: query.sort === 'submittedAt.asc' ? 'asc' : 'desc',
    }
    return { where, orderBy }
  }

  private async assertRosterBatch(batchId: string) {
    const batch = await this.prisma.recruitmentBatch.findUnique({
      where: { id: batchId },
      select: { id: true, name: true },
    })
    if (!batch) {
      throw new DomainError('RECRUITMENT_BATCH_NOT_FOUND', 'Recruitment batch does not exist', 404)
    }
    return batch
  }

  private async assertCenters(tx: Prisma.TransactionClient, centerIds: string[]): Promise<void> {
    const centers = await tx.center.findMany({
      where: { id: { in: centerIds } },
      select: { id: true, active: true },
    })
    const byId = new Map(centers.map((center) => [center.id, center]))
    for (const centerId of centerIds) {
      const center = byId.get(centerId)
      if (!center) throw new DomainError('CENTER_NOT_FOUND', 'Center does not exist', 404)
      if (!center.active) throw new DomainError('CENTER_INACTIVE', 'Center is inactive', 422)
    }
  }

  private async assertAccounts(tx: Prisma.TransactionClient, accountIds: string[]): Promise<void> {
    if (accountIds.length === 0) return
    const count = await tx.account.count({ where: { id: { in: accountIds } } })
    if (count !== accountIds.length) {
      throw new DomainError('ACCOUNT_NOT_FOUND', 'Account does not exist', 404)
    }
  }

  private async findBatch(writer: BatchWriter, batchId: string): Promise<BatchAggregate> {
    const batch = await writer.recruitmentBatch.findUnique({
      where: { id: batchId },
      include: batchInclude,
    })
    if (!batch) {
      throw new DomainError('RECRUITMENT_BATCH_NOT_FOUND', 'Recruitment batch does not exist', 404)
    }
    return batch
  }

  private assertMutableBatch(batch: BatchAggregate): void {
    if (batch.lifecycleStatus === 'ARCHIVED') {
      throw new DomainError('BATCH_ARCHIVED_READ_ONLY', 'Archived recruitment batches are read-only', 409)
    }
  }

  private assertVersion(actual: number, expected: number): void {
    if (actual !== expected) {
      throw new DomainError(
        'BATCH_VERSION_CONFLICT',
        'Batch configuration has changed; refresh and retry',
        409,
      )
    }
  }

  private assertValidWindow(startAt: Date, endAt: Date): void {
    if (!Number.isFinite(startAt.getTime()) || !Number.isFinite(endAt.getTime()) || endAt <= startAt) {
      throw new DomainError('BATCH_INVALID_WINDOW', 'Recruitment batch end time must be after its start time', 422)
    }
  }

  private assertRequestId(requestId: string): void {
    if (!requestId.trim()) {
      throw new DomainError('REQUEST_ID_REQUIRED', 'A recruitment batch command requires a request ID', 400)
    }
  }

  private async assertNoProjectedOpenIntervalOverlap(
    tx: Prisma.TransactionClient,
    batchId: string,
    candidate: BatchStatusInput,
    now: Date,
  ): Promise<void> {
    const candidateInterval = this.projectedOpenInterval(candidate, now)
    if (!candidateInterval) return
    const otherBatches = await tx.recruitmentBatch.findMany({ where: { id: { not: batchId } } })
    for (const other of otherBatches) {
      const otherInterval = this.projectedOpenInterval(other, now)
      if (!otherInterval ||
        candidateInterval.start >= otherInterval.end ||
        otherInterval.start >= candidateInterval.end) continue
      if (candidate.manualOverride === 'NONE' && other.manualOverride === 'NONE') {
        throw new DomainError(
          'BATCH_SCHEDULE_OVERLAP',
          'Published recruitment batch schedules cannot overlap',
          409,
        )
      }
      throw new DomainError('BATCH_ALREADY_OPEN', 'Another recruitment batch is already open', 409)
    }
  }

  private projectedOpenInterval(batch: BatchStatusInput, now: Date) {
    if (batch.lifecycleStatus !== 'PUBLISHED' ||
      batch.manualOverride === 'PAUSED' ||
      batch.manualOverride === 'FORCE_CLOSED' ||
      batch.endAt <= now) return undefined
    return {
      start: batch.manualOverride === 'FORCE_OPEN' || batch.startAt < now ? now : batch.startAt,
      end: batch.endAt,
    }
  }

  private nextLifecycleState(batch: BatchAggregate, command: BatchLifecycleCommand, now: Date) {
    const next = {
      lifecycleStatus: batch.lifecycleStatus,
      manualOverride: batch.manualOverride,
      startAt: batch.startAt,
      endAt: batch.endAt,
      publishedAt: batch.publishedAt,
      actualOpenedAt: batch.actualOpenedAt,
      closedAt: batch.closedAt,
      archivedAt: batch.archivedAt,
    }
    switch (command) {
      case 'publish':
        next.lifecycleStatus = 'PUBLISHED'
        next.manualOverride = 'NONE'
        next.publishedAt = now
        if (getEffectiveRecruitmentBatchStatus(next, now).status === 'open') next.actualOpenedAt = now
        return next
      case 'open-now':
        next.manualOverride = 'FORCE_OPEN'
        next.actualOpenedAt ??= now
        return next
      case 'pause':
        next.manualOverride = 'PAUSED'
        return next
      case 'resume':
        next.manualOverride = now < batch.startAt ? 'FORCE_OPEN' : 'NONE'
        next.actualOpenedAt ??= now
        return next
      case 'close':
        next.lifecycleStatus = 'CLOSED'
        next.manualOverride = 'FORCE_CLOSED'
        next.closedAt = now
        return next
      case 'reopen':
        next.lifecycleStatus = 'PUBLISHED'
        next.manualOverride = now < batch.startAt ? 'FORCE_OPEN' : 'NONE'
        next.actualOpenedAt ??= now
        next.closedAt = null
        return next
      case 'archive':
        next.lifecycleStatus = 'ARCHIVED'
        next.manualOverride = 'NONE'
        next.archivedAt = now
        return next
    }
  }

  private async assertArchiveReady(tx: Prisma.TransactionClient, batchId: string): Promise<void> {
    const assessment = await tx.recruitmentAssessmentBatch.findUnique({
      where: { batchId },
      select: { status: true, publishedAt: true },
    })
    if (!assessment || assessment.status !== 'PUBLISHED' || !assessment.publishedAt) {
      throw new DomainError('BATCH_RESULTS_NOT_PUBLISHED', 'Recruitment batch results have not been published', 409)
    }
    const [totalApplications, nonterminalApplications, completedWithoutFinalResult] = await Promise.all([
      tx.recruitmentApplication.count({ where: { batchId } }),
      tx.recruitmentApplication.count({
        where: { batchId, status: { notIn: ['WITHDRAWN', 'COMPLETED'] } },
      }),
      tx.recruitmentApplication.count({
        where: { batchId, status: 'COMPLETED', finalResult: { is: null } },
      }),
    ])
    if (totalApplications === 0 || nonterminalApplications !== 0 || completedWithoutFinalResult !== 0) {
      throw new DomainError('BATCH_ARCHIVE_NOT_READY', 'Recruitment batch is not ready to archive', 409)
    }
  }

  private async scopedApplicationCount(
    writer: BatchWriter,
    actor: { adminLevel: string; adminCenterId: string | null },
    batchId: string,
  ): Promise<number> {
    return writer.recruitmentApplication.count({
      where: {
        batchId,
        ...(actor.adminLevel === 'ADMIN' ? {
          preferences: {
            some: {
              rank: 'FIRST',
              centerId: actor.adminCenterId ?? '__missing-center-scope__',
            },
          },
        } : {}),
      },
    })
  }

  private async scopedApplicationCounts(
    writer: BatchWriter,
    actor: { adminLevel: string; adminCenterId: string | null },
    batchIds: string[],
  ): Promise<Map<string, number>> {
    if (batchIds.length === 0) return new Map()
    const grouped = await writer.recruitmentApplication.groupBy({
      by: ['batchId'],
      where: {
        batchId: { in: batchIds },
        ...(actor.adminLevel === 'ADMIN' ? {
          preferences: {
            some: {
              rank: 'FIRST',
              centerId: actor.adminCenterId ?? '__missing-center-scope__',
            },
          },
        } : {}),
      },
      _count: { _all: true },
    })
    return new Map(grouped.map((row) => [row.batchId, row._count._all]))
  }

  private toAdminBatch(batch: BatchAggregate, applicationCount: number, now: Date) {
    const effective = getEffectiveRecruitmentBatchStatus(batch, now)
    return {
      id: batch.id,
      name: batch.name,
      startAt: batch.startAt.toISOString(),
      endAt: batch.endAt.toISOString(),
      timezone: batch.timezone,
      lifecycleStatus: batch.lifecycleStatus,
      manualOverride: batch.manualOverride,
      version: batch.version,
      publishedAt: batch.publishedAt?.toISOString() ?? null,
      actualOpenedAt: batch.actualOpenedAt?.toISOString() ?? null,
      closedAt: batch.closedAt?.toISOString() ?? null,
      archivedAt: batch.archivedAt?.toISOString() ?? null,
      createdAt: batch.createdAt.toISOString(),
      updatedAt: batch.updatedAt.toISOString(),
      effectiveStatus: effective.status,
      effectiveStatusReason: effective.reason,
      applicationCount,
      openCenters: batch.openCenters.map(({ center }) => ({
        id: center.id,
        slug: center.slug,
        name: center.name,
        active: center.active,
      })),
      responsibleAccounts: batch.responsibleAccounts.map(({ account }) => account),
      interviewSlots: batch.interviewSlots.map((slot) => ({
        id: slot.publicToken,
        startAt: slot.startAt.toISOString(),
        endAt: slot.endAt.toISOString(),
        capacity: slot.capacity,
        status: slot.status,
        version: slot.version,
        confirmedCount: slot.selections.length,
      })),
    }
  }

  private toAdminApplication(application: AdminApplicationAggregate) {
    const applicant = this.jsonObject(application.applicantProfileSnapshot)
    const original = application.roundResults[0]
    return {
      ...(original ? { originalRoundResult: { round: original.round, outcome: original.outcome, internalNote: original.internalNote, createdAt: original.createdAt.toISOString() } } : {}),
      id: application.id,
      batchId: application.batchId,
      contact: application.contact,
      baizeDirection: application.baizeDirection,
      acceptsAdjustment: application.acceptsAdjustment,
      status: application.status,
      version: application.version,
      batchNameSnapshot: application.batchNameSnapshot,
      batchVersionAtSubmission: application.batchVersionAtSubmission,
      applicantProfileSnapshot: {
        name: this.jsonString(applicant.name),
        studentId: this.jsonString(applicant.studentId),
        grade: this.jsonString(applicant.grade),
        className: this.jsonString(applicant.className),
        contact: this.jsonString(applicant.contact) || application.contact,
      },
      submittedAt: application.submittedAt.toISOString(),
      withdrawnAt: application.withdrawnAt?.toISOString() ?? null,
      preferences: application.preferences.map((preference) => {
        const snapshot = this.jsonObject(preference.centerSnapshot)
        return {
          rank: rankNumbers[preference.rank],
          center: {
            id: this.jsonString(snapshot.centerId) || this.jsonString(snapshot.id) || preference.centerId,
            slug: this.jsonString(snapshot.slug) || preference.center.slug,
            name: this.jsonString(snapshot.name) || preference.center.name,
          },
        }
      }),
      interviewSelection: application.interviewSelection ? {
        id: application.interviewSelection.slot.publicToken,
        status: application.interviewSelection.status,
        startAt: application.interviewSelection.startAtSnapshot.toISOString(),
        endAt: application.interviewSelection.endAtSnapshot.toISOString(),
        timezone: application.interviewSelection.timezoneSnapshot,
      } : null,
    }
  }

  private jsonObject(value: Prisma.JsonValue): Prisma.JsonObject {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? value as Prisma.JsonObject
      : {}
  }

  private jsonString(value: Prisma.JsonValue | undefined): string {
    return typeof value === 'string' ? value : ''
  }

  private auditSnapshot(batch: BatchAggregate): Prisma.InputJsonValue {
    return {
      id: batch.id,
      name: batch.name,
      startAt: batch.startAt.toISOString(),
      endAt: batch.endAt.toISOString(),
      timezone: batch.timezone,
      lifecycleStatus: batch.lifecycleStatus,
      manualOverride: batch.manualOverride,
      version: batch.version,
      openCenterIds: batch.openCenters.map(({ centerId }) => centerId),
      responsibleAccountIds: batch.responsibleAccounts.map(({ accountId }) => accountId),
    }
  }

  private toBatchPersistenceError(error: unknown): DomainError | undefined {
    const message = error instanceof Error ? error.message : String(error)
    if (message.includes('recruitment_batches_published_windows_do_not_overlap') || message.includes('23P01')) {
      return new DomainError('BATCH_SCHEDULE_OVERLAP', 'Published recruitment batch schedules cannot overlap', 409)
    }
    return undefined
  }

  private toApplicationPersistenceError(error: unknown): DomainError | undefined {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return new DomainError(
        'APPLICATION_ALREADY_EXISTS',
        'An application already exists for this batch',
        409,
      )
    }
    return undefined
  }
}

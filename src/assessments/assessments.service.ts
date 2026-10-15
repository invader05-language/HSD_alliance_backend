import { Injectable } from '@nestjs/common'
import { PrismaService } from '../prisma/prisma.service'
import { DomainError } from '../common/errors/domain-error'
import { AuditService } from '../audit/audit.service'
import { getEffectiveRecruitmentBatchStatus } from '../recruitment/recruitment-status'
import { BAIZE_CENTER_SLUG } from '../recruitment/recruitment.constants'
import type { Prisma } from '@prisma/client'
import type { RecordRoundResultDto } from './dto/record-round-result.dto'
import type { AdvanceAssessmentDto } from './dto/advance-assessment.dto'
import type { CreateAdjustmentProposalDto } from './dto/create-adjustment-proposal.dto'
import type { DecideAdjustmentDto } from './dto/decide-adjustment.dto'
import type { PublishAssessmentDto } from './dto/publish-assessment.dto'
import { RoundPublicationService } from './round-publication.service'
import { assessmentPath, transferWindowBlockReason } from './assessment-path'
import type { CreateAssessmentTransferDto } from './dto/create-assessment-transfer.dto'

const activeApplicationStatuses = ['SUBMITTED', 'PROCESSING', 'COMPLETED'] as const

@Injectable()
export class AssessmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly rounds: RoundPublicationService,
  ) {}

  async listCandidates(accountId: string, batchId: string) {
    const now = new Date()
    const actor = await this.prisma.account.findUnique({
      where: { id: accountId },
      select: { status: true, adminLevel: true, adminCenterId: true },
    })
    if (!actor || actor.status !== 'ENABLED' || !['ADMIN', 'OWNER'].includes(actor.adminLevel)) {
      throw new DomainError('FORBIDDEN', 'Administrator access is required', 403)
    }
    if (actor.adminLevel === 'ADMIN' && !actor.adminCenterId) {
      throw new DomainError('ADMIN_CENTER_SCOPE_REQUIRED', 'Administrator center scope is required', 403)
    }
    const batch = await this.prisma.recruitmentBatch.findUnique({
      where: { id: batchId },
      select: {
        id: true,
        name: true,
        lifecycleStatus: true,
        manualOverride: true,
        startAt: true,
        endAt: true,
        assessment: { select: { currentRound: true, status: true, version: true, publishedAt: true } },
        roundPublications: { where: { round: 1 }, select: { id: true } },
      },
    })
    if (!batch) throw new DomainError('RECRUITMENT_BATCH_NOT_FOUND', 'Recruitment batch does not exist', 404)

    const applications = await this.prisma.recruitmentApplication.findMany({
      where: {
        batchId,
        status: { in: [...activeApplicationStatuses] },
        ...(actor.adminLevel === 'ADMIN'
          ? { OR: [
              { assessmentTransfer: { is: { toCenterId: actor.adminCenterId! } } },
              { assessmentTransfer: { is: null }, preferences: { some: { rank: 'FIRST', centerId: actor.adminCenterId! } } },
            ] }
          : {}),
      },
      include: {
        person: { select: { id: true, name: true, studentId: true, grade: true, className: true } },
        preferences: { include: { center: true }, orderBy: { rank: 'asc' } },
        roundResults: { orderBy: { round: 'asc' } },
        adjustmentProposal: { include: { targetCenter: true } },
        adjustmentDecision: { include: { targetCenter: true } },
        finalResult: { include: { finalCenter: true } },
        interviewSelection: { select: { status: true } },
        assessmentTransfer: { include: { fromCenter: true, toCenter: true } },
      },
      orderBy: { submittedAt: 'asc' },
    })

    const currentRound = batch.assessment?.currentRound ?? 1
    const assessmentStatus = batch.assessment?.status ?? 'ASSESSING'
    let pending = 0
    let adjustmentPending = 0
    for (const application of applications) {
      const firstChoice = application.preferences.find(({ rank }) => rank === 'FIRST')
      if (!firstChoice) continue
      const path = assessmentPath(application)
      if (path.applies(currentRound) && !path.priorFailed(currentRound) && !path.priorPassed(currentRound)) {
        pending += 1
        continue
      }
      if (path.failed) {
        if (application.acceptsAdjustment && !application.adjustmentDecision) {
          adjustmentPending += 1
        }
        continue
      }
      if (path.applies(currentRound) && (!path.result(currentRound) || !path.priorPassed(currentRound))) {
        pending += 1
      }
    }

    const lifecycleStatus = getEffectiveRecruitmentBatchStatus(batch, now).status
    const advanceBlocker = lifecycleStatus !== 'closed'
      ? { code: 'ASSESSMENT_BATCH_NOT_CLOSED', count: 0 }
      : assessmentStatus !== 'ASSESSING'
        ? { code: 'ASSESSMENT_NOT_EDITABLE', count: 0 }
        : !batch.assessment
          ? { code: 'ASSESSMENT_ROUND_INCOMPLETE', count: pending }
        : pending > 0
          ? { code: 'ASSESSMENT_ROUND_INCOMPLETE', count: pending }
          : adjustmentPending > 0
            ? { code: 'ASSESSMENT_ADJUSTMENT_PENDING', count: adjustmentPending }
            : null
    const nextAction = lifecycleStatus === 'draft'
      ? 'PUBLISH_BATCH'
      : lifecycleStatus === 'upcoming'
        ? 'OPEN_BATCH'
        : ['open', 'paused'].includes(lifecycleStatus)
          ? 'CLOSE_BATCH'
          : lifecycleStatus === 'archived'
            ? 'NONE'
            : !batch.assessment
              ? 'RECORD_CURRENT_ROUND_RESULTS'
      : assessmentStatus === 'READY_TO_PUBLISH' ? 'PUBLISH_RESULTS'
        : assessmentStatus === 'PUBLISHED' ? 'NONE'
          : pending > 0 ? 'RECORD_CURRENT_ROUND_RESULTS'
            : adjustmentPending > 0 ? 'DECIDE_ADJUSTMENTS'
              : 'ADVANCE_ROUND'

    return {
      capabilities: { assessmentTransfers: true },
      batch: { id: batch.id, name: batch.name, lifecycleStatus },
      currentRound,
      status: assessmentStatus,
      version: batch.assessment?.version ?? 1,
      publishedAt: batch.assessment?.publishedAt?.toISOString() ?? null,
      pending,
      adjustmentPending,
      canAdvance: advanceBlocker === null,
      advanceBlocker,
      nextAction,
      items: applications.map((application) => ({
        applicationId: application.id,
        person: application.person,
        acceptsAdjustment: application.acceptsAdjustment,
        baizeDirection: application.baizeDirection,
        assessmentCenter: this.safeCenter(assessmentPath(application).center),
        entryRound: assessmentPath(application).entryRound,
        transfer: application.assessmentTransfer ? this.safeTransfer(application.assessmentTransfer) : null,
        transferEligibility: this.transferEligibility(application, actor.adminLevel, transferWindowBlockReason(lifecycleStatus, batch.assessment, batch.roundPublications.length > 0)),
        preferences: application.preferences.map((preference) => ({
          rank: preference.rank,
          center: {
            id: preference.center.id,
            slug: preference.center.slug,
            name: preference.center.name,
          },
        })),
        roundResults: application.roundResults.map((result) => ({
          round: result.round,
          outcome: result.outcome,
          internalNote: result.internalNote,
          createdAt: result.createdAt.toISOString(),
        })),
        adjustmentProposal: application.adjustmentProposal
          ? {
              targetCenter: this.safeCenter(application.adjustmentProposal.targetCenter),
              createdAt: application.adjustmentProposal.createdAt.toISOString(),
            }
          : null,
        adjustmentDecision: application.adjustmentDecision
          ? {
              decision: application.adjustmentDecision.decision,
              targetCenter: application.adjustmentDecision.targetCenter
                ? this.safeCenter(application.adjustmentDecision.targetCenter)
                : null,
              createdAt: application.adjustmentDecision.createdAt.toISOString(),
            }
          : null,
        finalResult: application.finalResult
          ? {
              decision: application.finalResult.decision,
              finalCenter: application.finalResult.finalCenter
                ? this.safeCenter(application.finalResult.finalCenter)
                : null,
              publishedAt: application.finalResult.publishedAt.toISOString(),
            }
          : null,
      })),
    }
  }

  async listAdjustmentTargets(accountId: string, batchId: string, includeAssessmentTransfers = false) {
    const actor = await this.prisma.account.findUnique({
      where: { id: accountId },
      select: { status: true, adminLevel: true, adminCenterId: true },
    })
    if (!actor || actor.status !== 'ENABLED' || !['ADMIN', 'OWNER'].includes(actor.adminLevel)) {
      throw new DomainError('FORBIDDEN', 'Administrator access is required', 403)
    }
    if (actor.adminLevel === 'ADMIN' && !actor.adminCenterId) {
      throw new DomainError('ADMIN_CENTER_SCOPE_REQUIRED', 'Administrator center scope is required', 403)
    }
    const batch = await this.prisma.recruitmentBatch.findUnique({
      where: { id: batchId },
      include: { assessment: true, roundPublications: { where: { round: 1 }, select: { id: true } } },
    })
    if (!batch) throw new DomainError('RECRUITMENT_BATCH_NOT_FOUND', 'Recruitment batch does not exist', 404)
    const centers = await this.prisma.center.findMany({
      where: { active: true, ...(includeAssessmentTransfers ? {} : { slug: { not: BAIZE_CENTER_SLUG } }) },
      select: { id: true, slug: true, name: true },
      orderBy: [{ slug: 'asc' }, { id: 'asc' }],
    })
    if (!includeAssessmentTransfers) return { items: centers }
    const blockReason = actor.adminLevel !== 'OWNER' ? 'OWNER_PERMISSION_REQUIRED'
      : transferWindowBlockReason(getEffectiveRecruitmentBatchStatus(batch, new Date()).status, batch.assessment, batch.roundPublications.length > 0)
    return { capabilities: { assessmentTransfers: true }, items: centers.map(c => c.slug === BAIZE_CENTER_SLUG
      ? { ...c, action: 'TRANSFER_TO_ASSESSMENT', available: !blockReason, blockReason }
      : c) }
  }

  async createAssessmentTransfer(actor: { id: string; requestId: string }, batchId: string, applicationId: string, input: CreateAssessmentTransferDto, now: Date) {
    if (!actor.requestId.trim()) throw new DomainError('REQUEST_ID_REQUIRED', 'Request ID is required', 400)
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM recruitment_batches WHERE id = ${batchId}::uuid FOR UPDATE`
      await this.assertLiveOwner(tx, actor.id)
      const batch = await tx.recruitmentBatch.findUnique({ where: { id: batchId }, include: { assessment: true, roundPublications: { where: { round: 1 }, select: { id: true } } } })
      if (!batch) throw new DomainError('RECRUITMENT_BATCH_NOT_FOUND', 'Recruitment batch does not exist', 404)
      const window = transferWindowBlockReason(getEffectiveRecruitmentBatchStatus(batch, now).status, batch.assessment, batch.roundPublications.length > 0)
      if (window || input.expectedCurrentRound !== 1) throw new DomainError('ASSESSMENT_TRANSFER_WINDOW_CLOSED', 'Transfer requires unpublished global round one in an editable batch', 409)
      const application = await tx.recruitmentApplication.findFirst({
        where: { id: applicationId, batchId, status: { in: [...activeApplicationStatuses] } },
        include: { preferences: { include: { center: true } }, roundResults: true, assessmentTransfer: { include: { fromCenter: true, toCenter: true } }, adjustmentDecision: true, finalResult: true, interviewSelection: true },
      })
      if (!application) throw new DomainError('ASSESSMENT_CANDIDATE_NOT_FOUND', 'Assessment candidate does not exist', 404)
      if (application.assessmentTransfer) throw new DomainError('ASSESSMENT_TRANSFER_ALREADY_EXISTS', 'Assessment transfers are immutable and cannot be repeated', 409)
      this.assertInterviewSelectionConfirmed(application.interviewSelection?.status)
      const eligibility = this.transferEligibility(application, 'OWNER', null)
      if (!eligibility.available) throw new DomainError(eligibility.blockReason!, 'Candidate requires a non-Baize FIRST preference, original round-one failure, consent and no final decision', application.adjustmentDecision || application.finalResult ? 409 : 422)
      const target = await tx.center.findUnique({ where: { id: input.targetCenterId } })
      if (!target?.active || target.slug !== BAIZE_CENTER_SLUG) throw new DomainError('ASSESSMENT_TRANSFER_TARGET_INVALID', 'Assessment transfer target must be active Baize', 422)
      const path = assessmentPath(application)
      const source = application.roundResults.find(r => r.round === 1 && r.outcome === 'FAILED')!
      const transfer = await tx.recruitmentAssessmentTransfer.create({ data: {
        batchId, applicationId, fromCenterId: path.originalCenter.id, toCenterId: target.id, sourceRoundResultId: source.id,
        entryRound: 2, baizeDirection: input.baizeDirection, confirmedByAccountId: actor.id,
      }, include: { fromCenter: true, toCenter: true } })
      const state = await tx.recruitmentAssessmentBatch.update({ where: { batchId }, data: { version: { increment: 1 } } })
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'recruitment.assessment.transferred', targetType: 'RecruitmentApplication', targetId: applicationId,
        after: { transferId: transfer.id, fromCenterId: transfer.fromCenterId, toCenterId: transfer.toCenterId, sourceRoundResultId: source.id, entryRound: 2, baizeDirection: transfer.baizeDirection }, requestId: actor.requestId })
      return { version: state.version, transfer: this.safeTransfer(transfer) }
    }, { timeout: 15_000 })
  }

  async recordRoundResult(
    actor: { id: string; requestId: string },
    batchId: string,
    applicationId: string,
    input: RecordRoundResultDto,
    now: Date,
  ) {
    if (!actor.requestId.trim()) throw new DomainError('REQUEST_ID_REQUIRED', 'Request ID is required', 400)
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM recruitment_batches WHERE id = ${batchId}::uuid FOR UPDATE`
      const liveActor = await this.readMutationActor(tx, actor.id)
      const batch = await tx.recruitmentBatch.findUnique({ where: { id: batchId } })
      if (!batch) throw new DomainError('RECRUITMENT_BATCH_NOT_FOUND', 'Recruitment batch does not exist', 404)
      const effectiveStatus = getEffectiveRecruitmentBatchStatus(batch, now).status
      if (!['open', 'paused', 'closed'].includes(effectiveStatus)) {
        throw new DomainError('ASSESSMENT_RESULT_ENTRY_NOT_ALLOWED', 'Round results require an open, paused or closed batch', 409)
      }

      let state = await tx.recruitmentAssessmentBatch.findUnique({ where: { batchId } })
      if (!state) state = await tx.recruitmentAssessmentBatch.create({ data: { batchId } })
      if (state.status !== 'ASSESSING') {
        throw new DomainError('ASSESSMENT_NOT_EDITABLE', 'Assessment results are no longer editable', 409)
      }
      if (await tx.recruitmentRoundPublication.findUnique({ where: { batchId_round: { batchId, round: input.round } } })) {
        throw new DomainError('ASSESSMENT_ROUND_ALREADY_PUBLISHED', 'Published round results are immutable', 409)
      }
      const application = await tx.recruitmentApplication.findFirst({
        where: { id: applicationId, batchId, status: { in: [...activeApplicationStatuses] } },
        include: {
          preferences: { include: { center: true }, orderBy: { rank: 'asc' } },
          roundResults: { orderBy: { round: 'asc' } },
          interviewSelection: { select: { status: true } },
          assessmentTransfer: { include: { toCenter: true } },
        },
      })
      if (!application) throw new DomainError('ASSESSMENT_CANDIDATE_NOT_FOUND', 'Assessment candidate does not exist', 404)
      this.assertInterviewSelectionConfirmed(application.interviewSelection?.status)
      const firstChoice = application.preferences.find(({ rank }) => rank === 'FIRST')
      if (!firstChoice) throw new DomainError('ASSESSMENT_FIRST_PREFERENCE_REQUIRED', 'First preference is required', 422)
      const path = assessmentPath(application)
      if (liveActor.adminLevel === 'ADMIN' && liveActor.adminCenterId !== path.center.id) {
        throw new DomainError('ASSESSMENT_CENTER_SCOPE_FORBIDDEN', 'Candidate is outside administrator center scope', 403)
      }
      if (input.round !== state.currentRound) {
        throw new DomainError('ASSESSMENT_ROUND_NOT_CURRENT', 'Only the current assessment round can be recorded', 409)
      }
      if (!path.applies(input.round)) {
        throw new DomainError('ASSESSMENT_ROUND_NOT_APPLICABLE', 'Round does not apply to the first-choice center', 422)
      }
      if (application.roundResults.some(({ round }) => round === input.round)) {
        throw new DomainError('ROUND_RESULT_ALREADY_RECORDED', 'Round results are immutable', 409)
      }
      if (!path.priorPassed(input.round)) {
        throw new DomainError('ASSESSMENT_PREVIOUS_ROUND_NOT_PASSED', 'Previous rounds must be passed', 409)
      }

      const result = await tx.recruitmentRoundResult.create({
        data: {
          batchId,
          applicationId,
          round: input.round,
          outcome: input.outcome,
          internalNote: input.internalNote?.trim() || null,
          enteredByAccountId: actor.id,
        },
      })
      await tx.recruitmentApplication.update({
        where: { id: applicationId },
        data: { status: 'PROCESSING', processingAt: application.processingAt ?? now },
      })
      state = await tx.recruitmentAssessmentBatch.update({
        where: { batchId },
        data: { version: { increment: 1 } },
      })
      await this.audit.record(tx, {
        actorAccountId: actor.id,
        actorType: 'ACCOUNT',
        action: 'recruitment.assessment.round-recorded',
        targetType: 'RecruitmentApplication',
        targetId: applicationId,
        after: { round: result.round, outcome: result.outcome },
        requestId: actor.requestId,
      })
      return {
        version: state.version,
        result: {
          round: result.round,
          outcome: result.outcome,
          internalNote: result.internalNote,
          createdAt: result.createdAt.toISOString(),
        },
      }
    }, { timeout: 15_000 })
  }

  async advanceRound(
    actor: { id: string; requestId: string },
    batchId: string,
    input: AdvanceAssessmentDto,
    now: Date,
  ) {
    if (!actor.requestId.trim()) throw new DomainError('REQUEST_ID_REQUIRED', 'Request ID is required', 400)
    if (!input.confirmed) throw new DomainError('CONFIRMATION_REQUIRED', 'Round advancement requires confirmation', 422)
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM recruitment_batches WHERE id = ${batchId}::uuid FOR UPDATE`
      await this.assertLiveOwner(tx, actor.id)
      const batch = await tx.recruitmentBatch.findUnique({ where: { id: batchId } })
      if (!batch) throw new DomainError('RECRUITMENT_BATCH_NOT_FOUND', 'Recruitment batch does not exist', 404)
      if (getEffectiveRecruitmentBatchStatus(batch, now).status !== 'closed') {
        throw new DomainError('ASSESSMENT_BATCH_NOT_CLOSED', 'Only a closed batch can advance assessment rounds', 409)
      }
      const state = await tx.recruitmentAssessmentBatch.findUnique({ where: { batchId } })
      if (!state) throw new DomainError('ASSESSMENT_ROUND_INCOMPLETE', 'Current assessment round is incomplete', 409)
      this.assertAssessmentVersion(state.version, input.expectedVersion)
      if (state.status !== 'ASSESSING') {
        throw new DomainError('ASSESSMENT_NOT_EDITABLE', 'Assessment phase cannot advance', 409)
      }

      const applications = await tx.recruitmentApplication.findMany({
        where: { batchId, status: { in: [...activeApplicationStatuses] } },
        include: {
          preferences: { include: { center: true }, orderBy: { rank: 'asc' } },
          roundResults: { orderBy: { round: 'asc' } },
          adjustmentDecision: true,
          assessmentTransfer: { include: { toCenter: true } },
        },
      })
      let hasNextRoundCandidate = false
      for (const application of applications) {
        const firstChoice = application.preferences.find(({ rank }) => rank === 'FIRST')
        if (!firstChoice) throw new DomainError('ASSESSMENT_FIRST_PREFERENCE_REQUIRED', 'First preference is required', 422)
        const path = assessmentPath(application)
        if (path.failed) {
          if (application.acceptsAdjustment && !application.adjustmentDecision) {
            throw new DomainError('ASSESSMENT_ROUND_INCOMPLETE', 'Adjustment decision is still pending', 409)
          }
          continue
        }
        if (path.transfer && state.currentRound === 1) { hasNextRoundCandidate = true; continue }
        if (!path.applies(state.currentRound)) continue
        if (!path.priorPassed(state.currentRound)) throw new DomainError('ASSESSMENT_PREVIOUS_ROUND_NOT_PASSED', 'Required previous rounds must be passed', 409)
        const current = application.roundResults.find(({ round }) => round === state.currentRound)
        if (!current) throw new DomainError('ASSESSMENT_ROUND_INCOMPLETE', 'Current assessment round is incomplete', 409)
        if (current.outcome === 'PASSED' && state.currentRound < path.rounds[path.rounds.length - 1]) hasNextRoundCandidate = true
      }

      await this.rounds.assertRequiredGroupCodes(tx, batchId, state.currentRound)
      await this.rounds.publishCompletedRounds(tx, actor, batchId, state.currentRound, state.version, input.previewFingerprint)
      const next = await tx.recruitmentAssessmentBatch.update({
        where: { batchId },
        data: hasNextRoundCandidate
          ? { currentRound: state.currentRound + 1, version: { increment: 1 } }
          : { status: 'READY_TO_PUBLISH', version: { increment: 1 } },
      })
      await this.audit.record(tx, {
        actorAccountId: actor.id,
        actorType: 'ACCOUNT',
        action: 'recruitment.assessment.round-advanced',
        targetType: 'RecruitmentAssessmentBatch',
        targetId: batchId,
        before: { currentRound: state.currentRound, status: state.status, version: state.version },
        after: { currentRound: next.currentRound, status: next.status, version: next.version },
        reason: input.reason?.trim() || undefined,
        requestId: actor.requestId,
      })
      return {
        currentRound: next.currentRound,
        status: next.status,
        version: next.version,
        publishedAt: next.publishedAt?.toISOString() ?? null,
      }
    }, { timeout: 15_000 })
  }

  async proposeAdjustment(
    actor: { id: string; requestId: string },
    batchId: string,
    applicationId: string,
    input: CreateAdjustmentProposalDto,
    now: Date,
  ) {
    if (!actor.requestId.trim()) throw new DomainError('REQUEST_ID_REQUIRED', 'Request ID is required', 400)
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM recruitment_batches WHERE id = ${batchId}::uuid FOR UPDATE`
      const liveActor = await this.readMutationActor(tx, actor.id)
      const batch = await tx.recruitmentBatch.findUnique({ where: { id: batchId } })
      if (!batch) throw new DomainError('RECRUITMENT_BATCH_NOT_FOUND', 'Recruitment batch does not exist', 404)
      const effectiveStatus = getEffectiveRecruitmentBatchStatus(batch, now).status
      if (!['open', 'paused', 'closed'].includes(effectiveStatus)) {
        throw new DomainError('ASSESSMENT_RESULT_ENTRY_NOT_ALLOWED', 'Adjustment proposals require an open, paused or closed batch', 409)
      }
      const state = await tx.recruitmentAssessmentBatch.findUnique({ where: { batchId } })
      if (!state || state.status !== 'ASSESSING') {
        throw new DomainError('ASSESSMENT_NOT_EDITABLE', 'Assessment results are no longer editable', 409)
      }
      const application = await tx.recruitmentApplication.findFirst({
        where: { id: applicationId, batchId, status: { in: [...activeApplicationStatuses] } },
        include: {
          preferences: { include: { center: true }, orderBy: { rank: 'asc' } },
          roundResults: true,
          adjustmentProposal: true,
          assessmentTransfer: { include: { toCenter: true } },
          interviewSelection: { select: { status: true } },
        },
      })
      if (!application) throw new DomainError('ASSESSMENT_CANDIDATE_NOT_FOUND', 'Assessment candidate does not exist', 404)
      this.assertInterviewSelectionConfirmed(application.interviewSelection?.status)
      const firstChoice = application.preferences.find(({ rank }) => rank === 'FIRST')
      if (!firstChoice) throw new DomainError('ASSESSMENT_FIRST_PREFERENCE_REQUIRED', 'First preference is required', 422)
      const path = assessmentPath(application)
      if (liveActor.adminLevel === 'ADMIN' && liveActor.adminCenterId !== path.center.id) {
        throw new DomainError('ASSESSMENT_CENTER_SCOPE_FORBIDDEN', 'Candidate is outside administrator center scope', 403)
      }
      if (!application.acceptsAdjustment || !path.failed) {
        throw new DomainError('ADJUSTMENT_NOT_ALLOWED', 'Candidate is not eligible for adjustment', 422)
      }
      if (application.adjustmentProposal) {
        throw new DomainError('ADJUSTMENT_PROPOSAL_ALREADY_EXISTS', 'Adjustment proposals are immutable', 409)
      }
      const targetCenter = await this.readAdjustmentTarget(tx, input.targetCenterId)
      const proposal = await tx.recruitmentAdjustmentProposal.create({
        data: {
          batchId,
          applicationId,
          targetCenterId: targetCenter.id,
          suggestedByAccountId: actor.id,
        },
      })
      const next = await tx.recruitmentAssessmentBatch.update({
        where: { batchId },
        data: { version: { increment: 1 } },
      })
      await this.audit.record(tx, {
        actorAccountId: actor.id,
        actorType: 'ACCOUNT',
        action: 'recruitment.assessment.adjustment-proposed',
        targetType: 'RecruitmentApplication',
        targetId: applicationId,
        after: { targetCenterId: targetCenter.id },
        requestId: actor.requestId,
      })
      return {
        version: next.version,
        proposal: {
          targetCenter: { id: targetCenter.id, slug: targetCenter.slug, name: targetCenter.name },
          createdAt: proposal.createdAt.toISOString(),
        },
      }
    }, { timeout: 15_000 })
  }

  async decideAdjustment(
    actor: { id: string; requestId: string },
    batchId: string,
    applicationId: string,
    input: DecideAdjustmentDto,
    now: Date,
  ) {
    if (!actor.requestId.trim()) throw new DomainError('REQUEST_ID_REQUIRED', 'Request ID is required', 400)
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM recruitment_batches WHERE id = ${batchId}::uuid FOR UPDATE`
      await this.assertLiveOwner(tx, actor.id)
      const batch = await tx.recruitmentBatch.findUnique({ where: { id: batchId } })
      if (!batch) throw new DomainError('RECRUITMENT_BATCH_NOT_FOUND', 'Recruitment batch does not exist', 404)
      const effectiveStatus = getEffectiveRecruitmentBatchStatus(batch, now).status
      if (!['open', 'paused', 'closed'].includes(effectiveStatus)) {
        throw new DomainError('ASSESSMENT_RESULT_ENTRY_NOT_ALLOWED', 'Adjustment decisions require an open, paused or closed batch', 409)
      }
      const state = await tx.recruitmentAssessmentBatch.findUnique({ where: { batchId } })
      if (!state || state.status !== 'ASSESSING') {
        throw new DomainError('ASSESSMENT_NOT_EDITABLE', 'Assessment results are no longer editable', 409)
      }
      const application = await tx.recruitmentApplication.findFirst({
        where: { id: applicationId, batchId, status: { in: [...activeApplicationStatuses] } },
        include: { preferences: { include: { center: true } }, assessmentTransfer: { include: { toCenter: true } }, roundResults: true, adjustmentProposal: true, adjustmentDecision: true, interviewSelection: { select: { status: true } } },
      })
      if (!application) throw new DomainError('ASSESSMENT_CANDIDATE_NOT_FOUND', 'Assessment candidate does not exist', 404)
      this.assertInterviewSelectionConfirmed(application.interviewSelection?.status)
      if (!application.acceptsAdjustment
        || !assessmentPath(application).failed) {
        throw new DomainError('ADJUSTMENT_NOT_ALLOWED', 'Candidate is not eligible for a final adjustment decision', 422)
      }
      if (application.adjustmentDecision) {
        throw new DomainError('ADJUSTMENT_DECISION_ALREADY_EXISTS', 'Adjustment decisions are immutable', 409)
      }
      if (input.decision === 'ADMITTED' && !input.targetCenterId) {
        throw new DomainError('ADJUSTMENT_TARGET_REQUIRED', 'Adjusted admission requires a target center', 422)
      }
      if (input.decision === 'NOT_ADMITTED' && input.targetCenterId) {
        throw new DomainError('ADJUSTMENT_TARGET_NOT_ALLOWED', 'Elimination cannot include a target center', 422)
      }
      const targetCenter = input.targetCenterId
        ? await this.readAdjustmentTarget(tx, input.targetCenterId)
        : null
      const decision = await tx.recruitmentAdjustmentDecision.create({
        data: {
          batchId,
          applicationId,
          decision: input.decision,
          targetCenterId: targetCenter?.id ?? null,
          decidedByAccountId: actor.id,
        },
      })
      const next = await tx.recruitmentAssessmentBatch.update({
        where: { batchId },
        data: { version: { increment: 1 } },
      })
      await this.audit.record(tx, {
        actorAccountId: actor.id,
        actorType: 'ACCOUNT',
        action: 'recruitment.assessment.adjustment-decided',
        targetType: 'RecruitmentApplication',
        targetId: applicationId,
        after: { decision: decision.decision, targetCenterId: decision.targetCenterId },
        requestId: actor.requestId,
      })
      return {
        version: next.version,
        decision: {
          decision: decision.decision,
          targetCenter: targetCenter
            ? { id: targetCenter.id, slug: targetCenter.slug, name: targetCenter.name }
            : null,
          createdAt: decision.createdAt.toISOString(),
        },
      }
    }, { timeout: 15_000 })
  }

  async publish(
    actor: { id: string; requestId: string },
    batchId: string,
    input: PublishAssessmentDto,
    now: Date,
  ) {
    if (!actor.requestId.trim()) throw new DomainError('REQUEST_ID_REQUIRED', 'Request ID is required', 400)
    if (!input.confirmed) throw new DomainError('CONFIRMATION_REQUIRED', 'Result publication requires confirmation', 422)
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM recruitment_batches WHERE id = ${batchId}::uuid FOR UPDATE`
      await this.assertLiveOwner(tx, actor.id)
      const batch = await tx.recruitmentBatch.findUnique({ where: { id: batchId } })
      if (!batch) throw new DomainError('RECRUITMENT_BATCH_NOT_FOUND', 'Recruitment batch does not exist', 404)
      const state = await tx.recruitmentAssessmentBatch.findUnique({ where: { batchId } })
      if (!state) throw new DomainError('ASSESSMENT_NOT_READY', 'Assessment is not ready to publish', 409)
      if (state.status === 'PUBLISHED') {
        const total = await tx.recruitmentFinalResult.count({ where: { batchId } })
        const admitted = await tx.recruitmentFinalResult.count({ where: { batchId, decision: 'ADMITTED' } })
        return { currentRound: state.currentRound, status: state.status, version: state.version, publishedAt: state.publishedAt?.toISOString() ?? null, summary: { admitted, notAdmitted: total - admitted, total } }
      }
      if (getEffectiveRecruitmentBatchStatus(batch, now).status !== 'closed') {
        throw new DomainError('ASSESSMENT_BATCH_NOT_CLOSED', 'Only a closed batch can publish results', 409)
      }
      this.assertAssessmentVersion(state.version, input.expectedVersion)
      if (state.status !== 'READY_TO_PUBLISH') {
        throw new DomainError('ASSESSMENT_NOT_READY', 'Assessment is not ready to publish', 409)
      }
      if (await tx.recruitmentFinalResult.count({ where: { batchId } })) {
        throw new DomainError('ASSESSMENT_ALREADY_PUBLISHED', 'Assessment results are already published', 409)
      }
      await this.rounds.publishCompletedRounds(tx, actor, batchId, state.currentRound, state.version)
      const applications = await tx.recruitmentApplication.findMany({
        where: { batchId, status: { in: [...activeApplicationStatuses] } },
        include: {
          preferences: { include: { center: true }, orderBy: { rank: 'asc' } },
          roundResults: { orderBy: { round: 'asc' } },
          adjustmentDecision: { include: { targetCenter: true } },
          assessmentTransfer: { include: { toCenter: true } },
        },
        orderBy: { submittedAt: 'asc' },
      })
      let admitted = 0
      let notAdmitted = 0
      for (const application of applications) {
        const firstChoice = application.preferences.find(({ rank }) => rank === 'FIRST')
        if (!firstChoice) throw new DomainError('ASSESSMENT_FIRST_PREFERENCE_REQUIRED', 'First preference is required', 422)
        const path = assessmentPath(application)
        const failed = path.failed
        let decision: 'ADMITTED' | 'NOT_ADMITTED'
        let finalCenterId: string | null
        let admissionSource: 'FIRST_CHOICE' | 'ADJUSTMENT' | null
        if (application.adjustmentDecision) {
          decision = application.adjustmentDecision.decision
          finalCenterId = application.adjustmentDecision.targetCenterId
          admissionSource = decision === 'ADMITTED' ? 'ADJUSTMENT' : null
        } else if (failed) {
          if (application.acceptsAdjustment) {
            throw new DomainError('ASSESSMENT_NOT_READY', 'Adjustment decision is pending', 409)
          }
          decision = 'NOT_ADMITTED'
          finalCenterId = null
          admissionSource = null
        } else {
          if (!path.passed) {
            throw new DomainError('ASSESSMENT_NOT_READY', 'Required round results are incomplete', 409)
          }
          decision = 'ADMITTED'
          finalCenterId = path.center.id
          admissionSource = path.transfer ? 'ADJUSTMENT' : 'FIRST_CHOICE'
        }

        const finalResult = await tx.recruitmentFinalResult.create({
          data: {
            batchId,
            applicationId: application.id,
            personId: application.personId,
            decision,
            finalCenterId,
            admissionSource,
            publishedAt: now,
          },
        })
        if (decision === 'ADMITTED' && finalCenterId && admissionSource) {
          const finalCenter = application.adjustmentDecision?.targetCenter ?? path.center
          await tx.person.update({
            where: { id: application.personId },
            data: {
              status: 'FORMAL_MEMBER',
              baizeDirection: finalCenter.slug === BAIZE_CENTER_SLUG ? path.transfer?.baizeDirection ?? application.baizeDirection : null,
              version: { increment: 1 },
            },
          })
          const membership = await tx.centerMembership.create({
            data: {
              personId: application.personId,
              centerId: finalCenterId,
              source: admissionSource === 'ADJUSTMENT' ? 'ADJUSTMENT' : 'RECRUITMENT',
              joinedAt: now,
            },
          })
          await tx.publicMemberProjection.create({
            data: {
              personId: application.personId,
              membershipId: membership.id,
              recruitmentFinalResultId: finalResult.id,
              centerId: finalCenterId,
              publishedAt: now,
            },
          })
          admitted += 1
        } else {
          await tx.person.update({
            where: { id: application.personId },
            data: { status: 'NOT_ADMITTED', baizeDirection: null, version: { increment: 1 } },
          })
          notAdmitted += 1
        }
        await tx.recruitmentApplication.update({
          where: { id: application.id },
          data: { status: 'COMPLETED', completedAt: now },
        })
      }
      const publishedState = await tx.recruitmentAssessmentBatch.update({
        where: { batchId },
        data: { status: 'PUBLISHED', publishedAt: now, version: { increment: 1 } },
      })
      await this.audit.record(tx, {
        actorAccountId: actor.id,
        actorType: 'ACCOUNT',
        action: 'recruitment.assessment.results-published',
        targetType: 'RecruitmentAssessmentBatch',
        targetId: batchId,
        before: { status: state.status, version: state.version },
        after: {
          status: publishedState.status,
          version: publishedState.version,
          admitted,
          notAdmitted,
        },
        reason: input.reason?.trim() || undefined,
        requestId: actor.requestId,
      })
      return {
        currentRound: publishedState.currentRound,
        status: publishedState.status,
        version: publishedState.version,
        publishedAt: publishedState.publishedAt?.toISOString() ?? null,
        summary: { admitted, notAdmitted, total: applications.length },
      }
    }, { timeout: 20_000 })
  }

  async listMyResults(personId: string) {
    const results = await this.prisma.recruitmentFinalResult.findMany({
      where: { personId },
      include: {
        application: {
          include: {
            batch: { select: { id: true, name: true } },
            assessmentTransfer: true,
            preferences: { include: { center: true }, orderBy: { rank: 'asc' } },
          },
        },
        finalCenter: {
          include: {
            organizationPositions: {
              where: { type: 'CENTER_MINISTER', revokedAt: null },
              include: { person: { select: { id: true, name: true, contact: true } } },
              orderBy: [{ appointedAt: 'asc' }, { id: 'asc' }],
            },
          },
        },
      },
      orderBy: { publishedAt: 'desc' },
    })
    return {
      items: results.map((result) => ({
        id: result.id,
        batch: result.application.batch,
        decision: result.decision,
        finalCenter: result.finalCenter
          ? { id: result.finalCenter.id, slug: result.finalCenter.slug, name: result.finalCenter.name }
          : null,
        admissionSource: result.admissionSource,
        baizeDirection: result.application.baizeDirection,
        finalBaizeDirection: result.finalCenter?.slug === BAIZE_CENTER_SLUG ? result.application.assessmentTransfer?.baizeDirection ?? result.application.baizeDirection : null,
        preferences: result.application.preferences.map((preference) => ({
          rank: preference.rank,
          center: { id: preference.center.id, slug: preference.center.slug, name: preference.center.name },
        })),
        responsibleContacts: result.finalCenter
          ? result.finalCenter.organizationPositions
            .filter(({ person }) => isUsableResponsibleContact(person.contact))
            .map(({ person }) => ({
              personId: person.id,
              name: person.name,
              position: 'CENTER_MINISTER' as const,
              displayContact: redactContact(person.contact),
            }))
          : [],
        publishedAt: result.publishedAt.toISOString(),
      })),
    }
  }

  async getMyResponsibleContact(personId: string, resultId: string, contactPersonId: string) {
    const result = await this.prisma.recruitmentFinalResult.findFirst({
      where: { id: resultId, personId },
      select: { finalCenterId: true },
    })
    if (!result) throw new DomainError('RECRUITMENT_RESULT_NOT_FOUND', 'Published recruitment result does not exist', 404)
    if (!result.finalCenterId) throw new DomainError('RESPONSIBLE_CONTACT_NOT_FOUND', 'This result has no responsible center contact', 404)
    const position = await this.prisma.organizationPosition.findFirst({
      where: { personId: contactPersonId, centerId: result.finalCenterId, type: 'CENTER_MINISTER', revokedAt: null },
      select: { person: { select: { id: true, contact: true } } },
    })
    if (!position?.person.contact || !isUsableResponsibleContact(position.person.contact)) {
      throw new DomainError('RESPONSIBLE_CONTACT_NOT_FOUND', 'Responsible contact is unavailable', 404)
    }
    return { personId: position.person.id, contact: position.person.contact.trim() }
  }

  private async readMutationActor(tx: Prisma.TransactionClient, accountId: string) {
    const actor = await tx.account.findUnique({
      where: { id: accountId },
      select: { status: true, adminLevel: true, adminCenterId: true },
    })
    if (!actor || actor.status !== 'ENABLED' || !['ADMIN', 'OWNER'].includes(actor.adminLevel)) {
      throw new DomainError('FORBIDDEN', 'Administrator access is required', 403)
    }
    if (actor.adminLevel === 'ADMIN' && !actor.adminCenterId) {
      throw new DomainError('ADMIN_CENTER_SCOPE_REQUIRED', 'Administrator center scope is required', 403)
    }
    return actor
  }

  private async readAdjustmentTarget(tx: Prisma.TransactionClient, centerId: string) {
    const center = await tx.center.findUnique({ where: { id: centerId } })
    if (!center) throw new DomainError('CENTER_NOT_FOUND', 'Adjustment target center does not exist', 404)
    if (!center.active) {
      throw new DomainError('CENTER_INACTIVE', 'Adjustment target center is inactive', 422)
    }
    if (center.slug === BAIZE_CENTER_SLUG) {
      throw new DomainError('ADJUSTMENT_TARGET_FORBIDDEN', 'Baize requires the assessment-transfers endpoint and actual rounds two and three; direct adjusted admission is forbidden', 422)
    }
    return center
  }

  private async assertLiveOwner(tx: Prisma.TransactionClient, accountId: string): Promise<void> {
    const actor = await tx.account.findUnique({
      where: { id: accountId },
      select: { status: true, adminLevel: true },
    })
    if (!actor || actor.status !== 'ENABLED' || actor.adminLevel !== 'OWNER') {
      throw new DomainError('OWNER_PERMISSION_REQUIRED', 'Owner permission is required', 403)
    }
  }

  private assertAssessmentVersion(actual: number, expected: number): void {
    if (actual !== expected) {
      throw new DomainError('ASSESSMENT_VERSION_CONFLICT', 'Assessment state has changed; refresh and retry', 409)
    }
  }

  private assertInterviewSelectionConfirmed(status: string | undefined): void {
    if (status === 'RESELECTION_REQUIRED') {
      throw new DomainError('INTERVIEW_RESELECTION_REQUIRED', 'Applicant must reconfirm an interview slot before assessment', 409)
    }
  }

  private safeCenter(center: { id: string; slug: string; name: string }) {
    return { id: center.id, slug: center.slug, name: center.name }
  }

  private safeTransfer(transfer: { id: string; fromCenter: { id: string; slug: string; name: string }; toCenter: { id: string; slug: string; name: string }; entryRound: number; baizeDirection: string; createdAt: Date }) {
    return { id: transfer.id, fromCenter: this.safeCenter(transfer.fromCenter), toCenter: this.safeCenter(transfer.toCenter), entryRound: transfer.entryRound, baizeDirection: transfer.baizeDirection, createdAt: transfer.createdAt.toISOString() }
  }

  private transferEligibility(application: Parameters<typeof assessmentPath>[0] & { acceptsAdjustment: boolean; adjustmentDecision?: unknown; finalResult?: unknown; interviewSelection?: { status: string } | null }, adminLevel: string, window: string | null) {
    const path = assessmentPath(application)
    const blockReason = adminLevel !== 'OWNER' ? 'OWNER_PERMISSION_REQUIRED' : window
      ?? (application.assessmentTransfer ? 'ASSESSMENT_TRANSFER_ALREADY_EXISTS' : null)
      ?? (application.adjustmentDecision || application.finalResult ? 'ASSESSMENT_TRANSFER_FINAL_DECISION_EXISTS' : null)
      ?? (path.originalCenter.slug === BAIZE_CENTER_SLUG || !application.acceptsAdjustment || !application.roundResults.some(r => r.round === 1 && r.outcome === 'FAILED') ? 'ASSESSMENT_TRANSFER_NOT_ALLOWED' : null)
      ?? (application.interviewSelection?.status === 'RESELECTION_REQUIRED' ? 'INTERVIEW_RESELECTION_REQUIRED' : null)
    return { available: !blockReason, blockReason }
  }
}

const redactContact = (contact: string | null): string => {
  if (!contact) return '联系方式待补充'
  if (contact.length <= 4) return '****'
  return `${contact.slice(0, 3)} **** ${contact.slice(-4)}`
}

const isUsableResponsibleContact = (contact: string | null): contact is string => (
  typeof contact === 'string' && /^1[3-9]\d{9}$/.test(contact.trim())
)

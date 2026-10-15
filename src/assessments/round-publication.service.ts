import { Injectable } from '@nestjs/common'
import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { PrismaService } from '../prisma/prisma.service'
import { AuditService } from '../audit/audit.service'
import { readLiveAdmin } from '../auth/live-admin'
import { DomainError } from '../common/errors/domain-error'
import { getEffectiveRecruitmentBatchStatus } from '../recruitment/recruitment-status'
import { BAIZE_CENTER_SLUG } from '../recruitment/recruitment.constants'
import { assessmentPath } from './assessment-path'

export function assertRound(round: number) {
  if (!Number.isInteger(round) || round < 1 || round > 3) throw new DomainError('ASSESSMENT_ROUND_NOT_APPLICABLE', 'Round must be between 1 and 3', 422)
}

export async function readRoundSnapshot(tx: Prisma.TransactionClient | PrismaService, batchId: string, round: number) {
  assertRound(round)
  const batch = await tx.recruitmentBatch.findUnique({ where: { id: batchId }, include: { assessment: true, openCenters: { include: { center: true } } } })
  if (!batch) throw new DomainError('RECRUITMENT_BATCH_NOT_FOUND', 'Recruitment batch does not exist', 404)
  const applications = await tx.recruitmentApplication.findMany({
    where: { batchId, status: { in: ['SUBMITTED', 'PROCESSING', 'COMPLETED'] } },
    include: { preferences: { where: { rank: 'FIRST' }, include: { center: true } }, roundResults: true, interviewSelection: true, assessmentTransfer: { include: { fromCenter: true, toCenter: true } } },
    orderBy: { id: 'asc' },
  })
  const candidates = applications.filter(a => {
    const path = assessmentPath(a)
    if (round > 1 && !path.applies(round)) return false
    if (path.priorFailed(round)) return false
    if (round > 1 && !path.priorPassed(round)) throw new DomainError('ASSESSMENT_PREVIOUS_ROUND_NOT_PASSED', 'Every required previous round must exist and be passed', 409)
    return true
  }).map(a => ({ applicationId: a.id, personId: a.personId, center: assessmentPath(a).centerAtRound(round), result: a.roundResults.find(r => r.round === round), interviewStatus: a.interviewSelection?.status ?? null }))
  const transfers = applications.filter(a => a.assessmentTransfer).map(a => ({ applicationId: a.id, personId: a.personId, transfer: a.assessmentTransfer! }))
  const centers = new Map<string, { id: string; slug: string; name: string }>(batch.openCenters.filter(c => round === 1 || c.center.slug === BAIZE_CENTER_SLUG).map(c => [c.centerId, c.center]))
  for (const a of candidates) centers.set(a.center.id, a.center)
  if (round === 1) for (const a of transfers) centers.set(a.transfer.toCenterId, a.transfer.toCenter)
  const fingerprint = 'sha256:' + createHash('sha256').update(JSON.stringify({
    batchId, round, lifecycleStatus: batch.lifecycleStatus, manualOverride: batch.manualOverride,
    startAt: batch.startAt.toISOString(), endAt: batch.endAt.toISOString(),
    centers: [...centers.keys()].sort(), candidates: candidates.map(a => [a.applicationId, a.personId, a.center.id, a.interviewStatus, a.result?.id ?? null, a.result?.outcome ?? null]),
    transfers: transfers.map(a => [a.applicationId, a.personId, a.transfer.id, a.transfer.fromCenterId, a.transfer.toCenterId, a.transfer.sourceRoundResultId, a.transfer.entryRound, a.transfer.baizeDirection]),
  })).digest('hex')
  return { round, batch, candidates, transfers, centers: [...centers.values()].sort((a, b) => a.id.localeCompare(b.id)), fingerprint }
}

/** Shared by advance/final transitions; no implicit publication on a write path. */
export async function assertPublishedRound(tx: Prisma.TransactionClient, batchId: string, round: number) {
  const publication = await tx.recruitmentRoundPublication.findUnique({ where: { batchId_round: { batchId, round } }, include: { items: true, transferItems: true } })
  if (!publication) throw new DomainError('ASSESSMENT_PREVIOUS_ROUND_NOT_PUBLISHED', 'Publish the complete round before advancing or final publication', 409)
  const snapshot = await readRoundSnapshot(tx, batchId, round)
  if (snapshot.candidates.length !== publication.items.length || snapshot.candidates.some(a => !publication.items.some(i => i.applicationId === a.applicationId && i.personId === a.personId && i.centerIdAtPublication === a.center.id && i.sourceRoundResultId === a.result?.id && i.outcome === a.result?.outcome))) {
    throw new DomainError('ASSESSMENT_PUBLICATION_SCOPE_CHANGED', 'Published candidates have changed; transition refused', 409)
  }
  if (round === 1 && (snapshot.transfers.length !== publication.transferItems.length || snapshot.transfers.some(a => !publication.transferItems.some(i => i.transferId === a.transfer.id && i.applicationId === a.applicationId && i.personId === a.personId && i.fromCenterId === a.transfer.fromCenterId && i.toCenterId === a.transfer.toCenterId && i.entryRound === a.transfer.entryRound && i.baizeDirection === a.transfer.baizeDirection)))) {
    throw new DomainError('ASSESSMENT_PUBLICATION_SCOPE_CHANGED', 'Published transfer qualifications have changed', 409)
  }
}

type RequiredGroupCode = { centerId: string; centerName: string; centerSlug: string; round: number }

/** QR references are part of the member result contract. Require only codes needed to enter or continue an assessment path. */
export async function readRequiredGroupCodes(tx: Prisma.TransactionClient | PrismaService, batchId: string, round: number): Promise<RequiredGroupCode[]> {
  const applications = await tx.recruitmentApplication.findMany({
    where: { batchId, status: { in: ['SUBMITTED', 'PROCESSING', 'COMPLETED'] } },
    include: {
      preferences: { where: { rank: 'FIRST' }, include: { center: true } },
      roundResults: true,
      adjustmentDecision: { include: { targetCenter: true } },
      assessmentTransfer: { include: { toCenter: true } },
    },
  })
  const required = new Map<string, RequiredGroupCode>()
  const add = (center: { id: string; slug: string; name: string }, codeRound: number) => {
    required.set(`${center.id}:${codeRound}`, { centerId: center.id, centerName: center.name, centerSlug: center.slug, round: codeRound })
  }
  for (const application of applications) {
    const path = assessmentPath(application)
    if (application.adjustmentDecision?.decision === 'ADMITTED' && application.adjustmentDecision.targetCenter) add(application.adjustmentDecision.targetCenter, 1)
    if (path.transfer && round === 1) {
      add(path.transfer.toCenter, path.transfer.entryRound)
      continue
    }
    if (!path.applies(round)) continue
    const current = path.result(round)
    if (current?.outcome !== 'PASSED') continue
    const next = path.rounds.find(r => r > round)
    if (next !== undefined) add(path.centerAtRound(next), next)
  }
  return [...required.values()].sort((a, b) => a.centerId.localeCompare(b.centerId) || a.round - b.round)
}

@Injectable()
export class RoundPublicationService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  private async prepare(tx: Prisma.TransactionClient, batchId: string, round: number) {
    const snapshots = []
    const published = await tx.recruitmentRoundPublication.findMany({ where: { batchId }, orderBy: { round: 'asc' } })
    for (let r = 1; r <= round; r++) {
      if (published.some(p => p.round === r)) await assertPublishedRound(tx, batchId, r)
      else snapshots.push(await readRoundSnapshot(tx, batchId, r))
    }
    const fingerprint = 'sha256:' + createHash('sha256').update(JSON.stringify(snapshots.map(s => s.fingerprint))).digest('hex')
    return { snapshots, published, fingerprint }
  }

  async preview(actorId: string, batchId: string) {
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM recruitment_batches WHERE id = ${batchId}::uuid FOR UPDATE`
      if ((await readLiveAdmin(tx, actorId)).adminLevel !== 'OWNER') throw new DomainError('OWNER_PERMISSION_REQUIRED', 'Owner permission is required', 403)
      const batch = await tx.recruitmentBatch.findUnique({ where: { id: batchId }, include: { assessment: true } })
      if (!batch) throw new DomainError('RECRUITMENT_BATCH_NOT_FOUND', 'Recruitment batch does not exist', 404)
      const round = batch.assessment?.currentRound ?? 1
      const prepared = await this.prepare(tx, batchId, round)
      const codes = await tx.recruitmentRoundGroupCode.findMany({ where: { batchId }, include: { asset: true } })
      const blockingReasons: string[] = []
      if (getEffectiveRecruitmentBatchStatus(batch, new Date()).status !== 'closed') blockingReasons.push('ASSESSMENT_BATCH_NOT_CLOSED')
      if (!batch.assessment || batch.assessment.status !== 'ASSESSING') blockingReasons.push('ASSESSMENT_NOT_EDITABLE')
      if (prepared.snapshots.some(s => s.candidates.some(a => !a.result || a.interviewStatus === 'RESELECTION_REQUIRED'))) blockingReasons.push('ASSESSMENT_ROUND_INCOMPLETE')
      const adjustmentCandidates = await tx.recruitmentApplication.findMany({ where: { batchId, status: { in: ['SUBMITTED', 'PROCESSING', 'COMPLETED'] }, acceptsAdjustment: true, adjustmentDecision: { is: null } }, include: { preferences: { include: { center: true } }, roundResults: true, assessmentTransfer: { include: { toCenter: true } } } })
      const pendingAdjustment = adjustmentCandidates.filter(a => assessmentPath(a).failed).length
      if (pendingAdjustment) blockingReasons.push('ASSESSMENT_ADJUSTMENT_PENDING')
      const requiredGroupCodes = await readRequiredGroupCodes(tx, batchId, round)
      const codesReady = await tx.recruitmentRoundGroupCode.findMany({ where: { batchId }, include: { asset: true } })
      if (requiredGroupCodes.some(required => !codesReady.some(code => code.centerId === required.centerId && code.round === required.round && code.asset?.status === 'READY' && code.asset.purpose === 'ASSESSMENT_GROUP_CODE'))) {
        blockingReasons.push('ASSESSMENT_GROUP_CODE_NOT_READY')
      }
      return {
        batchId, batchName: batch.name, round, assessmentVersion: batch.assessment?.version ?? 1,
        previewFingerprint: prepared.fingerprint, canPublish: !blockingReasons.length,
        blockingReasons, publishedAt: prepared.published.find(p => p.round === round)?.publishedAt.toISOString() ?? null,
        publishedRounds: prepared.published.map(p => p.round), roundsToPublish: prepared.snapshots.map(s => s.round),
        centers: prepared.snapshots.flatMap(s => {
          const snapshotRound = s.round
          return s.centers.map(c => {
            const rows = s.candidates.filter(a => a.center.id === c.id)
            const recorded = rows.filter(a => a.result).length
            return { round: snapshotRound, centerId: c.id, centerName: c.name, applicable: true, eligibleCount: rows.length, recordedCount: recorded, missingCount: rows.length - recorded,
              passedCount: rows.filter(a => a.result?.outcome === 'PASSED').length, failedCount: rows.filter(a => a.result?.outcome === 'FAILED').length,
              groupCodeStatus: codes.some(code => code.round === snapshotRound && code.centerId === c.id && code.asset?.status === 'READY' && code.asset.purpose === 'ASSESSMENT_GROUP_CODE') ? 'READY' : 'MISSING' }
          })
        }),
      }
    }, { timeout: 15_000 })
  }

  async assertRequiredGroupCodes(tx: Prisma.TransactionClient, batchId: string, round: number) {
    const required = await readRequiredGroupCodes(tx, batchId, round)
    if (!required.length) return
    const codes = await tx.recruitmentRoundGroupCode.findMany({ where: { batchId }, include: { asset: true } })
    const missing = required.filter(item => !codes.some(code => code.centerId === item.centerId && code.round === item.round && code.asset?.status === 'READY' && code.asset.purpose === 'ASSESSMENT_GROUP_CODE'))
    if (missing.length) {
      throw new DomainError('ASSESSMENT_GROUP_CODE_NOT_READY', `Required assessment group code is not ready for ${missing.map(item => `${item.centerSlug} round ${item.round}`).join(', ')}`, 409)
    }
  }

  /** Called only inside the existing OWNER advance/final transaction, under its batch lock. */
  async publishCompletedRounds(tx: Prisma.TransactionClient, actor: { id: string; requestId: string }, batchId: string, round: number, version: number, expectedFingerprint?: string) {
    const prepared = await this.prepare(tx, batchId, round)
    if (expectedFingerprint && expectedFingerprint !== prepared.fingerprint) throw new DomainError('ASSESSMENT_PREVIEW_STALE', 'Refresh the advancement confirmation', 409)
    for (const s of prepared.snapshots) {
      const snapshotRound = s.round
      if (s.candidates.some(a => !a.result || a.interviewStatus === 'RESELECTION_REQUIRED')) throw new DomainError('ASSESSMENT_ROUND_INCOMPLETE', 'Every applicable candidate must have a confirmed result', 409)
      const publication = await tx.recruitmentRoundPublication.create({ data: {
        batchId, round: snapshotRound, assessmentVersionAtPublication: version, previewFingerprint: s.fingerprint, publishedBy: actor.id,
        totalCount: s.candidates.length, passedCount: s.candidates.filter(a => a.result!.outcome === 'PASSED').length, failedCount: s.candidates.filter(a => a.result!.outcome === 'FAILED').length,
        items: { create: s.candidates.map(a => ({ applicationId: a.applicationId, personId: a.personId, centerIdAtPublication: a.center.id, sourceRoundResultId: a.result!.id, outcome: a.result!.outcome })) },
        ...(snapshotRound === 1 ? { transferItems: { create: s.transfers.map(a => ({ transferId: a.transfer.id, applicationId: a.applicationId, personId: a.personId,
          fromCenterId: a.transfer.fromCenterId, toCenterId: a.transfer.toCenterId,
          fromCenterSnapshot: { id: a.transfer.fromCenter.id, slug: a.transfer.fromCenter.slug, name: a.transfer.fromCenter.name },
          toCenterSnapshot: { id: a.transfer.toCenter.id, slug: a.transfer.toCenter.slug, name: a.transfer.toCenter.name },
          entryRound: a.transfer.entryRound, baizeDirection: a.transfer.baizeDirection })) } } : {}),
      } })
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'recruitment.assessment.round-published', targetType: 'RecruitmentRoundPublication', targetId: publication.id,
        after: { batchId, round: snapshotRound, totalCount: publication.totalCount, trigger: 'existing-assessment-transition' }, requestId: actor.requestId })
    }
  }
}

import { Injectable } from '@nestjs/common'
import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { PrismaService } from '../prisma/prisma.service'
import { AuditService } from '../audit/audit.service'
import { readLiveAdmin } from '../auth/live-admin'
import { DomainError } from '../common/errors/domain-error'
import { getEffectiveRecruitmentBatchStatus } from '../recruitment/recruitment-status'
import { BAIZE_CENTER_SLUG } from '../recruitment/recruitment.constants'

export function assertRound(round: number) {
  if (!Number.isInteger(round) || round < 1 || round > 3) throw new DomainError('ASSESSMENT_ROUND_NOT_APPLICABLE', 'Round must be between 1 and 3', 422)
}

export async function readRoundSnapshot(tx: Prisma.TransactionClient | PrismaService, batchId: string, round: number) {
  assertRound(round)
  const batch = await tx.recruitmentBatch.findUnique({ where: { id: batchId }, include: { assessment: true, openCenters: { include: { center: true } } } })
  if (!batch) throw new DomainError('RECRUITMENT_BATCH_NOT_FOUND', 'Recruitment batch does not exist', 404)
  const applications = await tx.recruitmentApplication.findMany({
    where: { batchId, status: { in: ['SUBMITTED', 'PROCESSING', 'COMPLETED'] } },
    include: { preferences: { where: { rank: 'FIRST' }, include: { center: true } }, roundResults: true, interviewSelection: true },
    orderBy: { id: 'asc' },
  })
  const candidates = applications.filter(a => {
    const first = a.preferences[0]
    if (!first) throw new DomainError('ASSESSMENT_FIRST_PREFERENCE_REQUIRED', 'First preference is required', 422)
    if (round > 1 && first.center.slug !== BAIZE_CENTER_SLUG) return false
    if (a.roundResults.some(r => r.round < round && r.outcome === 'FAILED')) return false
    for (let previous = 1; previous < round; previous++) {
      if (!a.roundResults.some(r => r.round === previous && r.outcome === 'PASSED')) throw new DomainError('ASSESSMENT_PREVIOUS_ROUND_NOT_PASSED', 'Every previous round must exist and be passed', 409)
    }
    return true
  }).map(a => ({ applicationId: a.id, personId: a.personId, center: a.preferences[0].center, result: a.roundResults.find(r => r.round === round), interviewStatus: a.interviewSelection?.status ?? null }))
  const centers = new Map(batch.openCenters.filter(c => round === 1 || c.center.slug === BAIZE_CENTER_SLUG).map(c => [c.centerId, c.center]))
  for (const a of candidates) centers.set(a.center.id, a.center)
  const fingerprint = 'sha256:' + createHash('sha256').update(JSON.stringify({
    batchId, round, lifecycleStatus: batch.lifecycleStatus, manualOverride: batch.manualOverride,
    startAt: batch.startAt.toISOString(), endAt: batch.endAt.toISOString(),
    centers: [...centers.keys()].sort(), candidates: candidates.map(a => [a.applicationId, a.personId, a.center.id, a.interviewStatus, a.result?.id ?? null, a.result?.outcome ?? null]),
  })).digest('hex')
  return { round, batch, candidates, centers: [...centers.values()].sort((a, b) => a.id.localeCompare(b.id)), fingerprint }
}

/** Shared by advance/final transitions; no implicit publication on a write path. */
export async function assertPublishedRound(tx: Prisma.TransactionClient, batchId: string, round: number) {
  const publication = await tx.recruitmentRoundPublication.findUnique({ where: { batchId_round: { batchId, round } }, include: { items: true } })
  if (!publication) throw new DomainError('ASSESSMENT_PREVIOUS_ROUND_NOT_PUBLISHED', 'Publish the complete round before advancing or final publication', 409)
  const snapshot = await readRoundSnapshot(tx, batchId, round)
  if (snapshot.candidates.length !== publication.items.length || snapshot.candidates.some(a => !publication.items.some(i => i.applicationId === a.applicationId && i.personId === a.personId && i.centerIdAtPublication === a.center.id && i.sourceRoundResultId === a.result?.id && i.outcome === a.result?.outcome))) {
    throw new DomainError('ASSESSMENT_PUBLICATION_SCOPE_CHANGED', 'Published candidates have changed; transition refused', 409)
  }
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
      const pendingAdjustment = await tx.recruitmentApplication.count({ where: { batchId, status: { in: ['SUBMITTED', 'PROCESSING', 'COMPLETED'] }, acceptsAdjustment: true, roundResults: { some: { outcome: 'FAILED' } }, adjustmentDecision: { is: null } } })
      if (pendingAdjustment) blockingReasons.push('ASSESSMENT_ADJUSTMENT_PENDING')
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
      } })
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: 'recruitment.assessment.round-published', targetType: 'RecruitmentRoundPublication', targetId: publication.id,
        after: { batchId, round: snapshotRound, totalCount: publication.totalCount, trigger: 'existing-assessment-transition' }, requestId: actor.requestId })
    }
  }
}

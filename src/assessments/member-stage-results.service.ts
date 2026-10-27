import { Injectable } from '@nestjs/common'
import { PrismaService } from '../prisma/prisma.service'
import { BAIZE_CENTER_SLUG } from '../recruitment/recruitment.constants'
import { assessmentPath } from './assessment-path'

@Injectable()
export class MemberStageResultsService {
  constructor(private readonly prisma: PrismaService) {}
  async list(personId: string) {
    const application = await this.prisma.recruitmentApplication.findFirst({
      where: { personId, OR: [{ publishedStageResults: { some: {} } }, { finalResult: { isNot: null } }] },
      include: { batch: true, preferences: { where: { rank: 'FIRST' }, include: { center: true } },
      roundResults: { orderBy: { round: 'asc' } }, publishedStageResults: { include: { publication: true, center: true } }, publishedAssessmentTransfers: { include: { publication: true } }, finalResult: { include: { finalCenter: true } }, adjustmentDecision: { include: { targetCenter: true } }, assessmentTransfer: { include: { fromCenter: true, toCenter: true, publicationItem: { include: { publication: true } } } } },
      orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
    })
    if (!application) return { batchId: null, batchName: null, center: null, stages: [], finalGroupCode: null, transfer: null, entryGroupCode: null, adjustment: null, currentRouting: null }
    const codes = await this.prisma.recruitmentRoundGroupCode.findMany({ where: { batchId: application.batchId }, include: { asset: true } })
    const reference = (centerId: string, round: number) => {
      const code = codes.find(c => c.centerId === centerId && c.round === round)
      const ready = code?.asset?.status === 'READY' && code.asset.purpose === 'ASSESSMENT_GROUP_CODE'
      return { id: code?.id ?? null, round, version: code?.version ?? 0, status: ready ? 'READY' as const : 'MISSING' as const,
        imageUrl: ready ? `/api/v1/recruitment/results/me/group-codes/${code.id}/image?version=${code.version}` : null }
    }
    const center = application.preferences[0]?.center
    const final = application.finalResult
    const transfer = application.publishedAssessmentTransfers.find(i => i.publication.round === 1)
    const adjustment = application.adjustmentDecision && this.adjustmentPublished(application) ? {
      decision: application.adjustmentDecision.decision,
      targetCenter: application.adjustmentDecision.targetCenter ? this.safeCenter(application.adjustmentDecision.targetCenter) : null,
      decidedAt: application.adjustmentDecision.createdAt.toISOString(),
      finalPublished: Boolean(final),
    } : null
    const currentRouting = this.currentRouting(application, reference, final)
    return { batchId: application.batchId, batchName: application.batch.name, center: center ? { id: center.id, name: center.name } : null,
      stages: application.publishedStageResults.sort((a, b) => a.publication.round - b.publication.round).map(item => ({
        round: item.publication.round, outcome: item.outcome, publishedAt: item.publication.publishedAt.toISOString(),
        center: { id: item.center.id, slug: item.center.slug, name: item.center.name },
        baizeDirection: item.publication.round >= 2 && transfer ? transfer.baizeDirection : (item.center.slug === BAIZE_CENTER_SLUG ? application.baizeDirection : null),
        groupCode: item.outcome === 'PASSED' ? reference(item.centerIdAtPublication, item.publication.round) : null,
      })),
      finalGroupCode: final?.decision === 'ADMITTED' && final.finalCenter ? reference(final.finalCenter.id, final.finalCenter.slug === BAIZE_CENTER_SLUG ? 3 : 1) : null,
      transfer: transfer ? { id: transfer.transferId, fromCenter: transfer.fromCenterSnapshot, toCenter: transfer.toCenterSnapshot, entryRound: transfer.entryRound, baizeDirection: transfer.baizeDirection, publishedAt: transfer.publication.publishedAt.toISOString() } : null,
      entryGroupCode: transfer ? reference(transfer.toCenterId, 1) : null,
      adjustment,
      currentRouting,
    }
  }

  async context(personId: string) {
    const application = await this.prisma.recruitmentApplication.findFirst({
      where: { personId, status: { in: ['SUBMITTED', 'PROCESSING', 'COMPLETED'] } },
      include: {
        batch: { include: { assessment: true } },
        preferences: { where: { rank: 'FIRST' }, include: { center: true } },
        roundResults: { orderBy: { round: 'asc' } },
        publishedStageResults: { include: { publication: true, center: true } },
        adjustmentDecision: { include: { targetCenter: true } },
        assessmentTransfer: { include: { fromCenter: true, toCenter: true, publicationItem: { include: { publication: true } } } },
        finalResult: { include: { finalCenter: true } },
      },
      orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
    })
    if (!application) return { batch: null, application: null, stages: [], adjustment: null, assessmentTransfer: null, currentRouting: null, finalResult: null }

    const codes = await this.prisma.recruitmentRoundGroupCode.findMany({ where: { batchId: application.batchId }, include: { asset: true } })
    const reference = (centerId: string, round: number) => {
      const code = codes.find(c => c.centerId === centerId && c.round === round)
      const ready = code?.asset?.status === 'READY' && code.asset.purpose === 'ASSESSMENT_GROUP_CODE'
      return { id: code?.id ?? null, round, version: code?.version ?? 0, status: ready ? 'READY' as const : 'MISSING' as const,
        imageUrl: ready ? `/api/v1/recruitment/results/me/group-codes/${code.id}/image?version=${code.version}` : null }
    }
    const firstCenter = application.preferences[0]?.center
    if (!firstCenter) return { batch: null, application: null, stages: [], adjustment: null, assessmentTransfer: null, currentRouting: null, finalResult: null }
    const stages = application.publishedStageResults.sort((a, b) => a.publication.round - b.publication.round).map(item => ({
      round: item.publication.round, outcome: item.outcome, publishedAt: item.publication.publishedAt.toISOString(),
      center: this.safeCenter(item.center),
      groupCode: item.outcome === 'PASSED' ? reference(item.centerIdAtPublication, item.publication.round) : null,
    }))
    const adjustment = application.adjustmentDecision && this.adjustmentPublished(application) ? {
      decision: application.adjustmentDecision.decision,
      targetCenter: application.adjustmentDecision.targetCenter ? this.safeCenter(application.adjustmentDecision.targetCenter) : null,
      decidedAt: application.adjustmentDecision.createdAt.toISOString(),
      finalPublished: Boolean(application.finalResult),
    } : null
    const transfer = application.assessmentTransfer?.publicationItem
      ? {
          fromCenter: this.safeCenter(application.assessmentTransfer.fromCenter),
          toCenter: this.safeCenter(application.assessmentTransfer.toCenter),
          entryRound: application.assessmentTransfer.entryRound,
          baizeDirection: application.assessmentTransfer.baizeDirection,
          publishedAt: application.assessmentTransfer.publicationItem.publication.publishedAt.toISOString(),
          entryGroupCode: reference(application.assessmentTransfer.toCenterId, 1),
        }
      : null
    const currentRouting = this.currentRouting(application, reference, application.finalResult)
    return {
      batch: {
        id: application.batch.id,
        name: application.batch.name,
        lifecycleStatus: application.batch.lifecycleStatus,
        currentRound: application.batch.assessment?.currentRound ?? null,
        assessmentStatus: application.batch.assessment?.status ?? null,
      },
      application: { id: application.id, status: application.status, firstCenter: this.safeCenter(firstCenter), acceptsAdjustment: application.acceptsAdjustment },
      stages,
      adjustment,
      assessmentTransfer: transfer,
      currentRouting,
      finalResult: application.finalResult ? {
        decision: application.finalResult.decision,
        finalCenter: application.finalResult.finalCenter ? this.safeCenter(application.finalResult.finalCenter) : null,
        publishedAt: application.finalResult.publishedAt.toISOString(),
      } : null,
    }
  }

  private currentRouting(
    application: Parameters<typeof assessmentPath>[0] & {
      acceptsAdjustment: boolean
      id?: string
      adjustmentDecision?: { decision: string; targetCenter: { id: string; slug: string; name: string } | null } | null
      finalResult?: { decision: string } | null
      publishedStageResults?: Array<{ publication: { round: number }; outcome: string }>
    },
    reference: (centerId: string, round: number) => { id: string | null; round: number; version: number; status: 'READY' | 'MISSING'; imageUrl: string | null },
    final: { decision: string; finalCenter: { id: string; slug: string; name: string } | null } | null,
  ) {
    const path = assessmentPath(application)
    const transfer = (application as { assessmentTransfer?: { publicationItem?: unknown } | null }).assessmentTransfer?.publicationItem ? path.transfer : null
    const publishedResults = application.publishedStageResults ?? []
    const adjustment = application.adjustmentDecision
    if (final) {
      if (final.decision !== 'ADMITTED' || !final.finalCenter) return null
      const center = final.finalCenter
      const round = center.slug === BAIZE_CENTER_SLUG ? 3 : 1
      const type = adjustment?.decision === 'ADMITTED' && adjustment.targetCenter?.id === center.id
        ? 'ADJUSTED' as const : transfer?.toCenterId === center.id ? 'BAIZE_TRANSFER' as const : 'PASSED_CONTINUE' as const
      return { type, center: this.safeCenter(center), round, groupCode: reference(center.id, round) }
    }
    if (this.adjustmentPublished(application) && adjustment?.decision === 'ADMITTED' && adjustment.targetCenter) {
      return { type: 'ADJUSTED' as const, center: this.safeCenter(adjustment.targetCenter), round: 1, groupCode: reference(adjustment.targetCenter.id, 1) }
    }
    if (publishedResults.some(result => path.applies(result.publication.round) && result.outcome === 'FAILED')) return null
    const lastPassed = path.rounds.filter(round => publishedResults.some(result => result.publication.round === round && result.outcome === 'PASSED')).at(-1)
    const nextRound = transfer && !lastPassed ? transfer.entryRound : lastPassed !== undefined ? path.rounds.find(round => round > lastPassed!) : undefined
    if (nextRound !== undefined && nextRound <= path.rounds[path.rounds.length - 1]) {
      const center = path.centerAtRound(nextRound)
      // The next assessment round uses the latest published join group, including transfer entry at round one.
      return { type: transfer ? 'BAIZE_TRANSFER' as const : 'PASSED_CONTINUE' as const, center: this.safeCenter(center), round: nextRound, groupCode: reference(center.id, lastPassed ?? 1) }
    }
    if (lastPassed !== undefined) {
      const center = path.centerAtRound(lastPassed)
      return { type: transfer ? 'BAIZE_TRANSFER' as const : 'PASSED_CONTINUE' as const, center: this.safeCenter(center), round: lastPassed, groupCode: reference(center.id, lastPassed) }
    }
    return null
  }

  private adjustmentPublished(application: Parameters<typeof assessmentPath>[0] & {
    finalResult?: { decision: string } | null
    publishedStageResults?: Array<{ publication: { round: number }; outcome: string }>
  }) {
    if (application.finalResult) return true
    const path = assessmentPath(application)
    return application.publishedStageResults?.some(result => path.applies(result.publication.round) && result.outcome === 'FAILED') ?? false
  }

  private safeCenter(center: { id: string; slug: string; name: string }) {
    return { id: center.id, slug: center.slug, name: center.name }
  }
}

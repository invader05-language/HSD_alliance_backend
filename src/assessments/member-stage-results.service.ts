import { Injectable } from '@nestjs/common'
import { PrismaService } from '../prisma/prisma.service'
import { BAIZE_CENTER_SLUG } from '../recruitment/recruitment.constants'

@Injectable()
export class MemberStageResultsService {
  constructor(private readonly prisma: PrismaService) {}
  async list(personId: string) {
    const application = await this.prisma.recruitmentApplication.findFirst({
      where: { personId, OR: [{ publishedStageResults: { some: {} } }, { finalResult: { isNot: null } }] },
      include: { batch: true, preferences: { where: { rank: 'FIRST' }, include: { center: true } },
        publishedStageResults: { include: { publication: true, center: true } }, finalResult: { include: { finalCenter: true } } },
      orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
    })
    if (!application) return { batchId: null, batchName: null, center: null, stages: [], finalGroupCode: null }
    const codes = await this.prisma.recruitmentRoundGroupCode.findMany({ where: { batchId: application.batchId }, include: { asset: true } })
    const reference = (centerId: string, round: number) => {
      const code = codes.find(c => c.centerId === centerId && c.round === round)
      const ready = code?.asset?.status === 'READY' && code.asset.purpose === 'ASSESSMENT_GROUP_CODE'
      return { id: code?.id ?? null, round, version: code?.version ?? 0, status: ready ? 'READY' : 'MISSING',
        imageUrl: ready ? `/api/v1/recruitment/results/me/group-codes/${code.id}/image?version=${code.version}` : null }
    }
    const center = application.preferences[0]?.center
    const final = application.finalResult
    return { batchId: application.batchId, batchName: application.batch.name, center: center ? { id: center.id, name: center.name } : null,
      stages: application.publishedStageResults.sort((a, b) => a.publication.round - b.publication.round).map(item => ({
        round: item.publication.round, outcome: item.outcome, publishedAt: item.publication.publishedAt.toISOString(),
        groupCode: item.outcome === 'PASSED' ? reference(item.centerIdAtPublication, item.publication.round) : null,
      })),
      finalGroupCode: final?.decision === 'ADMITTED' && final.finalCenter ? reference(final.finalCenter.id, final.finalCenter.slug === BAIZE_CENTER_SLUG ? 3 : 1) : null,
    }
  }
}

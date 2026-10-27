import 'reflect-metadata'
import { describe, expect, it, vi } from 'vitest'
import { MemberStageResultsService } from '../src/assessments/member-stage-results.service'
import { RoundGroupCodeService } from '../src/assessments/round-group-code.service'

const source = { id: 'source', slug: 'new-media', name: 'New Media' }
const baize = { id: 'baize', slug: 'baize-development', name: 'Baize' }
const target = { id: 'target', slug: 'ordinary-target', name: 'Target' }
const publishedAt = new Date('2026-10-15T10:00:00.000Z')
type Center = typeof source
const stage = (round: number, outcome: 'PASSED' | 'FAILED', center: Center) => ({
  publication: { round, publishedAt }, outcome, center, centerIdAtPublication: center.id,
})
const transfer = (published = true) => ({
  id: 'transfer', fromCenterId: source.id, toCenterId: baize.id,
  fromCenter: source, toCenter: baize, entryRound: 2, baizeDirection: 'BACKEND_ARCHITECTURE' as const,
  publicationItem: published ? { publication: { round: 1, publishedAt } } : null,
})
const adjustment = () => ({ decision: 'ADMITTED', targetCenter: target, createdAt: publishedAt })
const finalResult = (decision = 'ADMITTED', finalCenter: Center | null = baize) => ({ decision, finalCenter, publishedAt })
function application(firstCenter = source) {
  return {
    id: 'application', batchId: 'batch', status: 'PROCESSING', acceptsAdjustment: true,
    batch: { id: 'batch', name: 'Closed batch', lifecycleStatus: 'CLOSED', assessment: { currentRound: 2, status: 'ASSESSING' } },
    preferences: [{ rank: 'FIRST', centerId: firstCenter.id, center: firstCenter }],
    roundResults: [] as Array<{ round: number; outcome: string }>,
    publishedStageResults: [] as Array<ReturnType<typeof stage>>,
    publishedAssessmentTransfers: [] as Array<{
      publication: { round: number; publishedAt: Date }; transferId: string; fromCenterSnapshot: Center;
      toCenterSnapshot: Center; toCenterId: string; entryRound: number; baizeDirection: string;
    }>,
    assessmentTransfer: null as ReturnType<typeof transfer> | null,
    adjustmentDecision: null as ReturnType<typeof adjustment> | null,
    finalResult: null as ReturnType<typeof finalResult> | null,
    baizeDirection: 'UI_UX_DESIGN',
  }
}
function inbound(published = true) {
  const candidate = application()
  candidate.assessmentTransfer = transfer(published)
  candidate.roundResults = [{ round: 1, outcome: 'FAILED' }]
  if (published) {
    candidate.publishedStageResults = [stage(1, 'FAILED', source)]
    candidate.publishedAssessmentTransfers = [{
      publication: { round: 1, publishedAt }, transferId: 'transfer', fromCenterSnapshot: source,
      toCenterSnapshot: baize, toCenterId: baize.id, entryRound: 2, baizeDirection: 'BACKEND_ARCHITECTURE',
    }]
  }
  return candidate
}
const codes = [source, target, baize].flatMap(center => (center === baize ? [1, 2, 3] : [1]).map(round => ({
  id: `${center.id}-${round}`, centerId: center.id, round, version: 1,
  asset: { status: 'READY', purpose: 'ASSESSMENT_GROUP_CODE' },
})))
function serviceWith(candidate: ReturnType<typeof application>, availableCodes = codes) {
  const prisma = {
    recruitmentApplication: { findFirst: vi.fn().mockResolvedValue(candidate) },
    recruitmentRoundGroupCode: { findMany: vi.fn().mockResolvedValue(availableCodes) },
  }
  return new MemberStageResultsService(prisma as never)
}
const qr = (center: Center, round: number) => ({
  id: `${center.id}-${round}`, round, status: 'READY',
  imageUrl: `/api/v1/recruitment/results/me/group-codes/${center.id}-${round}/image?version=1`,
})

describe('member published routing and join group', () => {
  it('uses Baize round-one entry QR while an inbound member awaits actual assessment round two', async () => {
    const service = serviceWith(inbound(), codes.filter(code => code.centerId !== baize.id || code.round === 1))
    const context = await service.context('member')
    expect(context.assessmentTransfer).toMatchObject({ entryRound: 2, entryGroupCode: qr(baize, 1) })
    expect(context.currentRouting).toMatchObject({ type: 'BAIZE_TRANSFER', center: baize, round: 2, groupCode: qr(baize, 1) })
    expect(context.stages).toMatchObject([{ round: 1, outcome: 'FAILED', center: source, groupCode: null }])
    const legacy = await service.list('member')
    expect(legacy.entryGroupCode).toMatchObject(qr(baize, 1))
    expect(legacy.currentRouting).toEqual(context.currentRouting)
  })

  it('keeps the latest published passed QR for an original Baize member awaiting the next round', async () => {
    const candidate = application(baize)
    candidate.publishedStageResults = [stage(1, 'PASSED', baize)]
    candidate.roundResults = [{ round: 1, outcome: 'PASSED' }, { round: 2, outcome: 'FAILED' }]
    const context = await serviceWith(candidate).context('member')
    expect(context.currentRouting).toMatchObject({ type: 'PASSED_CONTINUE', center: baize, round: 2, groupCode: qr(baize, 1) })
  })

  it.each([false, true])('uses the published round-two QR while waiting for round three (transfer=%s)', async isTransfer => {
    const candidate = isTransfer ? inbound() : application(baize)
    candidate.publishedStageResults.push(stage(2, 'PASSED', baize))
    if (!isTransfer) candidate.publishedStageResults.unshift(stage(1, 'PASSED', baize))
    const context = await serviceWith(candidate).context('member')
    expect(context.currentRouting).toMatchObject({ center: baize, round: 3, groupCode: qr(baize, 2) })
  })

  it.each([false, true])('stops current success routing after a published actual Baize failure (transfer=%s)', async isTransfer => {
    const candidate = isTransfer ? inbound() : application(baize)
    if (!isTransfer) candidate.publishedStageResults.push(stage(1, 'PASSED', baize))
    candidate.publishedStageResults.push(stage(2, 'FAILED', baize))
    const context = await serviceWith(candidate).context('member')
    expect(context.currentRouting).toBeNull()
    expect(context.stages.at(-1)).toMatchObject({ round: 2, outcome: 'FAILED', groupCode: null })
    if (isTransfer) expect(context.assessmentTransfer?.entryGroupCode).toMatchObject(qr(baize, 1))
  })

  it('keeps an unpublished inbound transfer hidden', async () => {
    const context = await serviceWith(inbound(false)).context('member')
    expect(context.assessmentTransfer).toBeNull()
    expect(context.currentRouting).toBeNull()
  })

  it('keeps ordinary adjustment hidden before its failure is published', async () => {
    const candidate = application()
    candidate.roundResults = [{ round: 1, outcome: 'FAILED' }]
    candidate.adjustmentDecision = adjustment()
    const context = await serviceWith(candidate).context('member')
    expect(context.adjustment).toBeNull()
    expect(context.currentRouting).toBeNull()
  })

  it('does not reveal a later adjustment against the original transfer failure before actual Baize failure publication', async () => {
    const candidate = inbound()
    candidate.roundResults.push({ round: 2, outcome: 'FAILED' })
    candidate.adjustmentDecision = adjustment()
    const context = await serviceWith(candidate).context('member')
    expect(context.adjustment).toBeNull()
    expect(context.currentRouting).toMatchObject({ type: 'BAIZE_TRANSFER', center: baize, round: 2, groupCode: qr(baize, 1) })
  })

  it('projects a published ordinary adjustment over the original failed stage', async () => {
    const candidate = application()
    candidate.publishedStageResults = [stage(1, 'FAILED', source)]
    candidate.adjustmentDecision = adjustment()
    const context = await serviceWith(candidate).context('member')
    expect(context.adjustment).toMatchObject({ decision: 'ADMITTED', targetCenter: target, finalPublished: false })
    expect(context.currentRouting).toMatchObject({ type: 'ADJUSTED', center: target, round: 1, groupCode: qr(target, 1) })
    expect(context.stages[0]).toMatchObject({ outcome: 'FAILED', groupCode: null, center: source })
  })

  it('projects a later ordinary adjustment after actual Baize failure publication', async () => {
    const candidate = inbound()
    candidate.publishedStageResults.push(stage(2, 'FAILED', baize))
    candidate.adjustmentDecision = adjustment()
    const context = await serviceWith(candidate).context('member')
    expect(context.currentRouting).toMatchObject({ type: 'ADJUSTED', center: target, round: 1, groupCode: qr(target, 1) })
  })

  it('uses the published admitted final center and its applicable QR', async () => {
    const candidate = inbound()
    candidate.publishedStageResults.push(stage(2, 'PASSED', baize), stage(3, 'PASSED', baize))
    candidate.finalResult = finalResult()
    const service = serviceWith(candidate)
    expect((await service.context('member')).currentRouting).toMatchObject({ center: baize, round: 3, groupCode: qr(baize, 3) })
    expect((await service.list('member')).finalGroupCode).toMatchObject(qr(baize, 3))
  })

  it('gives an admitted final center authority over a stale adjustment target', async () => {
    const candidate = application()
    candidate.publishedStageResults.push(stage(1, 'FAILED', source))
    candidate.adjustmentDecision = adjustment()
    candidate.finalResult = finalResult('ADMITTED', source)
    expect((await serviceWith(candidate).context('member')).currentRouting).toMatchObject({ center: source, round: 1, groupCode: qr(source, 1) })
  })

  it('does not project a stale accepted target after a published final rejection', async () => {
    const candidate = inbound()
    candidate.adjustmentDecision = adjustment()
    candidate.finalResult = finalResult('NOT_ADMITTED', null)
    const service = serviceWith(candidate)
    expect((await service.context('member')).currentRouting).toBeNull()
    const legacy = await service.list('member')
    expect(legacy.currentRouting).toBeNull()
    expect(legacy.finalGroupCode).toBeNull()
  })
})

describe('published inbound QR authorization', () => {
  it.each([1, 2])('limits the transfer entry authorization to the round-one join QR (requested round=%s)', async round => {
    const code = { id: `baize-${round}`, batchId: 'batch', centerId: baize.id, center: baize, round, version: 1,
      asset: { status: 'READY', purpose: 'ASSESSMENT_GROUP_CODE', objectKey: 'raw', safeObjectKey: 'safe' } }
    const prisma = {
      recruitmentRoundGroupCode: { findUnique: vi.fn().mockResolvedValue(code) },
      recruitmentRoundPublicationItem: { findFirst: vi.fn().mockResolvedValue(null) },
      recruitmentFinalResult: { findFirst: vi.fn().mockResolvedValue(null) },
      recruitmentAssessmentTransferPublicationItem: { findFirst: vi.fn(async ({ where }) => {
        const matchesEntry = where.entryRound === 2 || where.OR?.some((entry: { entryRound: number }) => entry.entryRound === 2)
        return matchesEntry ? { transferId: 'published-transfer' } : null
      }) },
      recruitmentApplication: { findFirst: vi.fn().mockResolvedValue(null) },
    }
    const bytes = Buffer.from('published entry image')
    const storage = { readObject: vi.fn().mockResolvedValue(bytes) }
    const service = new RoundGroupCodeService(prisma as never, {} as never, storage as never)
    if (round === 1) expect(await service.memberImage('member', code.id, 1)).toBe(bytes)
    else await expect(service.memberImage('member', code.id, 1)).rejects.toMatchObject({ code: 'GROUP_CODE_NOT_FOUND', status: 404 })
  })

  it.each([
    { published: false, rejectedFinal: false },
    { published: true, rejectedFinal: false },
    { published: true, rejectedFinal: true },
  ])('authorizes an ordinary adjustment target only after its actual Baize failure publication ($published) with no rejected final ($rejectedFinal)', async ({ published, rejectedFinal }) => {
    const code = { id: 'target-1', batchId: 'batch', centerId: target.id, center: target, round: 1, version: 1,
      asset: { status: 'READY', purpose: 'ASSESSMENT_GROUP_CODE', objectKey: 'raw', safeObjectKey: 'safe' } }
    const publishedFailures = published ? [1, 2] : [1]
    const prisma = {
      recruitmentRoundGroupCode: { findUnique: vi.fn().mockResolvedValue(code) },
      recruitmentRoundPublicationItem: { findFirst: vi.fn().mockResolvedValue(null) },
      recruitmentFinalResult: { findFirst: vi.fn().mockResolvedValue(null) },
      recruitmentAssessmentTransferPublicationItem: { findFirst: vi.fn().mockResolvedValue(null) },
      recruitmentApplication: { findFirst: vi.fn(async ({ where }) => {
        if (rejectedFinal && where.finalResult?.is === null) return null
        const branches = where.OR ?? [where]
        return branches.some((branch: { assessmentTransfer?: { is?: null }; publishedStageResults: { some: { publication: { round?: number | { in: number[] } } } } }) => {
          if (branch.assessmentTransfer?.is === null) return false
          const round = branch.publishedStageResults.some.publication.round
          return publishedFailures.some(value => round === undefined || (typeof round === 'number' ? value === round : round.in.includes(value)))
        }) ? { id: 'inbound-application' } : null
      }) },
    }
    const bytes = Buffer.from('ordinary adjusted target image')
    const service = new RoundGroupCodeService(prisma as never, {} as never, { readObject: vi.fn().mockResolvedValue(bytes) } as never)
    if (published && !rejectedFinal) expect(await service.memberImage('member', code.id, 1)).toBe(bytes)
    else await expect(service.memberImage('member', code.id, 1)).rejects.toMatchObject({ code: 'GROUP_CODE_NOT_FOUND', status: 404 })
  })
})

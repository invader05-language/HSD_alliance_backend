import { Inject, Injectable } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import { PrismaService } from '../prisma/prisma.service'
import { AuditService } from '../audit/audit.service'
import { readLiveAdmin } from '../auth/live-admin'
import { DomainError } from '../common/errors/domain-error'
import { OBJECT_STORAGE_PORT, type ObjectStoragePort } from '../storage/object-storage.port'
import { assertRound } from './round-publication.service'
import { BAIZE_CENTER_SLUG } from '../recruitment/recruitment.constants'
import type { BindRoundGroupCodeDto } from './dto/bind-round-group-code.dto'

export const GROUP_CODE_PURPOSE = 'ASSESSMENT_GROUP_CODE'
@Injectable()
export class RoundGroupCodeService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, @Inject(OBJECT_STORAGE_PORT) private readonly storage: ObjectStoragePort) {}
  authorizeUpload(actorId: string, batchId: string, centerId: string, round: number) { return this.scope(this.prisma, actorId, batchId, centerId, round) }
  async scope(tx: Prisma.TransactionClient | PrismaService, actorId: string, batchId: string, centerId: string, round: number) {
    assertRound(round)
    const actor = await readLiveAdmin(tx, actorId)
    if (actor.adminLevel !== 'OWNER' && actor.adminCenterId !== centerId) throw new DomainError('ASSESSMENT_CENTER_SCOPE_FORBIDDEN', 'Center is outside administrator scope', 403)
    const batch = await tx.recruitmentBatch.findUnique({ where: { id: batchId }, select: { id: true } })
    const center = await tx.center.findUnique({ where: { id: centerId } })
    if (!batch || !center) throw this.notFound()
    if (round > 1 && center.slug !== BAIZE_CENTER_SLUG) throw new DomainError('ASSESSMENT_ROUND_NOT_APPLICABLE', 'Only Baize has later rounds', 422)
    const applies = await tx.recruitmentBatchOpenCenter.findUnique({ where: { batchId_centerId: { batchId, centerId } } })
    if (!applies && !await tx.recruitmentApplicationPreference.findFirst({ where: { centerId, application: { batchId } } })
      && !await tx.recruitmentFinalResult.findFirst({ where: { batchId, finalCenterId: centerId } })
      && !await tx.recruitmentAssessmentTransfer.findFirst({ where: { batchId, toCenterId: centerId } })) throw this.notFound()
    return center
  }
  async list(actorId: string, batchId: string, includeUploadMetadata = false) {
    const actor = await readLiveAdmin(this.prisma, actorId)
    const batch = await this.prisma.recruitmentBatch.findUnique({ where: { id: batchId }, include: { openCenters: { include: { center: true } } } })
    if (!batch) throw this.notFound()
    const extra = await this.prisma.center.findMany({ where: { OR: [
      { recruitmentPreferences: { some: { application: { batchId } } } }, { recruitmentFinalResults: { some: { batchId } } },
      { assessmentTransfersTo: { some: { batchId } } },
    ] } })
    const centers = [...new Map([...batch.openCenters.map(c => c.center), ...extra].map(c => [c.id, c])).values()]
      .filter(c => actor.adminLevel === 'OWNER' || c.id === actor.adminCenterId)
    const codes = await this.prisma.recruitmentRoundGroupCode.findMany({ where: { batchId, centerId: { in: centers.map(c => c.id) } }, include: { asset: true } })
    return { batchId, centers: centers.map(c => ({ id: c.id, name: c.name, slug: c.slug, rounds: Array.from({ length: c.slug === BAIZE_CENTER_SLUG ? 3 : 1 }, (_, i) => {
      const code = codes.find(code => code.centerId === c.id && code.round === i + 1)
      return { id: code?.id ?? null, round: i + 1, version: code?.version ?? 0, status: code?.asset?.status === 'READY' ? 'READY' : 'MISSING',
        ...(includeUploadMetadata ? { uploadId: code?.asset?.uploadId ?? null, updatedAt: code?.updatedAt.toISOString() ?? null } : {}),
        imageUrl: code?.asset?.status === 'READY' ? `/api/v1/admin/recruitment/batches/${batchId}/centers/${c.id}/assessment-rounds/${i + 1}/group-code/image?version=${code.version}` : null }
    }) })) }
  }
  async bind(actor: { id: string; requestId: string }, batchId: string, centerId: string, round: number, input: BindRoundGroupCodeDto) {
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM recruitment_batches WHERE id = ${batchId}::uuid FOR UPDATE`
      await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${actor.id}::uuid FOR UPDATE`
      await this.scope(tx, actor.id, batchId, centerId, round)
      const current = await tx.recruitmentRoundGroupCode.findUnique({ where: { batchId_centerId_round: { batchId, centerId, round } } })
      if ((current?.version ?? 0) !== input.expectedVersion) throw new DomainError('GROUP_CODE_VERSION_CONFLICT', 'Refresh the group code configuration', 409)
      let assetId: string | null = null
      if (input.uploadId !== null) {
        const upload = await tx.upload.findUnique({ where: { id: input.uploadId }, include: { asset: true } })
        if (!upload || upload.purpose !== GROUP_CODE_PURPOSE || upload.centerId !== centerId || upload.groupCodeBatchId !== batchId || upload.groupCodeRound !== round
          || upload.status !== 'READY' || upload.asset?.status !== 'READY' || upload.asset.purpose !== GROUP_CODE_PURPOSE) {
          throw new DomainError('GROUP_CODE_NOT_READY', 'A ready image uploaded for this exact configuration is required', 409)
        }
        assetId = upload.asset.id
      }
      const saved = await tx.recruitmentRoundGroupCode.upsert({ where: { batchId_centerId_round: { batchId, centerId, round } },
        create: { batchId, centerId, round, assetId, updatedBy: actor.id }, update: { assetId, updatedBy: actor.id, version: { increment: 1 } } })
      await this.audit.record(tx, { actorAccountId: actor.id, actorType: 'ACCOUNT', action: assetId ? 'recruitment.group-code.bound' : 'recruitment.group-code.removed', targetType: 'RecruitmentRoundGroupCode', targetId: saved.id,
        after: { batchId, centerId, round, version: saved.version }, requestId: actor.requestId })
      return { id: saved.id, round, version: saved.version, status: assetId ? 'READY' : 'MISSING', imageUrl: assetId ? `/api/v1/admin/recruitment/batches/${batchId}/centers/${centerId}/assessment-rounds/${round}/group-code/image?version=${saved.version}` : null }
    }, { timeout: 15_000 })
  }
  async adminImage(actorId: string, batchId: string, centerId: string, round: number, version?: number) {
    await this.scope(this.prisma, actorId, batchId, centerId, round)
    const code = await this.prisma.recruitmentRoundGroupCode.findUnique({ where: { batchId_centerId_round: { batchId, centerId, round } }, include: { asset: true } })
    return this.image(code, version)
  }
  async memberImage(personId: string, groupCodeId: string, version: number) {
    const code = await this.prisma.recruitmentRoundGroupCode.findUnique({ where: { id: groupCodeId }, include: { asset: true, center: true } })
    if (!code) throw this.notFound()
    const stage = await this.prisma.recruitmentRoundPublicationItem.findFirst({ where: { personId, centerIdAtPublication: code.centerId, outcome: 'PASSED', publication: { batchId: code.batchId, round: code.round } } })
    const final = code.round === (code.center.slug === BAIZE_CENTER_SLUG ? 3 : 1)
      ? await this.prisma.recruitmentFinalResult.findFirst({ where: { personId, batchId: code.batchId, decision: 'ADMITTED', finalCenterId: code.centerId } }) : null
    const entry = code.round === 1
      ? await this.prisma.recruitmentAssessmentTransferPublicationItem.findFirst({ where: {
          personId,
          toCenterId: code.centerId,
          publication: { batchId: code.batchId, round: 1 },
          entryRound: 2,
        } })
      : null
    const adjustment = code.round === 1
      ? await this.prisma.recruitmentApplication.findFirst({
          where: {
            batchId: code.batchId,
            personId,
            status: { in: ['SUBMITTED', 'PROCESSING', 'COMPLETED'] },
            adjustmentDecision: { is: { decision: 'ADMITTED', targetCenterId: code.centerId } },
            finalResult: { is: null },
            OR: [
              { assessmentTransfer: { is: null }, publishedStageResults: { some: { outcome: 'FAILED', publication: { batchId: code.batchId } } } },
              { assessmentTransfer: { isNot: null }, publishedStageResults: { some: { outcome: 'FAILED', publication: { batchId: code.batchId, round: { in: [2, 3] } } } } },
            ],
          },
          select: { id: true },
        })
      : null
    if (!stage && !final && !entry && !adjustment) throw this.notFound()
    return this.image(code, version)
  }
  private async image(code: { version: number; asset: { status: string; purpose: string | null; objectKey: string; safeObjectKey: string } | null } | null, version?: number) {
    if (!code) throw this.notFound()
    if (version !== undefined && (!Number.isInteger(version) || version !== code.version)) throw new DomainError('GROUP_CODE_IMAGE_VERSION_STALE', 'Refresh the image reference', 409)
    if (!code.asset || code.asset.status !== 'READY' || code.asset.purpose !== GROUP_CODE_PURPOSE) throw this.notFound()
    return this.storage.readObject(code.asset.safeObjectKey)
  }
  private notFound() { return new DomainError('GROUP_CODE_NOT_FOUND', 'Group code is unavailable', 404) }
}

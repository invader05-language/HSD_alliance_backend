import { Injectable } from '@nestjs/common'
import { ContentStatus, Prisma, RecruitmentPreferenceRank } from '@prisma/client'
import { accountCapabilities } from '../auth/account-capabilities'
import { assessmentPath } from '../assessments/assessment-path'
import type { AuthenticatedAccount } from '../auth/guards/session.guard'
import { PrismaService } from '../prisma/prisma.service'
import { getEffectiveRecruitmentBatchStatus } from '../recruitment/recruitment-status'
import type {
  DashboardContentSummaryDto,
  DashboardRecruitmentContextDto,
  DashboardResponseDto,
  DashboardTaskDto,
  DashboardTargetDto,
  PortalDashboardSummaryDto,
  MediaDashboardSummaryDto,
} from './dto/dashboard-response.dto'

const applicationInclude = {
  preferences: { include: { center: true } },
  roundResults: true,
  adjustmentProposal: true,
  adjustmentDecision: true,
  assessmentTransfer: { include: { toCenter: true } },
} satisfies Prisma.RecruitmentApplicationInclude

const batchInclude = {
  openCenters: true,
  assessment: true,
  applications: { include: applicationInclude },
} satisfies Prisma.RecruitmentBatchInclude

type DashboardBatch = Prisma.RecruitmentBatchGetPayload<{ include: typeof batchInclude }>
type Capability = ReturnType<typeof accountCapabilities>[number]

const hasCapability = (capabilities: readonly string[], capability: string) => capabilities.includes(capability)

@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  snapshot(actor: AuthenticatedAccount, now = new Date()): Promise<DashboardResponseDto> {
    const capabilities = accountCapabilities(actor)
    return this.prisma.$transaction(async (tx) => {
      const center = actor.adminCenterId
        ? await tx.center.findUnique({ where: { id: actor.adminCenterId }, select: { name: true } })
        : null
      const recruitment = await this.recruitmentSummary(tx, actor, capabilities, now)
      const contentRead = await this.contentSummary(tx, actor, capabilities)
      const content = contentRead.summary
      const tasks = this.tasks(capabilities, recruitment, content)
      const media = await this.mediaSummary(tx, actor)
      const portal = capabilities.some((capability) => (
        capability === 'portal.configure' || capability === 'portal.publish'
      )) ? await this.portalSummary(tx) : null
      const warnings: DashboardResponseDto['warnings'] = []
      const contentReviewTarget: DashboardTargetDto = hasCapability(capabilities, 'content.review')
        ? { module: 'content', action: 'review' }
        : { module: 'content', action: 'list' }
      const contentPublishTarget: DashboardTargetDto = hasCapability(capabilities, 'content.publish')
        ? { module: 'content', action: 'publish' }
        : { module: 'content', action: 'list' }

      return {
        schemaVersion: 1,
        generatedAt: now.toISOString(),
        timezone: 'Asia/Shanghai',
        operator: {
          id: actor.id,
          name: actor.person.name,
          level: actor.adminLevel === 'OWNER' ? 'owner' : actor.adminLevel === 'ADMIN' ? 'admin' : 'member',
          centerRole: center ? `${center.name}负责人` : null,
          capabilities,
        },
        metrics: [
          {
            id: 'my-work', label: '待处理事项', value: tasks.length,
            detail: '当前账号可执行的优先事项',
            target: tasks[0]?.target ?? { module: 'recruitment', action: 'overview' },
          },
          {
            id: 'content-review',
            label: hasCapability(capabilities, 'content.review') ? '待审核内容' : '我的内容',
            value: hasCapability(capabilities, 'content.review') ? content.inReview : contentRead.visibleTotal,
            target: contentReviewTarget,
          },
          {
            id: 'content-publish', label: '待发布内容', value: content.pendingPublication,
            target: contentPublishTarget,
          },
          {
            id: 'system-warnings', label: '异常任务', value: 0,
            target: { module: 'content', action: 'list' },
          },
        ],
        tasks,
        recruitment,
        content,
        portal,
        media,
        warnings,
      }
    })
  }

  async portalSummary(tx: Prisma.TransactionClient): Promise<PortalDashboardSummaryDto> {
    const [document, publication] = await Promise.all([
      tx.portalConfigurationDocument.findUnique({
        where: { key: 'global' },
        select: { workingRevisionId: true, workingRevision: { select: { revisionNumber: true } } },
      }),
      tx.portalPublication.findUnique({
        where: { key: 'global' },
        select: { revisionId: true, revision: { select: { revisionNumber: true } } },
      }),
    ])
    return {
      draftRevision: document?.workingRevision?.revisionNumber ?? 0,
      publishedRevision: publication?.revision.revisionNumber ?? 0,
      isDirty: (document?.workingRevisionId ?? null) !== (publication?.revisionId ?? null),
    }
  }

  private async mediaSummary(tx: Prisma.TransactionClient, actor: AuthenticatedAccount): Promise<MediaDashboardSummaryDto> {
    const centerId = actor.adminLevel === 'OWNER' ? null : actor.adminCenterId
    const uploadWhere = centerId ? { centerId } : undefined
    const [total, processing, failed, reviewPending] = await Promise.all([
      tx.upload.count({ where: uploadWhere }),
      tx.upload.count({ where: { ...uploadWhere, status: { in: ['UPLOADING', 'PROCESSING'] } } }),
      tx.upload.count({ where: { ...uploadWhere, status: 'FAILED' } }),
      tx.upload.count({ where: { ...uploadWhere, asset: { status: 'REVIEW_PENDING' } } }),
    ])
    return { total, processing, failed, reviewPending }
  }

  private async recruitmentSummary(
    tx: Prisma.TransactionClient,
    actor: AuthenticatedAccount,
    capabilities: readonly Capability[],
    now: Date,
  ): Promise<DashboardRecruitmentContextDto | null> {
    const centerId = actor.adminLevel === 'OWNER' ? null : actor.adminCenterId
    const batches = await tx.recruitmentBatch.findMany({
      where: centerId ? { OR: [
        { openCenters: { some: { centerId } } },
        { assessmentTransfers: { some: { toCenterId: centerId } } },
      ] } : undefined,
      include: {
        openCenters: true,
        assessment: true,
        applications: {
          where: centerId ? { OR: [
            { preferences: { some: { rank: RecruitmentPreferenceRank.FIRST, centerId } } },
            { assessmentTransfer: { is: { toCenterId: centerId } } },
          ] } : undefined,
          include: applicationInclude,
        },
      },
    })
    const selected = this.selectBatch(batches, now, centerId)
    if (!selected) return null
    const assessment = this.assessment(selected.batch, centerId)
    const target = (action: DashboardTargetDto['action']): DashboardTargetDto => ({
      module: 'recruitment', action, resourceType: 'batch', resourceId: selected.batch.id,
    })
    const actions: DashboardRecruitmentContextDto['actions'] = []
    if (hasCapability(capabilities, 'recruitment.batch.manage')) {
      actions.push({ capability: 'recruitment.batch.manage', target: target('manage') })
    }
    if (selected.selection !== 'upcoming' && hasCapability(capabilities, 'recruitment.assessment.edit')) {
      actions.push({ capability: 'recruitment.assessment.edit', target: target('assess') })
    }
    if (assessment.canPublish && hasCapability(capabilities, 'recruitment.result.publish')) {
      actions.push({ capability: 'recruitment.result.publish', target: target('publish-results') })
    }
    return {
      selection: selected.selection,
      batch: {
        id: selected.batch.id,
        name: selected.batch.name,
        status: getEffectiveRecruitmentBatchStatus(selected.batch, now).status,
        startAt: selected.batch.startAt.toISOString(),
        endAt: selected.batch.endAt.toISOString(),
      },
      applicationCount: selected.batch.applications.filter(application => !centerId || application.preferences.some(preference => (
        preference.rank === RecruitmentPreferenceRank.FIRST && preference.centerId === centerId
      ))).length,
      assessment,
      actions,
    }
  }

  private selectBatch(batches: DashboardBatch[], now: Date, centerId: string | null): {
    batch: DashboardBatch
    selection: DashboardRecruitmentContextDto['selection']
  } | null {
    const effective = batches.map((batch) => ({
      batch,
      status: getEffectiveRecruitmentBatchStatus(batch, now).status,
      assessment: this.assessment(batch, centerId),
    }))
    const newestStart = (left: typeof effective[number], right: typeof effective[number]) => (
      right.batch.startAt.getTime() - left.batch.startAt.getTime()
      || left.batch.id.localeCompare(right.batch.id)
    )
    const open = effective.filter((entry) => entry.status === 'open').sort(newestStart)[0]
    if (open) return { batch: open.batch, selection: 'open' }
    const paused = effective.filter((entry) => entry.status === 'paused').sort(newestStart)[0]
    if (paused) return { batch: paused.batch, selection: 'paused' }
    const unfinished = effective
      .filter((entry) => entry.status === 'closed')
      .filter((entry) => (entry.batch.assessment?.status === 'ASSESSING'
          && entry.batch.applications.some(application => application.status !== 'WITHDRAWN'))
        || entry.assessment.pending > 0
        || entry.assessment.adjustmentPending > 0
        || entry.assessment.canPublish)
      .sort((left, right) => right.batch.endAt.getTime() - left.batch.endAt.getTime()
        || left.batch.id.localeCompare(right.batch.id))[0]
    if (unfinished) return { batch: unfinished.batch, selection: 'unfinished-work' }
    const upcoming = effective
      .filter((entry) => entry.status === 'upcoming')
      .sort((left, right) => left.batch.startAt.getTime() - right.batch.startAt.getTime()
        || left.batch.id.localeCompare(right.batch.id))[0]
    return upcoming ? { batch: upcoming.batch, selection: 'upcoming' } : null
  }

  private assessment(batch: DashboardBatch, centerId: string | null) {
    const currentRound = batch.assessment?.currentRound ?? 1
    const active = batch.applications.filter((application) => application.status !== 'WITHDRAWN'
      && application.preferences.some(preference => preference.rank === RecruitmentPreferenceRank.FIRST))
      .filter(application => !centerId || assessmentPath(application).center.id === centerId)
    let pending = 0
    let adjustmentPending = 0
    for (const application of active) {
      const path = assessmentPath(application)
      if (path.applies(currentRound) && !path.priorFailed(currentRound) && !path.priorPassed(currentRound)) {
        pending += 1
        continue
      }
      if (path.failed) {
        if (application.acceptsAdjustment && !application.adjustmentDecision) adjustmentPending += 1
        continue
      }
      if (path.applies(currentRound) && !path.result(currentRound)) pending += 1
    }
    return {
      total: active.length,
      pending,
      adjustmentPending,
      canPublish: batch.assessment?.status === 'READY_TO_PUBLISH'
        && pending === 0
        && adjustmentPending === 0,
    }
  }

  private async contentSummary(
    tx: Prisma.TransactionClient,
    actor: AuthenticatedAccount,
    capabilities: readonly Capability[],
  ): Promise<{ summary: DashboardContentSummaryDto; visibleTotal: number }> {
    const centerId = actor.adminLevel === 'OWNER' ? null : actor.adminCenterId
    const documents = await tx.contentDocument.findMany({
      where: centerId ? { centerId } : undefined,
      include: { workingRevision: { select: { title: true } } },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    })
    return {
      visibleTotal: documents.length,
      summary: {
        inReview: hasCapability(capabilities, 'content.review')
          ? documents.filter((document) => document.status === ContentStatus.REVIEW).length
          : 0,
        pendingPublication: hasCapability(capabilities, 'content.publish')
          ? documents.filter((document) => document.status === ContentStatus.PENDING_PUBLICATION).length
          : 0,
        recent: documents.slice(0, 4).map((document) => ({
          id: document.id,
          kind: document.kind.toLowerCase() as 'flash' | 'article' | 'notice',
          title: document.workingRevision?.title ?? document.slug,
          status: this.contentStatus(document.status),
          updatedAt: document.updatedAt.toISOString(),
          target: { module: 'content', action: 'view', resourceType: 'content', resourceId: document.id },
        })),
      },
    }
  }

  private contentStatus(status: ContentStatus) {
    if (status === ContentStatus.REVIEW) return 'in-review' as const
    if (status === ContentStatus.PENDING_PUBLICATION) return 'pending-publication' as const
    if (status === ContentStatus.OFFLINE) return 'unpublished' as const
    return status.toLowerCase() as 'draft' | 'published'
  }

  private tasks(
    capabilities: readonly Capability[],
    recruitment: DashboardRecruitmentContextDto | null,
    content: DashboardContentSummaryDto,
  ): DashboardTaskDto[] {
    const tasks: DashboardTaskDto[] = []
    if (recruitment?.assessment.pending && hasCapability(capabilities, 'recruitment.assessment.edit')) {
      tasks.push({
        id: `recruitment-assessment-${recruitment.batch.id}`,
        title: '完成当前招新考核',
        meta: `${recruitment.batch.name}仍有 ${recruitment.assessment.pending} 人待处理`,
        priority: 'urgent',
        capability: 'recruitment.assessment.edit',
        target: {
          module: 'recruitment', action: 'assess', resourceType: 'batch', resourceId: recruitment.batch.id,
        },
      })
    }
    if (recruitment?.assessment.canPublish && hasCapability(capabilities, 'recruitment.result.publish')) {
      tasks.push({
        id: `recruitment-publish-${recruitment.batch.id}`,
        title: '发布招新结果',
        meta: recruitment.batch.name,
        priority: 'urgent',
        capability: 'recruitment.result.publish',
        target: {
          module: 'recruitment', action: 'publish-results', resourceType: 'batch', resourceId: recruitment.batch.id,
        },
      })
    }
    if (content.inReview && hasCapability(capabilities, 'content.review')) {
      tasks.push({
        id: 'content-review', title: '审核门户内容', meta: `${content.inReview} 条内容等待审核`,
        priority: 'warning', capability: 'content.review', target: { module: 'content', action: 'review' },
      })
    }
    if (content.pendingPublication && hasCapability(capabilities, 'content.publish')) {
      tasks.push({
        id: 'content-publish', title: '发布已审核内容', meta: `${content.pendingPublication} 条内容待发布`,
        priority: 'warning', capability: 'content.publish', target: { module: 'content', action: 'publish' },
      })
    }
    return tasks
  }
}

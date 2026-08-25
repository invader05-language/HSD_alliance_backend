import { Injectable } from '@nestjs/common'
import { ContentKind, ContentStatus, Prisma } from '@prisma/client'
import { PrismaService } from '../prisma/prisma.service'
import type { ListPublicTimelineDto, PublicTimelineKind } from './dto/public-timeline.dto'

type TimelineItem = {
  entityType: PublicTimelineKind
  slug: string
  title: string
  summary: string | null
  publishedAt: string | null
  eventAt: string | null
  available: true
  media?: Record<string, unknown> | null
  to: string
}

@Injectable()
export class PublicTimelineService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: ListPublicTimelineDto, now = new Date()) {
    const page = query.page ?? 1
    const pageSize = query.pageSize ?? 12
    const take = page * pageSize
    const contentKinds = query.kind === 'article'
      ? [ContentKind.ARTICLE]
      : query.kind === 'notice'
        ? [ContentKind.NOTICE]
        : [ContentKind.ARTICLE, ContentKind.NOTICE]
    const includeActivities = query.kind === undefined || query.kind === 'activity'
    const includeContent = query.kind === undefined || query.kind === 'article' || query.kind === 'notice'

    const contentWhere: Prisma.ContentDocumentWhereInput = {
      status: { not: ContentStatus.OFFLINE },
      kind: { in: contentKinds },
      publishedRevisionId: { not: null },
      publishedRevision: { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
    }
    const activityWhere: Prisma.ActivityWhereInput = {
      status: 'PUBLISHED',
      publishedRevisionId: { not: null },
    }

    const [contentCount, activityCount, contentRows, activityRows] = await Promise.all([
      includeContent ? this.prisma.contentDocument.count({ where: contentWhere }) : Promise.resolve(0),
      includeActivities ? this.prisma.activity.count({ where: activityWhere }) : Promise.resolve(0),
      includeContent
        ? this.prisma.contentDocument.findMany({ where: contentWhere, include: { publishedRevision: true }, orderBy: [{ publishedAt: 'desc' }, { slug: 'asc' }], take })
        : Promise.resolve([]),
      includeActivities
        ? this.prisma.activity.findMany({ where: activityWhere, include: { publishedRevision: true }, orderBy: [{ publishedRevision: { date: 'desc' } }, { slug: 'asc' }], take })
        : Promise.resolve([]),
    ])

    const contentItems: TimelineItem[] = contentRows.flatMap((document) => {
      const revision = document.publishedRevision
      if (!revision || (document.kind !== ContentKind.ARTICLE && document.kind !== ContentKind.NOTICE)) return []
      const kind = document.kind.toLowerCase() as 'article' | 'notice'
      return [{
        entityType: kind,
        slug: document.slug,
        title: revision.title,
        summary: revision.summary,
        publishedAt: document.publishedAt?.toISOString() ?? null,
        eventAt: null,
        available: true,
        to: `/updates/${document.slug}`,
      }]
    })
    const activityItems: TimelineItem[] = activityRows.flatMap((activity) => {
      const revision = activity.publishedRevision
      const snapshot = revision?.publicSnapshot
      if (!revision || !snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return []
      const value = snapshot as Record<string, unknown>
      const eventAt = this.toEventAt(value.date)
      return [{
        entityType: 'activity',
        slug: activity.slug,
        title: typeof value.title === 'string' ? value.title : revision.title,
        summary: typeof value.summary === 'string' ? value.summary : revision.summary,
        publishedAt: activity.publishedAt?.toISOString() ?? null,
        eventAt,
        available: true,
        media: this.recordOrNull(value.cover),
        to: `/activities/${activity.slug}`,
      }]
    })

    const items = [...contentItems, ...activityItems]
      .sort((left, right) => this.sortKey(right).localeCompare(this.sortKey(left)) || `${left.entityType}:${left.slug}`.localeCompare(`${right.entityType}:${right.slug}`))
      .slice((page - 1) * pageSize, page * pageSize)
    return { page, pageSize, total: contentCount + activityCount, items }
  }

  private sortKey(item: TimelineItem): string {
    return item.eventAt ?? item.publishedAt ?? ''
  }

  private toEventAt(value: unknown): string | null {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
    const parsed = new Date(`${value}T00:00:00.000Z`)
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
  }

  private recordOrNull(value: unknown): Record<string, unknown> | null {
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null
  }
}

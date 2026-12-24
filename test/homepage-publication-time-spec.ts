import 'reflect-metadata'
import { describe, expect, it, vi } from 'vitest'
import { ActivitiesService } from '../src/activities/activities.service'
import { GalleriesService } from '../src/galleries/galleries.service'
import { PortalService } from '../src/portal/portal.service'

const publishedAt = new Date('2026-08-03T08:00:00.000Z')
const snapshot = { slug: 'published', title: 'Published content', date: '2099-09-01', cover: { url: '/cover' }, details: [] }

function fixture(domain: 'activity' | 'gallery') {
  const row = {
    slug: snapshot.slug, status: 'PUBLISHED', publishedAt,
    publishedRevisionId: 'public-revision',
    publishedRevision: { publicSnapshot: { ...snapshot }, category: 'event_documentary', year: '2026', registrationEndAt: new Date('2099-09-01') },
    workingRevision: { title: 'Private unpublished edit', updatedAt: new Date('2099-01-01') },
    registrationOpen: false, registrationOverride: false,
  }
  const model = { findMany: vi.fn(async () => [row]), findFirst: vi.fn(async () => row), findUnique: vi.fn(async () => row), count: vi.fn(async () => 1) }
  const prisma = { [domain]: model, $transaction: (operations: Promise<unknown>[]) => Promise.all(operations) }
  const service = domain === 'activity'
    ? new ActivitiesService(prisma as any, {} as any, {} as any, {} as any, {} as any)
    : new GalleriesService(prisma as any, {} as any, {} as any)
  return { row, model, prisma, service }
}

describe.each(['activity', 'gallery'] as const)('%s public publication timestamp', (domain) => {
  it('adds the entity publication time to legacy snapshots in both list forms and detail', async () => {
    const { service, model } = fixture(domain)
    const full = await service.publicList()
    const paged = await service.publicList({ page: 1, pageSize: 12 })
    const detail = await service.publicDetail('published')
    for (const value of [full.items[0], paged.items[0], detail]) {
      expect(value).toMatchObject({ title: 'Published content', publishedAt: publishedAt.toISOString() })
      expect(value).not.toHaveProperty('workingRevision')
      expect(JSON.stringify(value)).not.toContain('Private unpublished edit')
    }
    expect(paged.items[0]).not.toHaveProperty('details')
    expect(model.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ status: 'PUBLISHED', publishedRevisionId: { not: null } }) }))
  })

  it('uses the last successful publication instead of draft edits or a stale timestamp inside a snapshot', async () => {
    const { service, row } = fixture(domain)
    Object.assign(row.publishedRevision.publicSnapshot, { publishedAt: '2000-01-01T00:00:00Z' })
    expect(await service.publicDetail('published')).toMatchObject({ publishedAt: publishedAt.toISOString(), title: snapshot.title })
    row.publishedAt = new Date('2026-08-05T08:00:00.000Z')
    row.publishedRevision.publicSnapshot.title = 'Republished content'
    expect(await service.publicDetail('published')).toMatchObject({ publishedAt: row.publishedAt.toISOString(), title: 'Republished content' })
  })

  it('returns null when the stored publication time is unknown and rejects unavailable details', async () => {
    const { service, row, model } = fixture(domain)
    Object.assign(row, { publishedAt: null })
    expect(await service.publicDetail('published')).toMatchObject({ publishedAt: null })
    model.findFirst.mockResolvedValueOnce(null as any)
    await expect(service.publicDetail('offline')).rejects.toMatchObject({ code: domain === 'activity' ? 'ACTIVITY_NOT_FOUND' : 'GALLERY_NOT_FOUND' })
    model.findMany.mockResolvedValueOnce([])
    expect((await service.publicList()).items).toEqual([])
  })
})

describe('homepage portal publication timestamp', () => {
  it('resolves publication time from each public entity and removes unavailable references', async () => {
    const activity = fixture('activity')
    const gallery = fixture('gallery')
    const configurationTime = new Date('2099-01-01T00:00:00.000Z')
    const prisma = {
      ...activity.prisma, ...gallery.prisma,
      portalPublication: { findUnique: vi.fn(async () => ({ publishedAt: configurationTime, revision: { entries: [
        { slot: 'ACTIVITIES', position: 1, entityType: 'ACTIVITY', sourceId: 'published' },
        { slot: 'GALLERY', position: 1, entityType: 'GALLERY', sourceId: 'published' },
      ], publishedVisuals: {} } })) },
    }
    const service = new PortalService(prisma as any, {} as any)
    const result = await service.publicPortal()
    expect(result.publishedAt).toBe(configurationTime.toISOString())
    expect(result.entries.map((entry) => entry.content)).toEqual([
      expect.objectContaining({ publishedAt: publishedAt.toISOString(), title: snapshot.title }),
      expect.objectContaining({ publishedAt: publishedAt.toISOString(), title: snapshot.title }),
    ])
    activity.row.workingRevision.title = 'Another private edit'
    expect((await service.publicPortal()).entries[0]?.content).toMatchObject({ title: snapshot.title, publishedAt: publishedAt.toISOString() })
    activity.row.status = 'OFFLINE'
    gallery.row.status = 'OFFLINE'
    expect((await service.publicPortal()).entries.map((entry) => entry.content)).toEqual([null, null])
  })
})

import { describe, expect, it, vi } from 'vitest'
import { ContentService } from '../src/content/content.service'

const actorId = '10000000-0000-4000-8000-000000000001'
const centerId = '10000000-0000-4000-8000-000000000002'

const liveOwner = {
  status: 'ENABLED', adminLevel: 'OWNER', adminCenterId: null, mustChangePassword: false,
}

const contentActor = {
  id: actorId, username: 'projection-owner', person: { name: 'Projection Owner' },
}

const contentDetail = {
  id: '10000000-0000-4000-8000-000000000003',
  publicId: '10000000-0000-4000-8000-000000000004',
  centerId,
  slug: 'projection-detail',
  kind: 'ARTICLE',
  status: 'DRAFT',
  version: 1,
  createdByAccountId: actorId,
  rejectionReason: null,
  publishedAt: null,
  offlineAt: null,
  offlineReason: null,
  createdAt: new Date('2038-01-01T00:00:00.000Z'),
  updatedAt: new Date('2038-01-01T00:00:00.000Z'),
  workingRevision: {
    revisionNumber: 1,
    title: 'Projection detail',
    summary: 'Projection summary',
    tag: null,
    internalTarget: null,
    expiresAt: null,
    blocks: [{ type: 'paragraph', text: 'Projection body' }],
    internalNote: 'Detail only',
  },
  publishedRevision: null,
}

function serviceWith(contentDocument: Record<string, unknown>) {
  const tx = {
    account: {
      findUnique: vi.fn().mockResolvedValue(liveOwner),
      findMany: vi.fn().mockResolvedValue([contentActor]),
    },
    contentDocument,
  }
  const prisma = {
    $transaction: vi.fn(async (operation: (client: typeof tx) => unknown) => operation(tx)),
  }
  return { service: new ContentService(prisma as never, {} as never, {} as never), tx }
}

describe('admin read Prisma projections', () => {
  it('selects only content summary fields for the paginated list query', async () => {
    const findMany = vi.fn().mockResolvedValue([])
    const { service } = serviceWith({ count: vi.fn().mockResolvedValue(0), findMany })

    await service.listAdminContent(actorId, { page: 1, pageSize: 20 })

    const query = findMany.mock.calls[0][0]
    expect(query).not.toHaveProperty('include')
    expect(query).toEqual(expect.objectContaining({
      select: expect.objectContaining({
        workingRevision: { select: { revisionNumber: true, title: true, summary: true } },
      }),
    }))
  })

  it('uses an explicit content detail select without revision persistence-only fields', async () => {
    const findUnique = vi.fn().mockResolvedValue(contentDetail)
    const { service } = serviceWith({ findUnique })

    await service.adminDetail(actorId, contentDetail.id)

    const query = findUnique.mock.calls[0][0]
    expect(query).not.toHaveProperty('include')
    expect(query).toEqual(expect.objectContaining({
      select: expect.objectContaining({
        workingRevision: { select: expect.objectContaining({ blocks: true, internalNote: true }) },
        publishedRevision: { select: { revisionNumber: true } },
      }),
    }))
    const revisionSelect = query.select.workingRevision.select
    expect(Object.keys(revisionSelect)).not.toEqual(expect.arrayContaining([
      'publishedBlocks', 'reserved', 'createdByAccountId', 'documentId',
    ]))
  })
})

import { describe, expect, it } from 'vitest'
import { ContentBlocksValidator } from '../src/content/dto/content-blocks.validator'
import { toPublicContent } from '../src/content/content.mapper'

describe('legacy published media compatibility', () => {
  it('preserves only same-origin immutable legacy images when an old published snapshot is missing', () => {
    const result = toPublicContent({
      id: 'document', publicId: 'public', centerId: null, slug: 'legacy-safe-image', kind: 'ARTICLE',
      status: 'PUBLISHED', version: 1, workingRevisionId: null, publishedRevisionId: 'revision',
      createdByAccountId: 'actor', reviewSubmittedAt: null, reviewSubmittedById: null,
      rejectionReason: null, approvedAt: null, approvedByAccountId: null,
      publishedAt: new Date('2030-01-01T00:00:00.000Z'), publishedByAccountId: null,
      offlineAt: null, offlineByAccountId: null, offlineReason: null,
      createdAt: new Date(), updatedAt: new Date(),
      publishedRevision: {
        id: 'revision', documentId: 'document', revisionNumber: 1, title: 'Legacy', summary: null,
        tag: null, internalTarget: null, expiresAt: null,
        blocks: [
          { type: 'image', url: '/images/legacy-public.jpg', alt: 'Legacy public image', caption: 'Kept' },
          { type: 'image', url: 'https://attacker.example/draft.jpg', alt: 'External draft' },
          { type: 'image', url: '/api/v1/admin/uploads/11111111-1111-4111-8111-111111111111/preview', alt: 'Private draft' },
          { type: 'image', url: '/images/../api/v1/admin/uploads/private.jpg', alt: 'Traversal draft' },
          { type: 'image', url: '/images/%2e%2e/api/v1/admin/uploads/private.jpg', alt: 'Encoded traversal draft' },
          { type: 'image', url: '/images/%252e%252e/api/v1/admin/uploads/private.jpg', alt: 'Double encoded traversal draft' },
          { type: 'image', url: '/images/banner%2f..%2fapi/private.jpg', alt: 'Encoded separator draft' },
          { type: 'paragraph', text: 'Legacy body' },
        ],
        publishedBlocks: null, internalNote: null, reserved: null, createdByAccountId: 'actor', createdAt: new Date(),
      },
    } as any)

    expect(result?.blocks).toEqual([
      { type: 'image', url: '/images/legacy-public.jpg', alt: 'Legacy public image', caption: 'Kept' },
      { type: 'paragraph', text: 'Legacy body' },
    ])
  })

  it('rejects every future editable image URL while accepting an attachment identifier', () => {
    const validator = new ContentBlocksValidator()
    expect(validator.validate([{ type: 'image', url: '/images/legacy-public.jpg', alt: 'Legacy' }])).toBe(false)
    expect(validator.validate([{
      type: 'image', attachmentId: '11111111-1111-4111-8111-111111111111', alt: 'Owned attachment',
    }])).toBe(true)
  })
})

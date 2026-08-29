import { describe, expect, it } from 'vitest'
import { classifyContentDiff, type ComparableContent } from '../scripts/compare-environment-content'

const item = (overrides: Partial<ComparableContent> = {}): ComparableContent => ({
  slug: 'qa-test-fill-article',
  kind: 'ARTICLE',
  status: 'PUBLISHED',
  title: '测试环境文章',
  summary: null,
  publishedAt: '2026-08-02T00:00:00.000Z',
  mediaReferenceIds: [],
  ...overrides,
})

describe('environment content comparison', () => {
  it('classifies QA-only records without relying on aggregate counts', () => {
    expect(classifyContentDiff([item()], [])).toEqual([
      expect.objectContaining({ slug: 'qa-test-fill-article', classification: 'TEST_ONLY' }),
    ])
  })

  it('reports an approved production record missing from test as a separate state', () => {
    expect(classifyContentDiff([], [item({ slug: 'approved-news', title: '正式新闻', status: 'PUBLISHED' })])).toEqual([
      expect.objectContaining({ slug: 'approved-news', classification: 'MISSING_IN_TEST' }),
    ])
  })

  it('detects field and media-reference drift for the same slug and kind', () => {
    expect(classifyContentDiff([item({ title: '测试版' })], [item({ title: '正式版', mediaReferenceIds: ['media-1'] })])).toEqual([
      expect.objectContaining({ classification: 'CONTENT_MISMATCH', changedFields: expect.arrayContaining(['title', 'media-reference']) }),
    ])
  })
})

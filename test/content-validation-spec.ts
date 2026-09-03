import { describe, expect, it } from 'vitest'
import { validateContentFields, type ContentValidationInput } from '../src/content/content-validation'

const base = (overrides: Partial<ContentValidationInput> = {}): ContentValidationInput => ({
  kind: 'article',
  title: '测试内容',
  summary: '',
  tag: '',
  internalTarget: '',
  blocks: [],
  ...overrides,
})

describe('content publication validation', () => {
  it('allows an incomplete article draft', () => {
    expect(() => validateContentFields(base(), { forPublication: false })).not.toThrow()
  })

  it('requires a meaningful body when publishing an article', () => {
    expect(() => validateContentFields(base(), { forPublication: true })).toThrowError(
      expect.objectContaining({ code: 'VALIDATION_FAILED' }),
    )
  })

  it('requires a meaningful body when publishing a flash', () => {
    expect(() => validateContentFields(base({
      kind: 'flash', tag: '通知', internalTarget: '/activities', blocks: [],
    }), { forPublication: true })).toThrowError(expect.objectContaining({ code: 'VALIDATION_FAILED' }))
  })
})

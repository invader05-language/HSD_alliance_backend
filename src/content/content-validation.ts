import { DomainError } from '../common/errors/domain-error'

export type ContentValidationKind = 'flash' | 'article' | 'notice'

export interface ContentValidationInput {
  kind: ContentValidationKind
  title: string
  summary?: string
  tag?: string
  internalTarget?: string
  blocks: readonly unknown[]
}

export function validateContentFields(
  input: ContentValidationInput,
  options: { forPublication?: boolean } = {},
) {
  const forPublication = options.forPublication ?? false
  if (!input.title?.trim()) {
    throw new DomainError('VALIDATION_FAILED', 'Content title is required', 400)
  }

  if (input.kind === 'flash') {
    if (forPublication && (!input.tag?.trim() || !input.internalTarget?.trim())) {
      throw new DomainError('VALIDATION_FAILED', 'Flash content requires tag and internalTarget before publication', 400)
    }
  } else if (input.tag?.trim() || input.internalTarget?.trim()) {
    throw new DomainError('VALIDATION_FAILED', 'Article and notice content cannot define tag or internalTarget', 400)
  }

  if (forPublication) {
    if (input.kind !== 'flash' && !input.summary?.trim()) {
      throw new DomainError('VALIDATION_FAILED', 'Article and notice content require a summary before publication', 400)
    }
    const hasTextBlock = input.blocks.some((block) => {
      if (!block || typeof block !== 'object') return false
      const candidate = block as { type?: unknown; text?: unknown }
      return (candidate.type === 'heading' || candidate.type === 'paragraph')
        && typeof candidate.text === 'string'
        && candidate.text.trim().length > 0
    })
    if (!hasTextBlock) {
      throw new DomainError('VALIDATION_FAILED', 'Published content requires a non-empty body block', 400)
    }
  }
}

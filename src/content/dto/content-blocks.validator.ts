import { ValidatorConstraint, type ValidatorConstraintInterface } from 'class-validator'

type JsonObject = Record<string, unknown>

const hasOnlyKeys = (value: JsonObject, allowed: string[]) =>
  Object.keys(value).every((key) => allowed.includes(key))

const nonEmptyText = (value: unknown, max: number) =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[<>]/.test(value)

@ValidatorConstraint({ name: 'contentBlocks', async: false })
export class ContentBlocksValidator implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (!Array.isArray(value) || value.length > 100) return false
    return value.every((candidate) => {
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return false
      const block = candidate as JsonObject
      if (block.type === 'heading') {
        return hasOnlyKeys(block, ['type', 'level', 'text'])
          && (block.level === 2 || block.level === 3)
          && nonEmptyText(block.text, 160)
      }
      if (block.type === 'paragraph') {
        return hasOnlyKeys(block, ['type', 'text']) && nonEmptyText(block.text, 5000)
      }
      if (block.type === 'image') {
        return hasOnlyKeys(block, ['type', 'attachmentId', 'alt', 'caption'])
          && typeof block.attachmentId === 'string'
          && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(block.attachmentId)
          && nonEmptyText(block.alt, 300)
          && (block.caption === undefined || (typeof block.caption === 'string'
            && block.caption.length <= 300 && !/[<>]/.test(block.caption)))
      }
      return false
    })
  }

  defaultMessage(): string {
    return 'blocks must contain only safe heading, paragraph, or owned attachment image blocks'
  }
}

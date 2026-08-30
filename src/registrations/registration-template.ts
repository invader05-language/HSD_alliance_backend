import { DomainError } from '../common/errors/domain-error'

export const REGISTRATION_FIELD_TYPES = ['text', 'textarea', 'phone', 'number', 'date', 'single', 'multi', 'checkbox'] as const
export type RegistrationFieldType = typeof REGISTRATION_FIELD_TYPES[number]

export interface RegistrationFieldDefinition {
  id: string
  type: RegistrationFieldType
  label: string
  helpText?: string
  required: boolean
  order: number
  options?: string[]
  minLength?: number
  maxLength?: number
  min?: number
  max?: number
  maxItems?: number
}

export type RegistrationAnswers = Record<string, unknown>

const FIELD_ID_PATTERN = /^[a-z][a-z0-9_-]{1,63}$/

function invalidTemplate(message: string, fieldErrors?: Record<string, string>): DomainError {
  return new DomainError('ACTIVITY_REGISTRATION_TEMPLATE_INVALID', message, 422, fieldErrors)
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function normalizeOptions(field: RegistrationFieldDefinition): string[] | undefined {
  if (!['single', 'multi'].includes(field.type)) {
    if (field.options !== undefined) throw invalidTemplate(`Field ${field.id} cannot define options`)
    return undefined
  }
  if (!Array.isArray(field.options) || field.options.length < 1 || field.options.length > 100
    || field.options.some((option) => !nonEmptyString(option))) {
    throw invalidTemplate(`Field ${field.id} must define one to one hundred options`)
  }
  const options = field.options.map((option) => option.trim())
  if (new Set(options).size !== options.length) throw invalidTemplate(`Field ${field.id} has duplicate options`)
  return options
}

export function normalizeRegistrationTemplate(fields: readonly RegistrationFieldDefinition[]): RegistrationFieldDefinition[] {
  if (!Array.isArray(fields) || fields.length > 20) throw invalidTemplate('A template must contain at most twenty fields')
  const ids = new Set<string>()
  const normalized = fields.map((field, index) => {
    if (!field || typeof field !== 'object') throw invalidTemplate('Each field must be an object')
    const candidate = field as RegistrationFieldDefinition
    if (typeof candidate.id !== 'string' || !FIELD_ID_PATTERN.test(candidate.id)) throw invalidTemplate('Field ids must be stable lowercase identifiers')
    if (ids.has(candidate.id)) throw invalidTemplate(`Duplicate field id: ${candidate.id}`)
    ids.add(candidate.id)
    if (!REGISTRATION_FIELD_TYPES.includes(candidate.type)) throw invalidTemplate(`Unsupported field type: ${candidate.type}`)
    if (!nonEmptyString(candidate.label) || candidate.label.trim().length > 100) throw invalidTemplate(`Field ${candidate.id} needs a valid label`)
    if (typeof candidate.required !== 'boolean') throw invalidTemplate(`Field ${candidate.id} needs a required flag`)
    const order = Number.isInteger(candidate.order) ? candidate.order : index + 1
    if (order < 1 || order > 20) throw invalidTemplate(`Field ${candidate.id} has an invalid order`)
    const options = normalizeOptions(candidate)
    const maxItems = candidate.type === 'multi'
      ? candidate.maxItems === undefined ? options!.length : Number(candidate.maxItems)
      : undefined
    if (candidate.type === 'multi' && (!Number.isInteger(maxItems) || (maxItems as number) < 1 || (maxItems as number) > (options?.length ?? 0))) {
      throw invalidTemplate(`Field ${candidate.id} has an invalid multi-select limit`)
    }
    if (candidate.type === 'checkbox' && (candidate.options !== undefined || candidate.maxItems !== undefined)) throw invalidTemplate(`Field ${candidate.id} cannot define checkbox options`)
    const minLength = candidate.minLength === undefined ? undefined : Number(candidate.minLength)
    const maxLength = candidate.maxLength === undefined ? undefined : Number(candidate.maxLength)
    if (minLength !== undefined && (!Number.isInteger(minLength) || minLength < 0)) throw invalidTemplate(`Field ${candidate.id} has an invalid minimum length`)
    if (maxLength !== undefined && (!Number.isInteger(maxLength) || maxLength < (minLength ?? 0) || maxLength > 5000)) throw invalidTemplate(`Field ${candidate.id} has an invalid maximum length`)
    const min = candidate.min === undefined ? undefined : Number(candidate.min)
    const max = candidate.max === undefined ? undefined : Number(candidate.max)
    if (min !== undefined && (!Number.isFinite(min))) throw invalidTemplate(`Field ${candidate.id} has an invalid minimum`)
    if (max !== undefined && (!Number.isFinite(max) || (min !== undefined && max < min))) throw invalidTemplate(`Field ${candidate.id} has an invalid maximum`)
    return {
      id: candidate.id,
      type: candidate.type,
      label: candidate.label.trim(),
      ...(nonEmptyString(candidate.helpText) ? { helpText: candidate.helpText.trim() } : {}),
      required: candidate.required,
      order,
      ...(options ? { options } : {}),
      ...(minLength !== undefined ? { minLength } : {}),
      ...(maxLength !== undefined ? { maxLength } : {}),
      ...(min !== undefined ? { min } : {}),
      ...(max !== undefined ? { max } : {}),
      ...(maxItems !== undefined ? { maxItems } : {}),
    } satisfies RegistrationFieldDefinition
  })
  const orders = normalized.map((field) => field.order)
  if (new Set(orders).size !== orders.length) throw invalidTemplate('Field orders must be unique')
  return normalized.sort((left, right) => left.order - right.order || left.id.localeCompare(right.id))
}

function isBlank(value: unknown): boolean {
  return value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0)
}

export function validateRegistrationAnswers(fields: readonly RegistrationFieldDefinition[], answers: RegistrationAnswers): void {
  const normalized = normalizeRegistrationTemplate(fields)
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) throw new DomainError('ACTIVITY_REGISTRATION_ANSWERS_INVALID', 'Registration answers must be an object', 422)
  const fieldErrors: Record<string, string> = {}
  const allowed = new Set(normalized.map((field) => field.id))
  for (const key of Object.keys(answers ?? {})) if (!allowed.has(key)) fieldErrors[key] = '字段不存在或已停用'
  for (const field of normalized) {
    const value = answers?.[field.id]
    if (field.required && (isBlank(value) || (field.type === 'checkbox' && value !== true))) fieldErrors[field.id] = '此字段为必填项'
    if (isBlank(value)) continue
    if (field.type === 'text' || field.type === 'textarea' || field.type === 'phone') {
      if (typeof value !== 'string') fieldErrors[field.id] = '请输入文本'
      else if (field.type === 'phone' && !/^\+?[0-9 ()-]{6,30}$/.test(value.trim())) fieldErrors[field.id] = '请输入有效的联系电话'
      else if (field.minLength !== undefined && value.trim().length < field.minLength) fieldErrors[field.id] = `至少填写 ${field.minLength} 个字符`
      else if (field.maxLength !== undefined && value.trim().length > field.maxLength) fieldErrors[field.id] = `最多填写 ${field.maxLength} 个字符`
    } else if (field.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) fieldErrors[field.id] = '请输入有效数字'
      else if (field.min !== undefined && value < field.min) fieldErrors[field.id] = `不能小于 ${field.min}`
      else if (field.max !== undefined && value > field.max) fieldErrors[field.id] = `不能大于 ${field.max}`
    } else if (field.type === 'date') {
      if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) fieldErrors[field.id] = '请输入有效日期'
    } else if (field.type === 'single') {
      if (typeof value !== 'string' || !field.options?.includes(value)) fieldErrors[field.id] = '请选择有效选项'
    } else if (field.type === 'multi') {
      if (!Array.isArray(value) || value.some((item) => typeof item !== 'string') || new Set(value).size !== value.length || value.some((item) => !field.options?.includes(item))) fieldErrors[field.id] = '请选择有效选项'
      else if (field.maxItems !== undefined && value.length > field.maxItems) fieldErrors[field.id] = `最多选择 ${field.maxItems} 项`
    } else if (field.type === 'checkbox' && value !== true) fieldErrors[field.id] = '请确认后继续'
  }
  if (Object.keys(fieldErrors).length) throw new DomainError('ACTIVITY_REGISTRATION_ANSWERS_INVALID', 'Registration answers are invalid', 422, fieldErrors)
}

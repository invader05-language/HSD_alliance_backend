import { describe, expect, it } from 'vitest'
import { DomainError } from '../src/common/errors/domain-error'
import {
  normalizeRegistrationTemplate,
  validateRegistrationAnswers,
  type RegistrationFieldDefinition,
} from '../src/registrations/registration-template'

const fields: RegistrationFieldDefinition[] = [
  { id: 'phone', type: 'phone', label: '联系电话', required: true, order: 1 },
  { id: 'reason', type: 'textarea', label: '参加原因', required: false, maxLength: 100, order: 2 },
  { id: 'track', type: 'single', label: '参加方向', required: true, options: ['研发', '媒体'], order: 3 },
  { id: 'topics', type: 'multi', label: '感兴趣主题', required: false, options: ['AI', '鸿蒙'], maxItems: 2, order: 4 },
  { id: 'consent', type: 'checkbox', label: '同意活动须知', required: true, order: 5 },
]

describe('activity registration template rules', () => {
  it('normalizes and orders a valid shared template', () => {
    const normalized = normalizeRegistrationTemplate([...fields].reverse())
    expect(normalized.map((field) => field.id)).toEqual(['phone', 'reason', 'track', 'topics', 'consent'])
  })

  it('rejects duplicate ids and unsupported field definitions', () => {
    expect(() => normalizeRegistrationTemplate([
      { ...fields[0] },
      { ...fields[1], id: 'phone' },
    ])).toThrowError(DomainError)
    expect(() => normalizeRegistrationTemplate([
      { id: 'bad', type: 'file' as never, label: '附件', required: false, order: 1 },
    ])).toThrowError(expect.objectContaining({ code: 'ACTIVITY_REGISTRATION_TEMPLATE_INVALID' }))
  })

  it('accepts answers that satisfy required, type, option and cardinality rules', () => {
    expect(() => validateRegistrationAnswers(fields, {
      phone: '13800138000',
      reason: '想了解活动安排',
      track: '研发',
      topics: ['AI', '鸿蒙'],
      consent: true,
    })).not.toThrow()
  })

  it('rejects missing, malformed and out-of-range answers with field errors', () => {
    expect(() => validateRegistrationAnswers(fields, {
      track: '未知方向',
      topics: ['AI', '鸿蒙', '多选'],
      consent: false,
    })).toThrowError(expect.objectContaining({
      code: 'ACTIVITY_REGISTRATION_ANSWERS_INVALID',
      fieldErrors: expect.objectContaining({ phone: expect.any(String), track: expect.any(String) }),
    }))
  })
})

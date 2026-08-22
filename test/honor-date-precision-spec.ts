import { describe, expect, it } from 'vitest'
import { formatHonorDateLabel, honorDatePrecision } from '../src/honors/honor-date'

describe('honor date precision', () => {
  it('formats a complete date without losing the exact day', () => {
    expect(formatHonorDateLabel(new Date('2026-08-01T00:00:00.000Z'), 'DAY')).toBe('2026年8月1日')
    expect(honorDatePrecision(new Date('2026-08-01T00:00:00.000Z'), 'DAY')).toBe('DAY')
  })

  it('formats month and year imports without presenting their internal anchor as exact', () => {
    expect(formatHonorDateLabel(new Date('2025-06-01T00:00:00.000Z'), 'MONTH')).toBe('2025年6月')
    expect(formatHonorDateLabel(new Date('2025-01-01T00:00:00.000Z'), 'YEAR')).toBe('2025年')
  })

  it('marks an unknown source date explicitly', () => {
    expect(formatHonorDateLabel(new Date('2026-08-22T00:00:00.000Z'), 'UNKNOWN')).toBe('日期待补充')
  })
})

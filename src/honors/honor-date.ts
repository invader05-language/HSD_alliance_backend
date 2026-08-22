import type { HonorDatePrecision } from '@prisma/client'

export function honorDatePrecision(value: Date, precision: HonorDatePrecision): HonorDatePrecision {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) throw new Error('HONOR_DATE_INVALID')
  return precision
}

export function formatHonorDateLabel(value: Date, precision: HonorDatePrecision): string {
  const year = value.getUTCFullYear()
  if (precision === 'UNKNOWN') return '日期待补充'
  if (precision === 'YEAR') return `${year}年`
  const month = value.getUTCMonth() + 1
  if (precision === 'MONTH') return `${year}年${month}月`
  return `${year}年${month}月${value.getUTCDate()}日`
}

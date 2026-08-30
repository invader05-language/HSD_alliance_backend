const ACTIVITY_TIME_PATTERN = /^(\d{2}):(\d{2})\s*[-–—]\s*(\d{2}):(\d{2})$/

export function isValidActivityTime(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const match = value.trim().match(ACTIVITY_TIME_PATTERN)
  if (!match) return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value.trim())
  const [, startHour, startMinute, endHour, endMinute] = match
  const start = Number(startHour) * 60 + Number(startMinute)
  const end = Number(endHour) * 60 + Number(endMinute)
  return Number(startHour) < 24 && Number(endHour) < 24 && Number(startMinute) < 60 && Number(endMinute) < 60 && start < end
}

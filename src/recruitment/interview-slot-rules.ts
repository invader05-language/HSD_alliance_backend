import { DomainError } from '../common/errors/domain-error'

export const RECRUITMENT_TIMEZONE = 'Asia/Shanghai'

export interface InterviewSlotInput {
  startAt: string | Date
  endAt: string | Date
  capacity?: number | null
  timezone?: string
}

export interface InterviewSlotAvailability {
  startAt: Date
  endAt: Date
  status: 'ACTIVE' | 'RETIRED' | string
  capacity: number | null
  confirmedCount: number
}

function dateOf(value: string | Date): Date {
  const result = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(result.getTime())) {
    throw new DomainError('INTERVIEW_SLOT_WINDOW_INVALID', 'Interview slot times must be valid ISO dates', 400)
  }
  return result
}

export function assertInterviewSlotInput(input: InterviewSlotInput) {
  const startAt = dateOf(input.startAt)
  const endAt = dateOf(input.endAt)
  if (endAt <= startAt) {
    throw new DomainError('INTERVIEW_SLOT_WINDOW_INVALID', 'Interview slot end must be after its start', 400)
  }
  if (input.capacity !== null && input.capacity !== undefined &&
      (!Number.isInteger(input.capacity) || input.capacity <= 0)) {
    throw new DomainError('INTERVIEW_SLOT_CAPACITY_INVALID', 'Interview slot capacity must be a positive integer or unlimited', 400)
  }
  if (input.timezone !== undefined && input.timezone !== RECRUITMENT_TIMEZONE) {
    throw new DomainError('INTERVIEW_SLOT_TIMEZONE_INVALID', `Interview slots must use ${RECRUITMENT_TIMEZONE}`, 400)
  }
  return { startAt, endAt, capacity: input.capacity ?? null, timezone: RECRUITMENT_TIMEZONE }
}

export function assertPublishInterviewSlotsReady(
  slots: InterviewSlotAvailability[],
  registrationDeadline: Date,
) {
  const active = slots.filter((slot) => slot.status === 'ACTIVE')
  if (active.length === 0) {
    throw new DomainError('INTERVIEW_SLOT_REQUIRED', 'At least one active interview slot is required', 409)
  }
  if (!active.some((slot) => slot.startAt > registrationDeadline)) {
    throw new DomainError('INTERVIEW_SLOT_AFTER_REGISTRATION_REQUIRED', 'At least one active interview slot must start after registration closes', 409)
  }
}

export function remainingInterviewCapacity(slot: Pick<InterviewSlotAvailability, 'capacity' | 'confirmedCount'>): number | null {
  return slot.capacity === null ? null : Math.max(0, slot.capacity - slot.confirmedCount)
}

export function isInterviewSlotSelectable(slot: InterviewSlotAvailability, now: Date): boolean {
  return slot.status === 'ACTIVE' && slot.startAt > now &&
    (slot.capacity === null || slot.confirmedCount < slot.capacity)
}

export function assertCapacityChangeAllowed(previousCapacity: number | null, confirmedCount: number) {
  if (previousCapacity !== null && previousCapacity < confirmedCount) {
    throw new DomainError('INTERVIEW_SLOT_CAPACITY_BELOW_CONFIRMED', 'Capacity cannot be lower than confirmed selections', 409)
  }
}

export function hasDisruptiveInterviewSlotChange(
  current: Pick<InterviewSlotAvailability, 'startAt' | 'endAt' | 'capacity' | 'status'>,
  next: Pick<InterviewSlotAvailability, 'startAt' | 'endAt' | 'capacity' | 'status'>,
): boolean {
  return current.startAt.getTime() !== next.startAt.getTime() ||
    current.endAt.getTime() !== next.endAt.getTime() ||
    (current.status === 'ACTIVE' && next.status === 'RETIRED')
}

export function assertNormalInterviewSelectionChangeAllowed(
  batchStatus: string,
  now: Date,
  selectedSlotStartAt: Date,
) {
  if (batchStatus !== 'open') {
    throw new DomainError('BATCH_NOT_OPEN', 'Interview slot changes are only allowed while registration is open', 409)
  }
  if (now >= selectedSlotStartAt) {
    throw new DomainError('INTERVIEW_SELECTION_CHANGE_LOCKED', 'Interview slot changes are locked after the selected slot starts', 409)
  }
}

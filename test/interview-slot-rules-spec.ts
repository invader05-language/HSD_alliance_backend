import { describe, expect, it } from 'vitest'
import {
  assertInterviewSlotInput,
  assertPublishInterviewSlotsReady,
  assertCapacityChangeAllowed,
  hasDisruptiveInterviewSlotChange,
  isInterviewSlotSelectable,
  remainingInterviewCapacity,
  assertNormalInterviewSelectionChangeAllowed,
} from '../src/recruitment/interview-slot-rules'

const future = new Date('2026-10-01T01:00:00.000Z')

describe('recruitment interview slot rules', () => {
  it('rejects reversed windows, invalid timezone, and non-positive capacities', () => {
    expect(() => assertInterviewSlotInput({ startAt: '2026-10-01T02:00:00Z', endAt: '2026-10-01T01:00:00Z', capacity: null, timezone: 'Asia/Shanghai' }))
      .toThrowError(expect.objectContaining({ code: 'INTERVIEW_SLOT_WINDOW_INVALID' }))
    expect(() => assertInterviewSlotInput({ startAt: '2026-10-01T01:00:00Z', endAt: '2026-10-01T02:00:00Z', capacity: 0, timezone: 'Asia/Shanghai' }))
      .toThrowError(expect.objectContaining({ code: 'INTERVIEW_SLOT_CAPACITY_INVALID' }))
    expect(() => assertInterviewSlotInput({ startAt: '2026-10-01T01:00:00Z', endAt: '2026-10-01T02:00:00Z', capacity: null, timezone: 'UTC' }))
      .toThrowError(expect.objectContaining({ code: 'INTERVIEW_SLOT_TIMEZONE_INVALID' }))
  })

  it('requires at least one future slot after the registration deadline before publication', () => {
    expect(() => assertPublishInterviewSlotsReady([], new Date('2026-09-30T00:00:00Z')))
      .toThrowError(expect.objectContaining({ code: 'INTERVIEW_SLOT_REQUIRED' }))
    expect(() => assertPublishInterviewSlotsReady([
      { startAt: new Date('2026-09-29T00:00:00Z'), endAt: new Date('2026-09-29T01:00:00Z'), status: 'ACTIVE', capacity: null, confirmedCount: 0 },
    ], new Date('2026-09-30T00:00:00Z'))).toThrowError(expect.objectContaining({ code: 'INTERVIEW_SLOT_AFTER_REGISTRATION_REQUIRED' }))
    expect(() => assertPublishInterviewSlotsReady([
      { startAt: new Date('2026-10-01T00:00:00Z'), endAt: new Date('2026-10-01T01:00:00Z'), status: 'ACTIVE', capacity: 2, confirmedCount: 0 },
    ], new Date('2026-09-30T00:00:00Z'))).not.toThrow()
  })

  it('calculates selection availability and unlimited capacity', () => {
    const slot = { startAt: future, endAt: new Date(future.getTime() + 3600000), status: 'ACTIVE' as const, capacity: 2, confirmedCount: 1 }
    expect(isInterviewSlotSelectable(slot, new Date('2026-09-30T00:00:00Z'))).toBe(true)
    expect(remainingInterviewCapacity(slot)).toBe(1)
    expect(isInterviewSlotSelectable({ ...slot, confirmedCount: 2 }, new Date('2026-09-30T00:00:00Z'))).toBe(false)
    expect(remainingInterviewCapacity({ ...slot, capacity: null, confirmedCount: 999 })).toBeNull()
  })

  it('rejects capacity reductions below confirmed selections', () => {
    expect(() => assertCapacityChangeAllowed(2, 3)).toThrowError(expect.objectContaining({ code: 'INTERVIEW_SLOT_CAPACITY_BELOW_CONFIRMED' }))
    expect(() => assertCapacityChangeAllowed(null, 100)).not.toThrow()
  })

  it('classifies selected time/retirement changes as disruptive but capacity increases as safe', () => {
    const current = { startAt: future, endAt: new Date(future.getTime() + 3600000), capacity: 2, status: 'ACTIVE' as const, confirmedCount: 1 }
    expect(hasDisruptiveInterviewSlotChange(current, { startAt: new Date(future.getTime() + 7200000), endAt: new Date(future.getTime() + 10800000), capacity: 2, status: 'ACTIVE' })).toBe(true)
    expect(hasDisruptiveInterviewSlotChange(current, { startAt: future, endAt: current.endAt, capacity: 3, status: 'ACTIVE' })).toBe(false)
    expect(hasDisruptiveInterviewSlotChange(current, { startAt: current.startAt, endAt: current.endAt, capacity: 2, status: 'RETIRED' })).toBe(true)
  })

  it('limits normal applicant changes to an open batch before the selected slot starts', () => {
    expect(() => assertNormalInterviewSelectionChangeAllowed('open', new Date('2026-09-30T00:00:00Z'), future)).not.toThrow()
    expect(() => assertNormalInterviewSelectionChangeAllowed('closed', new Date('2026-09-30T00:00:00Z'), future)).toThrowError(expect.objectContaining({ code: 'BATCH_NOT_OPEN' }))
    expect(() => assertNormalInterviewSelectionChangeAllowed('open', new Date('2026-10-02T00:00:00Z'), future)).toThrowError(expect.objectContaining({ code: 'INTERVIEW_SELECTION_CHANGE_LOCKED' }))
  })
})

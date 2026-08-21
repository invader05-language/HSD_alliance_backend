import { describe, expect, it } from 'vitest'
import {
  assertBaizeDirectionRequirement,
  assertDistinctCenterIds,
  assertLifecycleTransition,
  assertOrderedPreferenceRanks,
  getEffectiveRecruitmentBatchStatus,
} from '../src/recruitment/recruitment-status'

describe('recruitment lifecycle domain rules', () => {
  it.each([
    [{ lifecycleStatus: 'PUBLISHED', manualOverride: 'NONE', startAt: new Date('2026-08-01T00:00:00Z'), endAt: new Date('2026-08-02T00:00:00Z') }, new Date('2026-07-31T23:59:59Z'), 'upcoming'],
    [{ lifecycleStatus: 'PUBLISHED', manualOverride: 'NONE', startAt: new Date('2026-08-01T00:00:00Z'), endAt: new Date('2026-08-02T00:00:00Z') }, new Date('2026-08-01T00:00:00Z'), 'open'],
    [{ lifecycleStatus: 'PUBLISHED', manualOverride: 'NONE', startAt: new Date('2026-08-01T00:00:00Z'), endAt: new Date('2026-08-02T00:00:00Z') }, new Date('2026-08-02T00:00:00Z'), 'closed'],
  ] as const)('calculates %s at a time boundary', (batch, now, expected) => {
    expect(getEffectiveRecruitmentBatchStatus(batch, now).status).toBe(expected)
  })

  it.each([
    [{ lifecycleStatus: 'DRAFT', manualOverride: 'FORCE_OPEN', startAt: new Date('2026-08-01T00:00:00Z'), endAt: new Date('2026-08-02T00:00:00Z') }, 'draft', 'draft'],
    [{ lifecycleStatus: 'ARCHIVED', manualOverride: 'FORCE_OPEN', startAt: new Date('2026-08-01T00:00:00Z'), endAt: new Date('2026-08-02T00:00:00Z') }, 'archived', 'archived'],
    [{ lifecycleStatus: 'PUBLISHED', manualOverride: 'PAUSED', startAt: new Date('2026-08-01T00:00:00Z'), endAt: new Date('2026-08-02T00:00:00Z') }, 'paused', 'paused'],
    [{ lifecycleStatus: 'PUBLISHED', manualOverride: 'FORCE_CLOSED', startAt: new Date('2026-08-01T00:00:00Z'), endAt: new Date('2026-08-02T00:00:00Z') }, 'closed', 'force-closed'],
    [{ lifecycleStatus: 'PUBLISHED', manualOverride: 'FORCE_OPEN', startAt: new Date('2026-08-01T00:00:00Z'), endAt: new Date('2026-08-02T00:00:00Z') }, 'open', 'force-open'],
  ] as const)('applies lifecycle override precedence for %s', (batch, status, reason) => {
    const now = batch.manualOverride === 'FORCE_OPEN'
      ? new Date('2026-07-31T00:00:00Z')
      : new Date('2026-08-03T00:00:00Z')
    expect(getEffectiveRecruitmentBatchStatus(batch, now)).toEqual({ status, reason })
  })

  it('accepts Baize at second or third preference but requires one direction', () => {
    expect(() => assertBaizeDirectionRequirement(['new-media', 'baize-development'], undefined)).toThrowError(
      expect.objectContaining({ code: 'BAIZE_DIRECTION_REQUIRED' }),
    )
    expect(() => assertBaizeDirectionRequirement(['new-media', 'baize-development'], 'BACKEND_ARCHITECTURE')).not.toThrow()
    expect(() => assertBaizeDirectionRequirement(['new-media', 'tuowei-planning'], 'BACKEND_ARCHITECTURE')).toThrowError(
      expect.objectContaining({ code: 'BAIZE_DIRECTION_NOT_ALLOWED' }),
    )
  })

  it('rejects an inherited object property as a Baize direction at runtime', () => {
    expect(() => assertBaizeDirectionRequirement(['baize-development'], 'toString' as never)).toThrowError(
      expect.objectContaining({ code: 'BAIZE_DIRECTION_INVALID' }),
    )
  })

  it.each([[['baize-development']], [['new-media', 'baize-development']], [['new-media', 'tuowei-planning', 'baize-development']]])(
    'accepts Baize direction when Baize is selected in rank %s',
    (selectedCenterSlugs) => {
      expect(() => assertBaizeDirectionRequirement(selectedCenterSlugs, 'AIGC_LARGE_MODEL')).not.toThrow()
    },
  )

  it('rejects gaps and duplicates in ordered preference ranks', () => {
    expect(() => assertOrderedPreferenceRanks([1, 3])).toThrowError(expect.objectContaining({ code: 'PREFERENCE_RANK_INVALID' }))
    expect(() => assertDistinctCenterIds(['center-a', 'center-a'])).toThrowError(expect.objectContaining({ code: 'PREFERENCE_DUPLICATED' }))
  })

  it.each([[[1]], [[1, 2]], [[1, 2, 3]]])('accepts contiguous preference ranks %s', (ranks) => {
    expect(() => assertOrderedPreferenceRanks(ranks)).not.toThrow()
  })

  it.each([
    ['draft', 'publish'], ['upcoming', 'open-now'], ['open', 'pause'], ['open', 'close'],
    ['paused', 'resume'], ['paused', 'close'], ['closed', 'reopen'], ['closed', 'archive'],
  ] as const)('allows %s to %s lifecycle transition', (current, command) => {
    expect(() => assertLifecycleTransition(current, command)).not.toThrow()
  })

  it('rejects a lifecycle command outside the current effective status', () => {
    expect(() => assertLifecycleTransition('open', 'archive')).toThrowError(
      expect.objectContaining({ code: 'BATCH_INVALID_TRANSITION', status: 409 }),
    )
  })

  it.each([
    ['draft', 'open-now'], ['draft', 'pause'], ['draft', 'resume'], ['draft', 'close'], ['draft', 'reopen'], ['draft', 'archive'],
    ['upcoming', 'publish'], ['upcoming', 'pause'], ['upcoming', 'resume'], ['upcoming', 'close'], ['upcoming', 'reopen'], ['upcoming', 'archive'],
    ['open', 'publish'], ['open', 'open-now'], ['open', 'resume'], ['open', 'reopen'], ['open', 'archive'],
    ['paused', 'publish'], ['paused', 'open-now'], ['paused', 'pause'], ['paused', 'reopen'], ['paused', 'archive'],
    ['closed', 'publish'], ['closed', 'open-now'], ['closed', 'pause'], ['closed', 'resume'], ['closed', 'close'],
    ['archived', 'publish'], ['archived', 'open-now'], ['archived', 'pause'], ['archived', 'resume'], ['archived', 'close'], ['archived', 'reopen'], ['archived', 'archive'],
  ] as const)('rejects forbidden %s to %s lifecycle transition', (current, command) => {
    expect(() => assertLifecycleTransition(current, command)).toThrowError(
      expect.objectContaining({ code: 'BATCH_INVALID_TRANSITION', status: 409 }),
    )
  })

  it.each([
    [{ lifecycleStatus: 'PUBLISHED', manualOverride: 'FORCE_OPEN', startAt: new Date('2026-08-01T00:00:00Z'), endAt: new Date('2026-08-02T00:00:00Z') }, new Date('2026-08-02T00:00:00Z'), 'after-end'],
    [{ lifecycleStatus: 'CLOSED', manualOverride: 'FORCE_OPEN', startAt: new Date('2026-08-01T00:00:00Z'), endAt: new Date('2026-08-02T00:00:00Z') }, new Date('2026-07-31T00:00:00Z'), 'after-end'],
  ] as const)('keeps a terminal batch closed despite an open override', (batch, now, reason) => {
    expect(getEffectiveRecruitmentBatchStatus(batch, now)).toEqual({ status: 'closed', reason })
  })
})

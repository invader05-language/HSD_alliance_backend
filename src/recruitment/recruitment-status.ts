import { DomainError } from '../common/errors/domain-error'
import { BAIZE_CENTER_SLUG, isBaizeDirection, type BaizeDirection } from './recruitment.constants'

export type EffectiveRecruitmentBatchStatus =
  | 'draft' | 'upcoming' | 'open' | 'paused' | 'closed' | 'archived'

export type EffectiveRecruitmentBatchStatusReason =
  | 'draft' | 'before-start' | 'within-window' | 'after-end'
  | 'force-open' | 'paused' | 'force-closed' | 'archived'

export interface BatchStatusInput {
  lifecycleStatus: 'DRAFT' | 'PUBLISHED' | 'CLOSED' | 'ARCHIVED'
  manualOverride: 'NONE' | 'FORCE_OPEN' | 'PAUSED' | 'FORCE_CLOSED'
  startAt: Date
  endAt: Date
}

export interface EffectiveBatchStatus {
  status: EffectiveRecruitmentBatchStatus
  reason: EffectiveRecruitmentBatchStatusReason
}

export type BatchLifecycleCommand =
  | 'publish' | 'open-now' | 'pause' | 'resume' | 'close' | 'reopen' | 'archive'

export function getEffectiveRecruitmentBatchStatus(
  batch: BatchStatusInput,
  now: Date,
): EffectiveBatchStatus {
  if (batch.lifecycleStatus === 'DRAFT') return { status: 'draft', reason: 'draft' }
  if (batch.lifecycleStatus === 'ARCHIVED') return { status: 'archived', reason: 'archived' }
  if (batch.manualOverride === 'PAUSED') return { status: 'paused', reason: 'paused' }
  if (batch.manualOverride === 'FORCE_CLOSED' || batch.lifecycleStatus === 'CLOSED') {
    return { status: 'closed', reason: batch.manualOverride === 'FORCE_CLOSED' ? 'force-closed' : 'after-end' }
  }
  if (now >= batch.endAt) return { status: 'closed', reason: 'after-end' }
  if (batch.manualOverride === 'FORCE_OPEN') return { status: 'open', reason: 'force-open' }
  return now < batch.startAt
    ? { status: 'upcoming', reason: 'before-start' }
    : { status: 'open', reason: 'within-window' }
}

export function assertOrderedPreferenceRanks(ranks: number[]): void {
  if (ranks.length < 1 || ranks.length > 3 || ranks.some((rank, index) => rank !== index + 1)) {
    throw new DomainError('PREFERENCE_RANK_INVALID', 'Preference ranks must be contiguous from first', 422)
  }
}

export function assertDistinctCenterIds(centerIds: string[]): void {
  if (new Set(centerIds).size !== centerIds.length) {
    throw new DomainError('PREFERENCE_DUPLICATED', 'Each selected center must be distinct', 422)
  }
}

export function assertBaizeDirectionRequirement(
  selectedCenterSlugs: string[],
  direction: BaizeDirection | undefined,
): void {
  const hasBaize = selectedCenterSlugs.includes(BAIZE_CENTER_SLUG)
  if (!hasBaize && direction) {
    throw new DomainError('BAIZE_DIRECTION_NOT_ALLOWED', 'A Baize direction requires a Baize preference', 422)
  }
  if (hasBaize && !direction) {
    throw new DomainError('BAIZE_DIRECTION_REQUIRED', 'A Baize preference requires a direction', 422)
  }
  if (direction && !isBaizeDirection(direction)) {
    throw new DomainError('BAIZE_DIRECTION_INVALID', 'Baize direction is invalid', 422)
  }
}

const allowedTransitions: Record<EffectiveRecruitmentBatchStatus, readonly BatchLifecycleCommand[]> = {
  draft: ['publish'],
  upcoming: ['open-now'],
  open: ['pause', 'close'],
  paused: ['resume', 'close'],
  closed: ['reopen', 'archive'],
  archived: [],
}

export function assertLifecycleTransition(
  current: EffectiveRecruitmentBatchStatus,
  command: BatchLifecycleCommand,
): void {
  if (!allowedTransitions[current].includes(command)) {
    throw new DomainError('BATCH_INVALID_TRANSITION', `Cannot ${command} a ${current} recruitment batch`, 409)
  }
}

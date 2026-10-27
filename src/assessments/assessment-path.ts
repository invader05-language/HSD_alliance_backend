import type { BaizeDirection } from '@prisma/client'
import { BAIZE_CENTER_SLUG } from '../recruitment/recruitment.constants'
import { DomainError } from '../common/errors/domain-error'

type Center = { id: string; slug: string; name: string }
type Transfer = { id: string; fromCenterId: string; toCenterId: string; entryRound: number; baizeDirection: BaizeDirection; toCenter: Center }
type Candidate = {
  preferences: Array<{ rank: string; centerId: string; center: Center }>
  roundResults: Array<{ round: number; outcome: string }>
  assessmentTransfer?: Transfer | null
}

/** The original FIRST preference remains history. A transfer only replaces the later assessment path. */
export function assessmentPath(application: Candidate) {
  const first = application.preferences.find(p => p.rank === 'FIRST')
  if (!first) throw new DomainError('ASSESSMENT_FIRST_PREFERENCE_REQUIRED', 'First preference is required', 422)
  const transfer = application.assessmentTransfer
  const center = transfer?.toCenter ?? first.center
  const rounds = transfer ? [2, 3] : center.slug === BAIZE_CENTER_SLUG ? [1, 2, 3] : [1]
  const results = application.roundResults.filter(r => rounds.includes(r.round))
  const failed = results.some(r => r.outcome === 'FAILED')
  const priorFailed = (round: number) => results.some(r => r.round < round && r.outcome === 'FAILED')
  const priorPassed = (round: number) => rounds.filter(r => r < round).every(r => results.some(result => result.round === r && result.outcome === 'PASSED'))
  return {
    originalCenter: first.center, center, rounds, entryRound: rounds[0], failed,
    result: (round: number) => results.find(r => r.round === round),
    priorPassed, priorFailed,
    applies: (round: number) => rounds.includes(round),
    centerAtRound: (round: number) => round === 1 ? first.center : center,
    passed: rounds.every(r => results.some(result => result.round === r && result.outcome === 'PASSED')),
    transfer,
  }
}

export function transferWindowBlockReason(lifecycle: string, state: { status: string; currentRound: number } | null | undefined, roundOnePublished: boolean) {
  return !['open', 'paused', 'closed'].includes(lifecycle) || state?.status !== 'ASSESSING' || state.currentRound !== 1 || roundOnePublished
    ? 'ASSESSMENT_TRANSFER_WINDOW_CLOSED' : null
}

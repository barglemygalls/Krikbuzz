import type { MatchStatus, MatchSummary } from '../../../shared/match-contract'
export type { BallDelivery, BallHistoryResponse, MatchScore, MatchStatus, MatchSummary, MatchTeam } from '../../../shared/match-contract'

export type MatchFilter = 'all' | MatchStatus

export interface MatchCollection {
  matches: MatchSummary[]
}

export type MatchLoadState =
  | { status: 'loading' }
  | { status: 'ready'; matches: MatchSummary[] }
  | { status: 'error'; message: string }


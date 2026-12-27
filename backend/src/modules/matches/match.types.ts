import type { BallDelivery, MatchSummary, ScorecardResponse } from '../../../../shared/match-contract.js'

export interface MatchDetail extends MatchSummary {
  title: string
  venue?: string
  currentInnings: number
  createdAt: string
  updatedAt: string
  deliveryCount: number
  lastSequence?: number
}

export interface MatchRepository {
  listMatches(): Promise<MatchSummary[]>
  getMatch(id: string): Promise<MatchDetail | null>
  matchExists(id: string): Promise<boolean>
  listBallsAfter(matchId: string, since: number): Promise<BallDelivery[]>
  listBallPage(matchId: string, since: number, through: number, limit: number): Promise<BallDelivery[]>
  getScorecard(matchId: string): Promise<ScorecardResponse | null>
}

export interface MatchService {
  listMatches(): Promise<MatchSummary[]>
  getMatch(id: string): Promise<MatchDetail | null>
  getBallsAfter(matchId: string, since: number): Promise<BallDelivery[] | null>
  getBallPage(matchId: string, since: number, through: number, limit: number): Promise<BallDelivery[] | null>
  getScorecard(matchId: string): Promise<ScorecardResponse | null>
}

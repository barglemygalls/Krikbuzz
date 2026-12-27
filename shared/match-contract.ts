/** Shared frontend/backend projection for GET /api/matches. */
export type MatchStatus = 'live' | 'upcoming' | 'completed'

export interface MatchScore {
  runs: number
  wickets?: number
  overs?: string
  runRate?: number
}

export interface MatchTeam {
  id: string
  name: string
  shortName?: string
  score?: MatchScore
}

export interface MatchSummary {
  id: string
  status: MatchStatus
  isDemo?: boolean
  seriesName?: string
  format?: string
  startTime?: string
  statusText?: string
  inningsLabel?: string
  situation?: string
  resultText?: string
  teams: [MatchTeam, MatchTeam]
}

export interface BallCommentaryRecord {
  text: string
  source: 'AI' | 'FALLBACK'
  createdAt: string
}

export interface BallDelivery {
  seq: number
  innings: number
  over: number
  ball: number
  batterId: string | null
  bowlerId: string | null
  batterRuns: number
  extraRuns: number
  totalRuns: number
  extras: Record<string, unknown> | null
  wickets: unknown[] | null
  deliveryType: string
  legal: boolean
  timestamp: string
  metadata: Record<string, unknown> | null
  event?: Record<string, unknown>
  commentary?: BallCommentaryRecord
}

export interface BatterScorecardLine {
  playerId: string
  name: string
  runs: number
  ballsFaced: number
  fours: number
  sixes: number
  strikeRate: number
  dismissed: boolean
  dismissal?: { kind: string; description: string; creditedToBowler: boolean }
  status: 'yetToBat' | 'batting' | 'out'
}

export interface BowlerScorecardLine {
  playerId: string
  name: string
  runsConceded: number
  legalBalls: number
  overs: string
  wickets: number
  maidens: number
  wides: number
  noBalls: number
  economy: number
}

export interface InningsScorecard {
  inningsNumber: number
  battingTeamId: string
  bowlingTeamId: string
  runs: number
  wickets: number
  legalBalls: number
  overs: string
  runRate: number
  target?: number
  status: 'inProgress' | 'complete'
  completionReason?: string
  strikerId: string | null
  nonStrikerId: string | null
  batters: BatterScorecardLine[]
  bowlers: BowlerScorecardLine[]
}

export interface ScorecardResponse {
  matchId: string
  maxOvers: number
  currentInnings: number
  lastSequence: number
  status?: MatchStatus
  resultText?: string
  generation?: number
  innings: InningsScorecard[]
}

export interface BallStreamEvent extends BallDelivery {
  type: 'ball'
  matchId: string
  score?: InningsScorecard
  currentInnings: number
  maxOvers: number
  nextInnings?: InningsScorecard
}

export interface StreamReadyEvent {
  type: 'ready'
  matchId: string
  lastSequence: number
  generation?: number
}

export interface MatchResetEvent {
  type: 'match-reset'
  matchId: string
  lastSequence: number
  generation: number
}

export type PredictionBucket = '0-5' | '6-10' | '11+'
export type PredictionWindowStatus = 'OPEN' | 'LOCKED' | 'COMPLETED' | 'SCORED' | 'ABANDONED'

export interface PredictionRecord {
  id: string
  innings: number
  over: number
  bucket: PredictionBucket
  status: PredictionWindowStatus
  actualRuns?: number
  actualBucket?: PredictionBucket
  points?: number
  submittedAt: string
  scoredAt?: string
}

export interface PredictionWindowResponse {
  matchId: string
  innings: number
  over: number
  status: PredictionWindowStatus
  participationCount: number
  ownPrediction: PredictionRecord | null
  actualRuns?: number
  actualBucket?: PredictionBucket
  recentResult?: {
    innings: number
    over: number
    actualRuns: number
    actualBucket: PredictionBucket
    ownPrediction: PredictionRecord | null
  }
}

export interface LeaderboardEntry {
  rank: number
  userId: string
  displayName: string
  points: number
  correctPredictions: number
  completedPredictions: number
}

export interface PredictionRealtimeEvent {
  type: 'prediction-window-open' | 'prediction-window-locked' | 'prediction-window-abandoned' | 'over-completed' | 'prediction-results' | 'leaderboard-updated'
  eventId: string
  matchId: string
  innings: number
  over: number
  status: PredictionWindowStatus
  actualRuns?: number
  actualBucket?: PredictionBucket
  leaderboardVersion?: string
}

export interface ChatAuthor {
  id: string
  name: string
}

export interface ChatMessageRecord {
  id: string
  matchId: string
  author: ChatAuthor
  text: string
  createdAt: string
}

export interface ChatHistoryResponse {
  matchId: string
  messages: ChatMessageRecord[]
  hasMore: boolean
  nextCursor: string | null
}

export interface ChatRealtimeEvent {
  type: 'chat-message'
  eventId: string
  matchId: string
  message: ChatMessageRecord
}

export interface BallCommentaryEvent {
  type: 'ball-commentary'
  eventId: string
  matchId: string
  seq: number
  commentary: BallCommentaryRecord
}

export interface AskMatchResponse {
  answer: string
  source: 'ai' | 'computed' | 'unavailable'
  dataAvailable: boolean
}

export interface InningsHighlight {
  kind: 'batting' | 'bowling' | 'momentum' | 'extras' | 'result'
  title: string
  detail: string
}

export interface InningsSummaryResponse {
  matchId: string
  inningsNumber: number
  battingTeam: string
  bowlingTeam: string
  score: string
  overs: string
  source: 'ai' | 'computed'
  headline: string
  highlights: InningsHighlight[]
}

export type MatchStreamFrame = BallStreamEvent | StreamReadyEvent | MatchResetEvent | PredictionRealtimeEvent | ChatRealtimeEvent | BallCommentaryEvent

export interface BallHistoryResponse {
  balls: BallDelivery[]
}

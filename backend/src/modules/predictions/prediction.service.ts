import type { LeaderboardEntry, PredictionBucket, PredictionWindowResponse } from '../../../../shared/match-contract.js'

export const predictionBuckets: readonly PredictionBucket[] = ['0-5', '6-10', '11+']

export function bucketForRuns(runs: number): PredictionBucket {
  if (!Number.isSafeInteger(runs) || runs < 0) throw new RangeError('Over runs must be a non-negative integer.')
  if (runs <= 5) return '0-5'
  if (runs <= 10) return '6-10'
  return '11+'
}

export function scorePrediction(predicted: PredictionBucket, actual: PredictionBucket): number {
  const distance = Math.abs(predictionBuckets.indexOf(predicted) - predictionBuckets.indexOf(actual))
  return distance === 0 ? 10 : distance === 1 ? 3 : 0
}

export interface SubmitPredictionInput { matchId: string; userId: string; innings: number; over: number; bucket: PredictionBucket }

export interface PredictionRepository {
  getWindow(matchId: string, innings: number | undefined, over: number | undefined, userId?: string): Promise<PredictionWindowResponse | null>
  submit(input: SubmitPredictionInput): Promise<PredictionWindowResponse>
  leaderboard(matchId: string): Promise<LeaderboardEntry[] | null>
}

export interface PredictionService {
  getWindow(matchId: string, innings?: number, over?: number, userId?: string): Promise<PredictionWindowResponse | null>
  submit(input: SubmitPredictionInput): Promise<PredictionWindowResponse>
  leaderboard(matchId: string): Promise<LeaderboardEntry[] | null>
}

export function createPredictionService(repository: PredictionRepository): PredictionService {
  return {
    getWindow: (matchId, innings, over, userId) => repository.getWindow(matchId, innings, over, userId),
    submit: (input) => repository.submit(input),
    leaderboard: (matchId) => repository.leaderboard(matchId),
  }
}

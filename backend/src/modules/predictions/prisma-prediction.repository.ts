import { Prisma, PrismaClient } from '@prisma/client'
import type { LeaderboardEntry, PredictionBucket, PredictionRecord, PredictionWindowResponse } from '../../../../shared/match-contract.js'
import { AppError } from '../../errors/app-error.js'
import type { PredictionRepository, SubmitPredictionInput } from './prediction.service.js'

function publicBucket(bucket: 'RUNS_0_5' | 'RUNS_6_10' | 'RUNS_11_PLUS'): PredictionBucket {
  return bucket === 'RUNS_0_5' ? '0-5' : bucket === 'RUNS_6_10' ? '6-10' : '11+'
}

function dbBucket(bucket: PredictionBucket): 'RUNS_0_5' | 'RUNS_6_10' | 'RUNS_11_PLUS' {
  return bucket === '0-5' ? 'RUNS_0_5' : bucket === '6-10' ? 'RUNS_6_10' : 'RUNS_11_PLUS'
}

function publicPrediction(row: { id: string; inningsNumber: number; overNumber: number; bucket: 'RUNS_0_5' | 'RUNS_6_10' | 'RUNS_11_PLUS'; status: PredictionRecord['status']; actualRuns: number | null; actualBucket: 'RUNS_0_5' | 'RUNS_6_10' | 'RUNS_11_PLUS' | null; points: number; createdAt: Date; settledAt: Date | null }): PredictionRecord {
  return {
    id: row.id, innings: row.inningsNumber, over: row.overNumber, bucket: publicBucket(row.bucket), status: row.status,
    ...(row.actualRuns === null ? {} : { actualRuns: row.actualRuns }), ...(row.actualBucket === null ? {} : { actualBucket: publicBucket(row.actualBucket) }),
    ...(row.status === 'SCORED' ? { points: row.points } : {}), submittedAt: row.createdAt.toISOString(), ...(row.settledAt ? { scoredAt: row.settledAt.toISOString() } : {}),
  }
}

function stateFromJson(value: Prisma.JsonValue | null): { legalBalls: number; status: string } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const state = value as Record<string, unknown>
  return typeof state.legalBalls === 'number' && typeof state.status === 'string' ? { legalBalls: state.legalBalls, status: state.status } : null
}

function windowResponse(matchId: string, innings: number, over: number, status: PredictionWindowResponse['status'], count: number, ownPrediction: PredictionRecord | null, actualRuns?: number, actualBucket?: PredictionBucket, recentResult?: PredictionWindowResponse['recentResult']): PredictionWindowResponse {
  return { matchId, innings, over, status, participationCount: count, ownPrediction, ...(actualRuns === undefined ? {} : { actualRuns }), ...(actualBucket === undefined ? {} : { actualBucket }), ...(recentResult ? { recentResult } : {}) }
}

export class PrismaPredictionRepository implements PredictionRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async getWindow(matchId: string, inningsNumber?: number, overNumber?: number, userId?: string): Promise<PredictionWindowResponse | null> {
    const match = await this.prisma.match.findUnique({ where: { id: matchId } })
    if (!match) return null
    if (match.status === 'COMPLETED') await this.abandonIncompleteWindows(matchId)
    const targetInnings = inningsNumber ?? match.currentInnings
    const innings = await this.prisma.innings.findUnique({ where: { matchId_number: { matchId, number: targetInnings } } })
    if (!innings) throw new AppError(404, 'INNINGS_NOT_FOUND', 'The requested innings does not exist.')
    const state = stateFromJson(innings.scoreState)
    if (!state) throw new AppError(409, 'INNINGS_STATE_UNAVAILABLE', 'Prediction timing is unavailable for this innings.')
    const inningsValue = innings.number
    const computedOver = state.status === 'complete' && state.legalBalls > 0 && state.legalBalls % 6 === 0
      ? state.legalBalls / 6
      : Math.floor(state.legalBalls / 6) + 1
    const overValue = overNumber ?? Math.min(match.maxOvers, Math.max(1, computedOver))
    if (!Number.isSafeInteger(overValue) || overValue < 1 || overValue > match.maxOvers) throw new AppError(404, 'OVER_NOT_FOUND', 'The requested over does not exist.')
    const window = await this.prisma.predictionWindow.findUnique({ where: { matchId_inningsNumber_overNumber: { matchId, inningsNumber: inningsValue, overNumber: overValue } } })
    const count = await this.prisma.prediction.count({ where: { matchId, inningsNumber: inningsValue, overNumber: overValue } })
    const own = userId ? await this.prisma.prediction.findUnique({ where: { userId_matchId_inningsNumber_overNumber: { userId, matchId, inningsNumber: inningsValue, overNumber: overValue } } }) : null
    let status: PredictionWindowResponse['status'] = window?.status ?? 'OPEN'
    if (!window) {
      const deliveryCount = await this.prisma.delivery.count({ where: { matchId, inningsId: innings.id, overNumber: overValue } })
      const isCurrentUpcoming = match.status === 'LIVE' && innings.number === match.currentInnings && overValue === Math.floor(state.legalBalls / 6) + 1
      status = deliveryCount > 0 ? (isCurrentUpcoming ? 'LOCKED' : 'SCORED') : isCurrentUpcoming ? 'OPEN' : 'ABANDONED'
    }
    let recentResult: PredictionWindowResponse['recentResult'] | undefined
    if (inningsNumber === undefined && overNumber === undefined) {
      const recent = await this.prisma.predictionWindow.findFirst({ where: { matchId, status: 'SCORED' }, orderBy: [{ inningsNumber: 'desc' }, { overNumber: 'desc' }] })
      if (recent?.actualRuns !== null && recent?.actualRuns !== undefined && recent.actualBucket) {
        const recentOwn = userId ? await this.prisma.prediction.findUnique({ where: { userId_matchId_inningsNumber_overNumber: { userId, matchId, inningsNumber: recent.inningsNumber, overNumber: recent.overNumber } } }) : null
        recentResult = { innings: recent.inningsNumber, over: recent.overNumber, actualRuns: recent.actualRuns, actualBucket: publicBucket(recent.actualBucket), ownPrediction: recentOwn ? publicPrediction(recentOwn) : null }
      }
    }
    return windowResponse(matchId, inningsValue, overValue, status, count, own ? publicPrediction(own) : null, window?.actualRuns ?? undefined, window?.actualBucket ? publicBucket(window.actualBucket) : undefined, recentResult)
  }

  private async abandonIncompleteWindows(matchId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Match" WHERE "id" = ${matchId} FOR UPDATE`
      const windows = await tx.predictionWindow.findMany({ where: { matchId, status: { in: ['OPEN', 'LOCKED'] } } })
      for (const window of windows) {
        await tx.predictionWindow.update({ where: { id: window.id }, data: { status: 'ABANDONED' } })
        await tx.prediction.updateMany({ where: { matchId, inningsNumber: window.inningsNumber, overNumber: window.overNumber, status: { in: ['OPEN', 'LOCKED'] } }, data: { status: 'ABANDONED', points: 0 } })
        const eventId = `prediction-window-abandoned:${matchId}:${window.inningsNumber}:${window.overNumber}`
        const event = { type: 'prediction-window-abandoned' as const, eventId, matchId, innings: window.inningsNumber, over: window.overNumber, status: 'ABANDONED' as const }
        await tx.realtimeEventOutbox.create({ data: { id: eventId, eventId, matchId, event: event as unknown as Prisma.InputJsonValue } })
      }
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10_000 })
  }

  async submit(input: SubmitPredictionInput): Promise<PredictionWindowResponse> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Match" WHERE "id" = ${input.matchId} FOR UPDATE`
        const match = await tx.match.findUnique({ where: { id: input.matchId } })
        if (!match) throw new AppError(404, 'MATCH_NOT_FOUND', 'Match not found.')
        if (match.status !== 'LIVE') throw new AppError(409, 'MATCH_NOT_LIVE', 'Predictions are available only while the match is live.')
        const innings = await tx.innings.findUnique({ where: { matchId_number: { matchId: input.matchId, number: input.innings } } })
        if (!innings) throw new AppError(404, 'INNINGS_NOT_FOUND', 'The requested innings does not exist.')
        if (input.innings !== match.currentInnings || innings.status !== 'IN_PROGRESS') throw new AppError(409, 'INNINGS_NOT_ACTIVE', 'Predictions are available only for the active innings.')
        if (input.over > match.maxOvers) throw new AppError(404, 'OVER_NOT_FOUND', 'The requested over does not exist.')
        const state = stateFromJson(innings.scoreState)
        if (!state) throw new AppError(409, 'INNINGS_STATE_UNAVAILABLE', 'Prediction timing is unavailable for this innings.')
        const upcomingOver = Math.floor(state.legalBalls / 6) + 1
        if (input.over !== upcomingOver) throw new AppError(409, 'PREDICTION_WINDOW_CLOSED', 'Predictions must be submitted for the next over before it starts.')
        const startedDelivery = await tx.delivery.findFirst({ where: { matchId: input.matchId, inningsId: innings.id, overNumber: input.over }, select: { id: true } })
        if (startedDelivery) throw new AppError(409, 'PREDICTION_WINDOW_CLOSED', 'Predictions are locked after the first delivery of the over.')
        const key = { matchId_inningsNumber_overNumber: { matchId: input.matchId, inningsNumber: input.innings, overNumber: input.over } }
        let window = await tx.predictionWindow.findUnique({ where: key })
        if (window && window.status !== 'OPEN') throw new AppError(409, 'PREDICTION_WINDOW_CLOSED', 'This prediction window is locked.')
        if (!window) {
          window = await tx.predictionWindow.create({ data: { matchId: input.matchId, inningsId: innings.id, inningsNumber: input.innings, overNumber: input.over, status: 'OPEN' } })
          const eventId = `prediction-window-open:${input.matchId}:${input.innings}:${input.over}`
          const event = { type: 'prediction-window-open' as const, eventId, matchId: input.matchId, innings: input.innings, over: input.over, status: 'OPEN' as const }
          await tx.realtimeEventOutbox.create({ data: { id: eventId, eventId, matchId: input.matchId, event: event as unknown as Prisma.InputJsonValue } })
        }
        const prediction = await tx.prediction.create({ data: { userId: input.userId, matchId: input.matchId, inningsId: innings.id, inningsNumber: input.innings, overNumber: input.over, bucket: dbBucket(input.bucket), status: 'OPEN' } })
        return windowResponse(input.matchId, input.innings, input.over, 'OPEN', await tx.prediction.count({ where: { matchId: input.matchId, inningsNumber: input.innings, overNumber: input.over } }), publicPrediction(prediction))
      }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10_000 })
    } catch (error) {
      if (error instanceof AppError) throw error
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002') throw new AppError(409, 'PREDICTION_EXISTS', 'You already submitted a prediction for this over.')
      throw error
    }
  }

  async leaderboard(matchId: string): Promise<LeaderboardEntry[] | null> {
    if (!(await this.prisma.match.findUnique({ where: { id: matchId }, select: { id: true } }))) return null
    const totals = await this.prisma.prediction.groupBy({ by: ['userId'], where: { matchId, status: 'SCORED' }, _sum: { points: true }, _count: { _all: true } })
    const userIds = totals.map((total) => total.userId)
    if (userIds.length === 0) return []
    const correct = await this.prisma.prediction.groupBy({ by: ['userId'], where: { matchId, status: 'SCORED', points: 10 }, _count: { _all: true } })
    const users = await this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } })
    const names = new Map(users.map((user) => [user.id, user.name]))
    const correctCounts = new Map(correct.map((item) => [item.userId, item._count._all]))
    return totals.map((total) => ({ userId: total.userId, displayName: names.get(total.userId) ?? 'Fan', points: total._sum.points ?? 0, completedPredictions: total._count._all, correctPredictions: correctCounts.get(total.userId) ?? 0, rank: 0 }))
      .sort((a, b) => b.points - a.points || b.correctPredictions - a.correctPredictions || b.completedPredictions - a.completedPredictions || a.displayName.localeCompare(b.displayName) || a.userId.localeCompare(b.userId))
      .map((entry, index) => ({ ...entry, rank: index + 1 }))
  }
}

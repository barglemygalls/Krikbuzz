import { Prisma, PrismaClient } from '@prisma/client'
import type { BallDelivery, BallStreamEvent, InningsScorecard, MatchStatus, MatchSummary, ScorecardResponse } from '../../../../shared/match-contract.js'
import { applyDelivery, batterView, bowlerView, createInningsState, runRate, type InningsState } from '../cricket/scoring.js'
import { generateDemoDelivery } from '../simulator/outcome-generator.js'
import type { SimulatorRepository } from '../simulator/simulator.service.js'
import { bucketForRuns, scorePrediction } from '../predictions/prediction.service.js'
import type { PredictionRealtimeEvent } from '../../../../shared/match-contract.js'
import type { MatchDetail, MatchRepository } from './match.types.js'

function apiStatus(status: 'LIVE' | 'UPCOMING' | 'COMPLETED'): MatchStatus { return status.toLowerCase() as MatchStatus }
function jsonObject(value: Prisma.JsonValue | null): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}
function jsonArray(value: Prisma.JsonValue | null): unknown[] | null { return Array.isArray(value) ? value : null }
function ballProjection(delivery: {
  sequence: number; innings: { number: number }; overNumber: number; ballNumber: number; batterId: string | null; bowlerId: string | null
  batterRuns: number; extraRuns: number; totalRuns: number; extras: Prisma.JsonValue | null; wickets: Prisma.JsonValue | null
  deliveryType: string; legal: boolean; createdAt: Date; metadata: Prisma.JsonValue | null; event: Prisma.JsonValue | null
  commentary?: { text: string; source: string; createdAt: Date } | null
}): BallDelivery {
  return {
    seq: delivery.sequence, innings: delivery.innings.number, over: delivery.overNumber, ball: delivery.ballNumber,
    batterId: delivery.batterId, bowlerId: delivery.bowlerId, batterRuns: delivery.batterRuns, extraRuns: delivery.extraRuns,
    totalRuns: delivery.totalRuns, extras: jsonObject(delivery.extras), wickets: jsonArray(delivery.wickets),
    deliveryType: delivery.deliveryType, legal: delivery.legal, timestamp: delivery.createdAt.toISOString(), metadata: jsonObject(delivery.metadata),
    ...(jsonObject(delivery.event) ? { event: jsonObject(delivery.event) ?? undefined } : {}),
    ...(delivery.commentary ? { commentary: { text: delivery.commentary.text, source: delivery.commentary.source === 'AI' ? 'AI' as const : 'FALLBACK' as const, createdAt: delivery.commentary.createdAt.toISOString() } } : {}),
  }
}
function stateFromJson(value: Prisma.JsonValue | null): InningsState | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as unknown as InningsState : null
}
function toJson(value: unknown): Prisma.InputJsonValue { return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue }
function readGeneration(metadata: Prisma.JsonValue | null): number {
  const obj = jsonObject(metadata)
  const value = obj?.generation
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? value : 1
}
function computeResultText(
  innings1: InningsState,
  innings2: InningsState,
  teamNames: Map<string, string>,
): string {
  const firstTeam = teamNames.get(innings1.battingTeamId) ?? 'First side'
  const secondTeam = teamNames.get(innings2.battingTeamId) ?? 'Second side'
  if (innings2.runs > innings1.runs) {
    const wicketsInHand = Math.max(0, (innings2.battingOrder.length - 1) - innings2.wickets)
    return `${secondTeam} won by ${wicketsInHand} wicket${wicketsInHand === 1 ? '' : 's'}`
  }
  if (innings2.runs === innings1.runs) {
    return `Match tied (${innings1.runs} each)`
  }
  const margin = innings1.runs - innings2.runs
  return `${firstTeam} won by ${margin} run${margin === 1 ? '' : 's'}`
}
function predictionBucket(value: ReturnType<typeof bucketForRuns>): 'RUNS_0_5' | 'RUNS_6_10' | 'RUNS_11_PLUS' { return value === '0-5' ? 'RUNS_0_5' : value === '6-10' ? 'RUNS_6_10' : 'RUNS_11_PLUS' }

async function persistPredictionEvent(tx: Prisma.TransactionClient, event: PredictionRealtimeEvent) {
  await tx.realtimeEventOutbox.create({ data: { id: event.eventId, eventId: event.eventId, matchId: event.matchId, event: toJson(event) } })
}

type TeamInclude = { position: number; team: { id: string; name: string; shortName: string | null } }
type MatchWithProjection = {
  id: string; status: 'LIVE' | 'UPCOMING' | 'COMPLETED'; isDemo: boolean; seriesName: string | null; format: string | null
  scheduledAt: Date | null; currentInnings: number; resultText: string | null; maxOvers: number; teams: TeamInclude[]
  innings: Array<{ number: number; battingTeamId: string | null; scoreState: Prisma.JsonValue | null; status: string }>
}

function summary(match: MatchWithProjection): MatchSummary {
  const status = apiStatus(match.status)
  const inningsByTeam = new Map<string, InningsState>()
  for (const inning of [...match.innings].sort((a, b) => a.number - b.number)) {
    const state = stateFromJson(inning.scoreState)
    if (inning.battingTeamId && state) inningsByTeam.set(inning.battingTeamId, state)
  }
  const teams = [...match.teams].sort((a, b) => a.position - b.position).map(({ team }) => {
    const state = inningsByTeam.get(team.id)
    return {
      id: team.id, name: team.name, ...(team.shortName ? { shortName: team.shortName } : {}),
      ...(state ? { score: { runs: state.runs, wickets: state.wickets, overs: `${Math.floor(state.legalBalls / 6)}.${state.legalBalls % 6}`, runRate: runRate(state.runs, state.legalBalls) } } : {}),
    }
  })
  if (teams.length !== 2) throw new Error('Match integrity error: exactly two teams are required.')
  const current = match.innings.find((inning) => inning.number === match.currentInnings)
  const currentState = current ? stateFromJson(current.scoreState) : null
  return {
    id: match.id, status, isDemo: match.isDemo,
    statusText: status === 'live' ? 'LIVE' : status === 'upcoming' ? 'SCHEDULED' : 'COMPLETED',
    ...(match.seriesName ? { seriesName: match.seriesName } : {}), ...(match.format ? { format: match.format } : {}),
    ...(match.scheduledAt ? { startTime: match.scheduledAt.toISOString() } : {}),
    ...(status === 'live' ? { inningsLabel: `Innings ${match.currentInnings}` } : {}),
    ...(currentState ? { situation: `${currentState.runs}/${currentState.wickets} · ${Math.floor(currentState.legalBalls / 6)}.${currentState.legalBalls % 6} overs` } : {}),
    ...(match.resultText ? { resultText: match.resultText } : {}),
    teams: teams as MatchSummary['teams'],
  }
}

function createInitialState(inningsNumber: number, maxOvers: number, teams: Array<{ position: number; teamId: string }>, players: Array<{ id: string; teamId: string | null; battingOrder: number | null }>, target?: number) {
  const battingTeamId = teams.find((team) => team.position === (inningsNumber % 2 === 1 ? 0 : 1))?.teamId
  const bowlingTeamId = teams.find((team) => team.position === (inningsNumber % 2 === 1 ? 1 : 0))?.teamId
  if (!battingTeamId || !bowlingTeamId) throw new Error('Demo match must have two ordered teams.')
  const order = (teamId: string) => players.filter((player) => player.teamId === teamId).sort((a, b) => (a.battingOrder ?? 99) - (b.battingOrder ?? 99)).map((player) => player.id)
  return createInningsState({ inningsNumber, battingTeamId, bowlingTeamId, battingOrder: order(battingTeamId), bowlingOrder: order(bowlingTeamId), maxOvers, ...(target === undefined ? {} : { target }) })
}

function scorecardInnings(state: InningsState, names: Map<string, string>): InningsScorecard {
  return {
    inningsNumber: state.inningsNumber, battingTeamId: state.battingTeamId, bowlingTeamId: state.bowlingTeamId,
    runs: state.runs, wickets: state.wickets, legalBalls: state.legalBalls, overs: `${Math.floor(state.legalBalls / 6)}.${state.legalBalls % 6}`,
    runRate: runRate(state.runs, state.legalBalls), ...(state.target === undefined ? {} : { target: state.target }),
    status: state.status, ...(state.completionReason ? { completionReason: state.completionReason } : {}),
    strikerId: state.strikerId, nonStrikerId: state.nonStrikerId,
    batters: state.battingOrder.map((playerId) => ({ ...batterView(state.batters[playerId]), name: names.get(playerId) ?? 'Unknown player', status: state.batters[playerId].dismissed ? 'out' : playerId === state.strikerId || playerId === state.nonStrikerId ? 'batting' : 'yetToBat' })),
    bowlers: state.bowlingOrder.map((playerId) => ({ ...bowlerView(state.bowlers[playerId]), name: names.get(playerId) ?? 'Unknown player' })),
  }
}

export interface PrismaMatchRepositoryOptions {
  resetPauseMs?: number
  onMatchReset?: (matchId: string, generation: number) => void
  now?: () => Date
}

export class PrismaMatchRepository implements MatchRepository, SimulatorRepository {
  private readonly resetPauseMs: number
  private readonly onMatchReset?: (matchId: string, generation: number) => void
  private readonly now: () => Date

  constructor(private readonly prisma: PrismaClient, private readonly demoMatchId = 'demo', options: PrismaMatchRepositoryOptions = {}) {
    this.resetPauseMs = options.resetPauseMs ?? 15_000
    this.onMatchReset = options.onMatchReset
    this.now = options.now ?? (() => new Date())
  }

  async listMatches(): Promise<MatchSummary[]> {
    const matches = await this.prisma.match.findMany({ include: { teams: { include: { team: true }, orderBy: { position: 'asc' } }, innings: { orderBy: { number: 'asc' } } } })
    const priority = { LIVE: 0, UPCOMING: 1, COMPLETED: 2 } as const
    matches.sort((a, b) => {
      const difference = priority[a.status] - priority[b.status]
      if (difference) return difference
      if (a.status === 'UPCOMING') return (a.scheduledAt?.getTime() ?? Number.MAX_SAFE_INTEGER) - (b.scheduledAt?.getTime() ?? Number.MAX_SAFE_INTEGER)
      if (a.status === 'COMPLETED') return (b.completedAt?.getTime() ?? b.updatedAt.getTime()) - (a.completedAt?.getTime() ?? a.updatedAt.getTime())
      return a.id.localeCompare(b.id)
    })
    return matches.map(summary)
  }

  async getMatch(id: string): Promise<MatchDetail | null> {
    const match = await this.prisma.match.findUnique({
      where: { id }, include: { teams: { include: { team: true }, orderBy: { position: 'asc' } }, innings: { orderBy: { number: 'asc' } }, _count: { select: { deliveries: true } }, deliveries: { select: { sequence: true }, orderBy: { sequence: 'desc' }, take: 1 } },
    })
    if (!match) return null
    return {
      ...summary(match), title: match.title, ...(match.venue ? { venue: match.venue } : {}), currentInnings: match.currentInnings,
      createdAt: match.createdAt.toISOString(), updatedAt: match.updatedAt.toISOString(), deliveryCount: match._count.deliveries,
      ...(match.deliveries[0] ? { lastSequence: match.deliveries[0].sequence } : {}),
    }
  }

  async matchExists(id: string): Promise<boolean> { return (await this.prisma.match.count({ where: { id } })) > 0 }

  async listBallsAfter(matchId: string, since: number): Promise<BallDelivery[]> {
    const records = await this.prisma.delivery.findMany({ where: { matchId, sequence: { gt: since } }, include: { innings: { select: { number: true } }, commentary: { select: { text: true, source: true, createdAt: true } } }, orderBy: { sequence: 'asc' } })
    return records.map(ballProjection)
  }

  async listBallPage(matchId: string, since: number, through: number, limit: number): Promise<BallDelivery[]> {
    const records = await this.prisma.delivery.findMany({ where: { matchId, sequence: { gt: since, lte: through } }, include: { innings: { select: { number: true } }, commentary: { select: { text: true, source: true, createdAt: true } } }, orderBy: { sequence: 'asc' }, take: Math.min(200, Math.max(1, limit)) })
    return records.map(ballProjection)
  }

  async latestSequence(matchId: string): Promise<number> {
    const latest = await this.prisma.delivery.aggregate({ where: { matchId }, _max: { sequence: true } })
    return latest._max.sequence ?? 0
  }

  async listStreamAfter(matchId: string, since: number, through: number, limit: number): Promise<BallStreamEvent[]> {
    const records = await this.prisma.delivery.findMany({
      where: { matchId, sequence: { gt: since, lte: through } },
      include: { innings: { select: { number: true } }, outboxEvent: true },
      orderBy: { sequence: 'asc' }, take: Math.max(1, Math.min(100, limit)),
    })
    const maxOvers = await this.prisma.match.findUnique({ where: { id: matchId }, select: { maxOvers: true } }).then((match) => match?.maxOvers ?? 20)
    return records.map((delivery) => {
      const persisted = delivery.outboxEvent?.event
      if (persisted && typeof persisted === 'object' && !Array.isArray(persisted)) return persisted as unknown as BallStreamEvent
      const ball = ballProjection(delivery)
      return { ...ball, type: 'ball', matchId, currentInnings: delivery.innings.number, maxOvers } as BallStreamEvent
    })
  }

  async getScorecard(matchId: string): Promise<ScorecardResponse | null> {
    return this.prisma.$transaction(async (tx) => {
      const match = await tx.match.findUnique({ where: { id: matchId }, include: { innings: { orderBy: { number: 'asc' } } } })
      if (!match) return null
      const latest = await tx.delivery.aggregate({ where: { matchId }, _max: { sequence: true } })
      const states = match.innings.map((innings) => stateFromJson(innings.scoreState)).filter((state): state is InningsState => state !== null)
      const playerIds = [...new Set(states.flatMap((state) => [...state.battingOrder, ...state.bowlingOrder]))]
      const players = await tx.player.findMany({ where: { id: { in: playerIds } }, select: { id: true, name: true } })
      const names = new Map(players.map((player) => [player.id, player.name]))
      return {
        matchId,
        maxOvers: match.maxOvers,
        currentInnings: match.currentInnings,
        lastSequence: latest._max.sequence ?? 0,
        status: apiStatus(match.status),
        ...(match.resultText ? { resultText: match.resultText } : {}),
        generation: readGeneration(match.metadata),
        innings: states.map((state) => scorecardInnings(state, names)),
      }
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead })
  }

  async claimLease(ownerId: string, leaseMs: number): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<Array<{ ownerId: string }>>`
      INSERT INTO "SimulatorLease" ("matchId", "ownerId", "expiresAt", "updatedAt")
      SELECT "id", ${ownerId}, NOW() + (${leaseMs} * INTERVAL '1 millisecond'), NOW() FROM "Match" WHERE "id" = ${this.demoMatchId}
      ON CONFLICT ("matchId") DO UPDATE SET "ownerId" = EXCLUDED."ownerId", "expiresAt" = EXCLUDED."expiresAt", "updatedAt" = NOW()
      WHERE "SimulatorLease"."expiresAt" <= NOW() OR "SimulatorLease"."ownerId" = EXCLUDED."ownerId"
      RETURNING "ownerId"
    `
    return rows[0]?.ownerId === ownerId
  }

  async releaseLease(ownerId: string): Promise<void> {
    await this.prisma.simulatorLease.deleteMany({ where: { matchId: this.demoMatchId, ownerId } })
  }

  async generateAndPersistNext(ownerId: string): Promise<boolean> {
    let resetGeneration: number | undefined
    const committed = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Match" WHERE "id" = ${this.demoMatchId} FOR UPDATE`
      await tx.$queryRaw`SELECT "matchId" FROM "SimulatorLease" WHERE "matchId" = ${this.demoMatchId} FOR UPDATE`
      const lease = await tx.simulatorLease.findUnique({ where: { matchId: this.demoMatchId } })
      if (!lease || lease.ownerId !== ownerId || lease.expiresAt.getTime() <= Date.now()) return false
      const match = await tx.match.findUnique({ where: { id: this.demoMatchId }, include: { teams: { include: { team: { select: { id: true, name: true } } }, orderBy: { position: 'asc' } } } })
      if (!match) throw new Error('The seeded demo match is missing.')
      if (match.teams.length !== 2) throw new Error('The seeded demo match is missing its teams.')
      if (match.status === 'COMPLETED') {
        const currentTime = this.now()
        const completedAtMs = match.completedAt?.getTime() ?? 0
        if (currentTime.getTime() - completedAtMs < this.resetPauseMs) return false
        const nextGeneration = readGeneration(match.metadata) + 1
        await tx.realtimeEventOutbox.deleteMany({ where: { matchId: this.demoMatchId } })
        await tx.outboxEvent.deleteMany({ where: { matchId: this.demoMatchId } })
        await tx.deliveryCommentary.deleteMany({ where: { matchId: this.demoMatchId } })
        await tx.prediction.deleteMany({ where: { matchId: this.demoMatchId } })
        await tx.predictionWindow.deleteMany({ where: { matchId: this.demoMatchId } })
        await tx.chatMessage.deleteMany({ where: { matchId: this.demoMatchId } })
        await tx.delivery.deleteMany({ where: { matchId: this.demoMatchId } })
        await tx.innings.deleteMany({ where: { matchId: this.demoMatchId } })
        const players = await tx.player.findMany({ where: { teamId: { in: match.teams.map((team) => team.teamId) } }, select: { id: true, teamId: true, battingOrder: true } })
        const freshState = createInitialState(1, match.maxOvers, match.teams, players)
        await tx.innings.create({ data: { matchId: this.demoMatchId, number: 1, battingTeamId: freshState.battingTeamId, scoreState: toJson(freshState) } })
        const existingMetadata = jsonObject(match.metadata) ?? {}
        await tx.match.update({
          where: { id: this.demoMatchId },
          data: {
            status: 'LIVE',
            completedAt: null,
            resultText: null,
            currentInnings: 1,
            metadata: toJson({ ...existingMetadata, generation: nextGeneration }),
          },
        })
        resetGeneration = nextGeneration
        return true
      }
      if (match.status !== 'LIVE') return false
      const current = await tx.innings.findFirst({ where: { matchId: this.demoMatchId, number: match.currentInnings } })
      if (!current) throw new Error('The current demo innings is missing.')
      const state = stateFromJson(current.scoreState)
      if (!state || state.status !== 'inProgress') throw new Error('The current demo innings has no active score state.')
      const event = generateDemoDelivery(state)
      const applied = applyDelivery(state, event)
      const windowKey = { matchId_inningsNumber_overNumber: { matchId: this.demoMatchId, inningsNumber: current.number, overNumber: applied.over } }
      let window = await tx.predictionWindow.findUnique({ where: windowKey })
      const predictionWindowStarted = !window || window.status === 'OPEN'
      if (!window) {
        window = await tx.predictionWindow.create({ data: { matchId: this.demoMatchId, inningsId: current.id, inningsNumber: current.number, overNumber: applied.over, status: 'LOCKED', startedAt: new Date(event.timestamp) } })
      } else if (window.status === 'OPEN') {
        window = await tx.predictionWindow.update({ where: { id: window.id }, data: { status: 'LOCKED', startedAt: new Date(event.timestamp) } })
      }
      if (predictionWindowStarted) {
        await tx.prediction.updateMany({ where: { matchId: this.demoMatchId, inningsNumber: current.number, overNumber: applied.over, status: 'OPEN' }, data: { status: 'LOCKED' } })
        await persistPredictionEvent(tx, { type: 'prediction-window-locked', eventId: `prediction-window-locked:${this.demoMatchId}:${current.number}:${applied.over}`, matchId: this.demoMatchId, innings: current.number, over: applied.over, status: 'LOCKED' })
      }
      const latest = await tx.delivery.aggregate({ where: { matchId: this.demoMatchId }, _max: { sequence: true } })
      const sequence = (latest._max.sequence ?? 0) + 1
      const delivery = await tx.delivery.create({ data: {
        id: `${this.demoMatchId}-${sequence}`, matchId: this.demoMatchId, inningsId: current.id, sequence, overNumber: applied.over, ballNumber: applied.ball,
        batterId: event.strikerId, bowlerId: event.bowlerId, batterRuns: event.batterRuns, extraRuns: applied.extraRuns,
        totalRuns: applied.totalRuns, legal: applied.legal,
        deliveryType: event.extras.wide !== undefined ? 'wide' : event.extras.noBall !== undefined ? 'noBall' : event.extras.bye !== undefined ? 'bye' : event.extras.legBye !== undefined ? 'legBye' : 'legal',
        extras: toJson(event.extras), wickets: toJson(event.wicket ? [event.wicket] : []), event: toJson(event),
        createdAt: new Date(event.timestamp),
      } })
      await tx.innings.update({ where: { id: current.id }, data: { scoreState: toJson(applied.state), status: applied.state.status === 'complete' ? 'COMPLETED' : 'IN_PROGRESS', completionReason: applied.state.completionReason ?? null, ...(applied.state.status === 'complete' ? { endedAt: new Date() } : {}) } })
      const overCompleted = (applied.legal && applied.state.legalBalls % 6 === 0) || applied.state.status === 'complete'
      if (overCompleted && window.status === 'LOCKED') {
        const overTotals = await tx.delivery.aggregate({ where: { matchId: this.demoMatchId, inningsId: current.id, overNumber: applied.over }, _sum: { totalRuns: true } })
        const actualRuns = overTotals._sum.totalRuns ?? 0
        const actualBucket = bucketForRuns(actualRuns)
        await tx.predictionWindow.update({ where: { id: window.id }, data: { status: 'COMPLETED', actualRuns, actualBucket: predictionBucket(actualBucket), completedAt: new Date(event.timestamp) } })
        const predictions = await tx.prediction.findMany({ where: { matchId: this.demoMatchId, inningsNumber: current.number, overNumber: applied.over, status: 'LOCKED' }, select: { id: true, bucket: true } })
        for (const prediction of predictions) {
          const predictedBucket = prediction.bucket === 'RUNS_0_5' ? '0-5' : prediction.bucket === 'RUNS_6_10' ? '6-10' : '11+'
          await tx.prediction.update({ where: { id: prediction.id }, data: { status: 'SCORED', actualRuns, actualBucket: predictionBucket(actualBucket), points: scorePrediction(predictedBucket, actualBucket), settledAt: new Date(event.timestamp) } })
        }
        await tx.predictionWindow.update({ where: { id: window.id }, data: { status: 'SCORED', scoredAt: new Date(event.timestamp) } })
        await persistPredictionEvent(tx, { type: 'over-completed', eventId: `over-completed:${this.demoMatchId}:${current.number}:${applied.over}`, matchId: this.demoMatchId, innings: current.number, over: applied.over, status: 'COMPLETED', actualRuns, actualBucket })
        await persistPredictionEvent(tx, { type: 'prediction-results', eventId: `prediction-results:${this.demoMatchId}:${current.number}:${applied.over}`, matchId: this.demoMatchId, innings: current.number, over: applied.over, status: 'SCORED', actualRuns, actualBucket })
        await persistPredictionEvent(tx, { type: 'leaderboard-updated', eventId: `leaderboard-updated:${this.demoMatchId}:${current.number}:${applied.over}`, matchId: this.demoMatchId, innings: current.number, over: applied.over, status: 'SCORED', actualRuns, actualBucket })
      }
      let nextState: InningsState | undefined
      let resultingCurrentInnings = current.number
      if (applied.state.status === 'complete') {
        if (current.number >= 2) {
          const innings1Row = await tx.innings.findUnique({ where: { matchId_number: { matchId: this.demoMatchId, number: 1 } }, select: { scoreState: true } })
          const innings1State = stateFromJson(innings1Row?.scoreState ?? null)
          const teamNames = new Map(match.teams.map((entry) => [entry.team.id, entry.team.name]))
          const resultText = innings1State
            ? computeResultText(innings1State, applied.state, teamNames)
            : `${teamNames.get(applied.state.battingTeamId) ?? 'Match'} completed`
          await tx.match.update({
            where: { id: this.demoMatchId },
            data: { status: 'COMPLETED', completedAt: this.now(), resultText },
          })
        } else {
          const nextNumber = current.number + 1
          const target = applied.state.runs + 1
          const players = await tx.player.findMany({ where: { teamId: { in: match.teams.map((team) => team.teamId) } }, select: { id: true, teamId: true, battingOrder: true } })
          nextState = createInitialState(nextNumber, match.maxOvers, match.teams, players, target)
          await tx.innings.create({ data: { matchId: this.demoMatchId, number: nextNumber, battingTeamId: nextState.battingTeamId, target, scoreState: toJson(nextState) } })
          await tx.match.update({ where: { id: this.demoMatchId }, data: { currentInnings: nextNumber } })
          resultingCurrentInnings = nextNumber
        }
      }
      const playerIds = [...new Set([...applied.state.battingOrder, ...applied.state.bowlingOrder, ...(nextState ? [...nextState.battingOrder, ...nextState.bowlingOrder] : [])])]
      const playerNames = await tx.player.findMany({ where: { id: { in: playerIds } }, select: { id: true, name: true } })
      const names = new Map(playerNames.map((player) => [player.id, player.name]))
      const streamEvent: BallStreamEvent = {
        type: 'ball', matchId: this.demoMatchId, seq: delivery.sequence, innings: current.number, over: delivery.overNumber, ball: delivery.ballNumber,
        batterId: delivery.batterId, bowlerId: delivery.bowlerId, batterRuns: delivery.batterRuns, extraRuns: delivery.extraRuns, totalRuns: delivery.totalRuns,
        extras: jsonObject(delivery.extras), wickets: jsonArray(delivery.wickets), deliveryType: delivery.deliveryType, legal: delivery.legal,
        timestamp: delivery.createdAt.toISOString(), metadata: jsonObject(delivery.metadata), event: jsonObject(delivery.event) ?? {},
        score: scorecardInnings(applied.state, names), currentInnings: resultingCurrentInnings, maxOvers: match.maxOvers,
        ...(nextState ? { nextInnings: scorecardInnings(nextState, names) } : {}),
      }
      await tx.outboxEvent.create({ data: { id: `outbox-${this.demoMatchId}-${sequence}`, matchId: this.demoMatchId, sequence, deliveryId: delivery.id, event: toJson(streamEvent) } })
      return true
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10_000 })
    if (resetGeneration !== undefined) {
      this.onMatchReset?.(this.demoMatchId, resetGeneration)
    }
    return committed
  }
}

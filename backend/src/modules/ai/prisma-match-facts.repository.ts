import { Prisma, PrismaClient } from '@prisma/client'
import type { InningsScorecard } from '../../../../shared/match-contract.js'
import { batterView, bowlerView, runRate, type InningsState } from '../cricket/scoring.js'
import type { MatchFactsRepository } from './ask.service.js'
import type { ExtrasBreakdown, MatchFacts } from './match-facts.js'

function stateFromJson(value: Prisma.JsonValue | null): InningsState | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as unknown as InningsState : null
}

function parseWicketKind(wickets: Prisma.JsonValue | null): string | undefined {
  if (!Array.isArray(wickets) || wickets.length === 0) return undefined
  const first = wickets[0]
  if (first && typeof first === 'object' && !Array.isArray(first) && typeof (first as Record<string, unknown>).kind === 'string') {
    return (first as Record<string, unknown>).kind as string
  }
  return 'wicket'
}

function scorecardFromState(state: InningsState, names: Map<string, string>): InningsScorecard {
  return {
    inningsNumber: state.inningsNumber,
    battingTeamId: state.battingTeamId,
    bowlingTeamId: state.bowlingTeamId,
    runs: state.runs,
    wickets: state.wickets,
    legalBalls: state.legalBalls,
    overs: `${Math.floor(state.legalBalls / 6)}.${state.legalBalls % 6}`,
    runRate: runRate(state.runs, state.legalBalls),
    ...(state.target === undefined ? {} : { target: state.target }),
    status: state.status,
    ...(state.completionReason ? { completionReason: state.completionReason } : {}),
    strikerId: state.strikerId,
    nonStrikerId: state.nonStrikerId,
    batters: state.battingOrder.map((playerId) => ({
      ...batterView(state.batters[playerId]),
      name: names.get(playerId) ?? 'Unknown player',
      status: state.batters[playerId].dismissed ? 'out' : playerId === state.strikerId || playerId === state.nonStrikerId ? 'batting' : 'yetToBat',
    })),
    bowlers: state.bowlingOrder.map((playerId) => ({
      ...bowlerView(state.bowlers[playerId]),
      name: names.get(playerId) ?? 'Unknown player',
    })),
  }
}

export class PrismaMatchFactsRepository implements MatchFactsRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async getMatchFacts(matchId: string): Promise<MatchFacts | null> {
    const match = await this.prisma.match.findUnique({
      where: { id: matchId },
      include: {
        teams: { include: { team: { select: { id: true, name: true } } }, orderBy: { position: 'asc' } },
        innings: { orderBy: { number: 'asc' } },
        _count: { select: { deliveries: true } },
      },
    })
    if (!match) return null

    const states = match.innings.map((inn) => stateFromJson(inn.scoreState)).filter((s): s is InningsState => s !== null)
    const playerIds = [...new Set(states.flatMap((state) => [...state.battingOrder, ...state.bowlingOrder]))]
    const players = await this.prisma.player.findMany({ where: { id: { in: playerIds } }, select: { id: true, name: true } })
    const names = new Map(players.map((p) => [p.id, p.name]))

    const allDeliveries = await this.prisma.delivery.findMany({
      where: { matchId },
      select: {
        innings: { select: { number: true } },
        extras: true,
      },
    })
    const extrasByInnings: Record<number, ExtrasBreakdown> = {}
    for (const delivery of allDeliveries) {
      const inn = delivery.innings.number
      const bucket = (extrasByInnings[inn] ??= { wides: 0, noBalls: 0, byes: 0, legByes: 0, total: 0 })
      const extras = delivery.extras && typeof delivery.extras === 'object' && !Array.isArray(delivery.extras) ? delivery.extras as Record<string, unknown> : {}
      const w = typeof extras.wide === 'number' ? extras.wide : 0
      const nb = typeof extras.noBall === 'number' ? extras.noBall : 0
      const b = typeof extras.bye === 'number' ? extras.bye : 0
      const lb = typeof extras.legBye === 'number' ? extras.legBye : 0
      bucket.wides += w
      bucket.noBalls += nb
      bucket.byes += b
      bucket.legByes += lb
      bucket.total += w + nb + b + lb
    }

    const recent = await this.prisma.delivery.findMany({
      where: { matchId },
      include: {
        innings: { select: { number: true } },
        batter: { select: { name: true } },
        bowler: { select: { name: true } },
      },
      orderBy: { sequence: 'desc' },
      take: 12,
    })

    return {
      matchId: match.id,
      title: match.title,
      status: match.status.toLowerCase() as MatchFacts['status'],
      isDemo: match.isDemo,
      ...(match.venue ? { venue: match.venue } : {}),
      ...(match.format ? { format: match.format } : {}),
      maxOvers: match.maxOvers,
      currentInnings: match.currentInnings,
      ...(match.resultText ? { resultText: match.resultText } : {}),
      teams: match.teams.map((entry) => entry.team),
      innings: states.map((state) => scorecardFromState(state, names)),
      deliveryCount: match._count.deliveries,
      extrasByInnings,
      recentBalls: recent.map((delivery) => ({
        seq: delivery.sequence,
        innings: delivery.innings.number,
        over: delivery.overNumber,
        ball: delivery.ballNumber,
        batterName: delivery.batter?.name ?? 'Batter',
        bowlerName: delivery.bowler?.name ?? 'Bowler',
        totalRuns: delivery.totalRuns,
        deliveryType: delivery.deliveryType,
        ...(parseWicketKind(delivery.wickets) ? { wicketKind: parseWicketKind(delivery.wickets) } : {}),
      })),
      playerNames: names,
    }
  }
}

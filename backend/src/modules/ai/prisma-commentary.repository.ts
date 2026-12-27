import { Prisma, PrismaClient } from '@prisma/client'
import type { BallCommentaryEvent } from '../../../../shared/match-contract.js'
import { oversNotation } from '../cricket/scoring.js'
import type { DeliveryCommentaryContext } from './ai-provider.js'
import type { CommentaryRepository, PendingCommentaryDelivery, SaveCommentaryInput } from './commentary.worker.js'

function parseWicketKind(wickets: Prisma.JsonValue | null): string | undefined {
  if (!Array.isArray(wickets) || wickets.length === 0) return undefined
  const first = wickets[0]
  if (first && typeof first === 'object' && !Array.isArray(first) && typeof (first as Record<string, unknown>).kind === 'string') {
    return (first as Record<string, unknown>).kind as string
  }
  return 'wicket'
}

export class PrismaCommentaryRepository implements CommentaryRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async listPendingDeliveries(limit: number): Promise<PendingCommentaryDelivery[]> {
    const deliveries = await this.prisma.delivery.findMany({
      where: { commentary: null },
      include: {
        batter: { select: { name: true } },
        bowler: { select: { name: true } },
        match: {
          select: {
            title: true,
            teams: { include: { team: { select: { id: true, name: true } } }, orderBy: { position: 'asc' } },
          },
        },
        innings: {
          select: {
            id: true,
            number: true,
            battingTeamId: true,
            target: true,
          },
        },
      },
      orderBy: [{ createdAt: 'asc' }, { sequence: 'asc' }],
      take: Math.max(1, Math.min(limit, 50)),
    })

    const results: PendingCommentaryDelivery[] = []
    for (const delivery of deliveries) {
      const cumulative = await this.prisma.delivery.findMany({
        where: {
          matchId: delivery.matchId,
          inningsId: delivery.inningsId,
          sequence: { lte: delivery.sequence },
        },
        select: { totalRuns: true, legal: true, wickets: true },
      })
      const inningsRuns = cumulative.reduce((sum, item) => sum + item.totalRuns, 0)
      const legalBalls = cumulative.filter((item) => item.legal).length
      const inningsWickets = cumulative.filter((item) => Array.isArray(item.wickets) && item.wickets.length > 0).length
      const battingTeam = delivery.match.teams.find((t) => t.team.id === delivery.innings.battingTeamId)?.team.name ?? 'Batting side'
      const bowlingTeam = delivery.match.teams.find((t) => t.team.id !== delivery.innings.battingTeamId)?.team.name ?? 'Bowling side'
      const deliveryType = (['legal', 'wide', 'noBall', 'bye', 'legBye'].includes(delivery.deliveryType) ? delivery.deliveryType : 'legal') as DeliveryCommentaryContext['deliveryType']

      results.push({
        deliveryId: delivery.id,
        context: {
          matchId: delivery.matchId,
          matchTitle: delivery.match.title,
          seq: delivery.sequence,
          inningsNumber: delivery.innings.number,
          over: delivery.overNumber,
          ball: delivery.ballNumber,
          battingTeam,
          bowlingTeam,
          batterName: delivery.batter?.name ?? 'Batter',
          bowlerName: delivery.bowler?.name ?? 'Bowler',
          batterRuns: delivery.batterRuns,
          extraRuns: delivery.extraRuns,
          totalRuns: delivery.totalRuns,
          deliveryType,
          legal: delivery.legal,
          ...(parseWicketKind(delivery.wickets) ? { wicketKind: parseWicketKind(delivery.wickets) } : {}),
          inningsRuns,
          inningsWickets,
          oversText: oversNotation(legalBalls),
          ...(delivery.innings.target !== null ? { target: delivery.innings.target } : {}),
        },
      })
    }
    return results
  }

  async saveCommentaryAndEvent(input: SaveCommentaryInput): Promise<boolean> {
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.deliveryCommentary.create({
          data: {
            deliveryId: input.deliveryId,
            matchId: input.matchId,
            sequence: input.sequence,
            text: input.text,
            source: input.source,
            provider: input.provider,
            createdAt: input.createdAt,
          },
        })
        const eventId = `ball-commentary:${input.matchId}:${input.sequence}`
        const event: BallCommentaryEvent = {
          type: 'ball-commentary',
          eventId,
          matchId: input.matchId,
          seq: input.sequence,
          commentary: {
            text: input.text,
            source: input.source,
            createdAt: input.createdAt.toISOString(),
          },
        }
        await tx.realtimeEventOutbox.create({
          data: {
            id: eventId,
            eventId,
            matchId: input.matchId,
            event: event as unknown as Prisma.InputJsonValue,
          },
        })
      }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10_000 })
      return true
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002') {
        return false
      }
      throw error
    }
  }
}

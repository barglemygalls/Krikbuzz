import { PrismaClient } from '@prisma/client'
import type { BallCommentaryEvent, ChatRealtimeEvent, PredictionRealtimeEvent } from '../../../../shared/match-contract.js'
import type { OutboxRepository, PendingOutboxEvent } from './outbox-publisher.js'

export class PrismaRealtimeEventRepository implements OutboxRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async listPending(limit: number): Promise<PendingOutboxEvent[]> {
    const records = await this.prisma.realtimeEventOutbox.findMany({ where: { publishedAt: null }, orderBy: [{ createdAt: 'asc' }, { eventId: 'asc' }], take: Math.max(1, Math.min(limit, 250)) })
    return records.map((record) => ({ id: record.id, event: record.event as unknown as PredictionRealtimeEvent | ChatRealtimeEvent | BallCommentaryEvent, createdAt: record.createdAt, attempts: record.attempts }))
  }

  async markPublished(id: string, publishedAt: Date): Promise<void> {
    await this.prisma.realtimeEventOutbox.update({ where: { id }, data: { publishedAt, lastError: null } })
  }

  async recordFailure(id: string, message: string): Promise<void> {
    await this.prisma.realtimeEventOutbox.update({ where: { id }, data: { attempts: { increment: 1 }, lastError: message.slice(0, 500) } })
  }
}

import { PrismaClient } from '@prisma/client'
import type { BallStreamEvent } from '../../../../shared/match-contract.js'
import type { OutboxRepository, PendingOutboxEvent } from './outbox-publisher.js'

export class PrismaOutboxRepository implements OutboxRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async listPending(limit: number): Promise<PendingOutboxEvent[]> {
    const records = await this.prisma.outboxEvent.findMany({ where: { publishedAt: null }, orderBy: [{ matchId: 'asc' }, { sequence: 'asc' }], take: Math.max(1, Math.min(limit, 250)) })
    return records.map((record) => ({ id: record.id, event: record.event as unknown as BallStreamEvent, createdAt: record.createdAt, attempts: record.attempts }))
  }

  async markPublished(id: string, publishedAt: Date): Promise<void> {
    await this.prisma.outboxEvent.update({ where: { id }, data: { publishedAt, lastError: null } })
  }

  async recordFailure(id: string, message: string): Promise<void> {
    await this.prisma.outboxEvent.update({ where: { id }, data: { attempts: { increment: 1 }, lastError: message.slice(0, 500) } })
  }
}

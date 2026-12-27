import { Prisma, PrismaClient } from '@prisma/client'
import type { ChatHistoryResponse, ChatMessageRecord, ChatRealtimeEvent } from '../../../../shared/match-contract.js'
import { AppError } from '../../errors/app-error.js'
import type { ChatRepository, CreateApprovedChatMessageInput, ListChatMessagesInput } from './chat.service.js'

function projectMessage(row: {
  id: string
  matchId: string
  text: string
  createdAt: Date
  user: { id: string; name: string }
}): ChatMessageRecord {
  return {
    id: row.id,
    matchId: row.matchId,
    author: { id: row.user.id, name: row.user.name },
    text: row.text,
    createdAt: row.createdAt.toISOString(),
  }
}

export class PrismaChatRepository implements ChatRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async matchExists(matchId: string): Promise<boolean> {
    return (await this.prisma.match.count({ where: { id: matchId } })) > 0
  }

  async listMessages(input: ListChatMessagesInput): Promise<ChatHistoryResponse | null> {
    if (!(await this.matchExists(input.matchId))) return null
    const limit = Math.max(1, Math.min(100, input.limit))

    if (input.after) {
      const cursor = await this.prisma.chatMessage.findFirst({
        where: { id: input.after, matchId: input.matchId, moderation: 'APPROVED' },
        select: { id: true, createdAt: true },
      })
      if (!cursor) throw new AppError(400, 'INVALID_CURSOR', 'The requested chat cursor does not exist for this match.')
      const rows = await this.prisma.chatMessage.findMany({
        where: {
          matchId: input.matchId,
          moderation: 'APPROVED',
          OR: [
            { createdAt: { gt: cursor.createdAt } },
            { createdAt: cursor.createdAt, id: { gt: cursor.id } },
          ],
        },
        include: { user: { select: { id: true, name: true } } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: limit + 1,
      })
      const hasMore = rows.length > limit
      const page = (hasMore ? rows.slice(0, limit) : rows).map(projectMessage)
      return {
        matchId: input.matchId,
        messages: page,
        hasMore,
        nextCursor: page.at(-1)?.id ?? null,
      }
    }

    let where: Prisma.ChatMessageWhereInput = { matchId: input.matchId, moderation: 'APPROVED' }
    if (input.before) {
      const cursor = await this.prisma.chatMessage.findFirst({
        where: { id: input.before, matchId: input.matchId, moderation: 'APPROVED' },
        select: { id: true, createdAt: true },
      })
      if (!cursor) throw new AppError(400, 'INVALID_CURSOR', 'The requested chat cursor does not exist for this match.')
      where = {
        ...where,
        OR: [
          { createdAt: { lt: cursor.createdAt } },
          { createdAt: cursor.createdAt, id: { lt: cursor.id } },
        ],
      }
    }

    const rows = await this.prisma.chatMessage.findMany({
      where,
      include: { user: { select: { id: true, name: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    })
    const hasMore = rows.length > limit
    const page = (hasMore ? rows.slice(0, limit) : rows).reverse().map(projectMessage)
    return {
      matchId: input.matchId,
      messages: page,
      hasMore,
      nextCursor: page[0]?.id ?? null,
    }
  }

  async createApprovedMessage(input: CreateApprovedChatMessageInput): Promise<ChatMessageRecord> {
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.chatMessage.create({
        data: {
          matchId: input.matchId,
          userId: input.userId,
          text: input.text,
          moderation: 'APPROVED',
          moderatedAt: input.moderatedAt,
          createdAt: input.moderatedAt,
        },
        include: { user: { select: { id: true, name: true } } },
      })
      const message = projectMessage(created)
      const eventId = `chat-message:${message.id}`
      const event: ChatRealtimeEvent = {
        type: 'chat-message',
        eventId,
        matchId: input.matchId,
        message,
      }
      await tx.realtimeEventOutbox.create({
        data: {
          id: eventId,
          eventId,
          matchId: input.matchId,
          event: event as unknown as Prisma.InputJsonValue,
        },
      })
      return message
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 10_000 })
  }
}

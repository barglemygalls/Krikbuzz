import type { ChatHistoryResponse, ChatMessageRecord } from '../../../../shared/match-contract.js'
import { AppError } from '../../errors/app-error.js'
import { validateModerationDecision, type ModerationProvider } from './moderation.js'
import { createSlidingWindowRateLimiter, type ChatRateLimiter } from './rate-limiter.js'

export const CHAT_RATE_LIMIT_MAX = 5
export const CHAT_RATE_LIMIT_WINDOW_MS = 10_000

export class RateLimitError extends AppError {
  constructor(readonly retryAfterMs: number) {
    super(
      429,
      'CHAT_RATE_LIMITED',
      `Rate limit exceeded. You can send up to ${CHAT_RATE_LIMIT_MAX} messages every ${CHAT_RATE_LIMIT_WINDOW_MS / 1000} seconds.`,
      [{ field: 'retryAfterSeconds', message: String(Math.max(1, Math.ceil(retryAfterMs / 1000))) }],
    )
  }
}

export interface ListChatMessagesInput {
  matchId: string
  limit: number
  before?: string
  after?: string
}

export interface CreateApprovedChatMessageInput {
  matchId: string
  userId: string
  text: string
  moderatedAt: Date
}

export interface ChatRepository {
  matchExists(matchId: string): Promise<boolean>
  listMessages(input: ListChatMessagesInput): Promise<ChatHistoryResponse | null>
  createApprovedMessage(input: CreateApprovedChatMessageInput): Promise<ChatMessageRecord>
}

export interface PostChatMessageInput {
  matchId: string
  userId: string
  text: string
}

export interface ChatService {
  listMessages(input: ListChatMessagesInput): Promise<ChatHistoryResponse | null>
  postMessage(input: PostChatMessageInput): Promise<ChatMessageRecord>
}

export function createChatService(
  repository: ChatRepository,
  moderation: ModerationProvider,
  rateLimiter: ChatRateLimiter = createSlidingWindowRateLimiter({ maxRequests: CHAT_RATE_LIMIT_MAX, windowMs: CHAT_RATE_LIMIT_WINDOW_MS }),
  now: () => Date = () => new Date(),
): ChatService {
  return {
    listMessages: (input) => repository.listMessages(input),
    async postMessage(input) {
      const text = input.text.trim()
      if (!text) throw new AppError(400, 'VALIDATION_ERROR', 'Message cannot be empty.', [{ field: 'text', message: 'Message cannot be empty.' }])
      if (!(await repository.matchExists(input.matchId))) {
        throw new AppError(404, 'MATCH_NOT_FOUND', 'Match not found.')
      }

      const limit = rateLimiter.consume(input.userId)
      if (!limit.allowed) {
        throw new RateLimitError(limit.retryAfterMs)
      }

      let rawDecision: unknown
      try {
        rawDecision = await moderation.moderate(text, { matchId: input.matchId, userId: input.userId })
      } catch (error) {
        if (error instanceof AppError) throw error
        throw new AppError(503, 'MODERATION_UNAVAILABLE', 'Chat moderation is temporarily unavailable. Please try again.')
      }

      const decision = validateModerationDecision(rawDecision)
      if (!decision.allowed) {
        const message = decision.reason ?? (decision.category ? `Message blocked by moderation (${decision.category}).` : 'Message was rejected by moderation.')
        throw new AppError(422, 'CHAT_MESSAGE_REJECTED', message)
      }

      return repository.createApprovedMessage({
        matchId: input.matchId,
        userId: input.userId,
        text,
        moderatedAt: now(),
      })
    },
  }
}

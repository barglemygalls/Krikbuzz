import type { AskMatchResponse } from '../../../../shared/match-contract.js'
import { AppError } from '../../errors/app-error.js'
import { createSlidingWindowRateLimiter, type ChatRateLimiter } from '../chat/rate-limiter.js'
import { validateAnswerText, type AiProvider } from './ai-provider.js'
import { answerQuestionFromFacts, formatFactsSummary, type MatchFacts } from './match-facts.js'

export interface MatchFactsRepository {
  getMatchFacts(matchId: string): Promise<MatchFacts | null>
}

export interface AskService {
  ask(input: { matchId: string; question: string; rateLimitKey: string }): Promise<AskMatchResponse>
}

export function createAskService(
  repository: MatchFactsRepository,
  provider: AiProvider,
  rateLimiter: ChatRateLimiter = createSlidingWindowRateLimiter({ maxRequests: 10, windowMs: 10_000 }),
): AskService {
  return {
    async ask(input) {
      const question = input.question.trim()
      if (question.length < 2) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Question must be at least 2 characters.', [{ field: 'question', message: 'Question is too short.' }])
      }
      const limit = rateLimiter.consume(input.rateLimitKey)
      if (!limit.allowed) {
        throw new AppError(429, 'ASK_RATE_LIMITED', 'Too many questions. Please wait a few seconds and try again.')
      }

      const facts = await repository.getMatchFacts(input.matchId)
      if (!facts) throw new AppError(404, 'MATCH_NOT_FOUND', 'Match not found.')

      const computed = answerQuestionFromFacts(question, facts)
      if (!computed.dataAvailable) {
        return { answer: computed.answer, source: 'unavailable', dataAvailable: false }
      }

      if (!provider.configured) {
        return { answer: computed.answer, source: 'computed', dataAvailable: true }
      }

      const factsSummary = formatFactsSummary(facts)
      try {
        const raw = await provider.answerMatchQuestion({ question, factsSummary })
        const validated = validateAnswerText(raw, factsSummary)
        return { answer: validated, source: 'ai', dataAvailable: true }
      } catch {
        return { answer: computed.answer, source: 'computed', dataAvailable: true }
      }
    },
  }
}

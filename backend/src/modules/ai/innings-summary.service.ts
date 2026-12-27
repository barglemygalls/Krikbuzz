import type { InningsSummaryResponse } from '../../../../shared/match-contract.js'
import { AppError } from '../../errors/app-error.js'
import { createSlidingWindowRateLimiter, type ChatRateLimiter } from '../chat/rate-limiter.js'
import { validateAnswerText, type AiProvider } from './ai-provider.js'
import type { MatchFactsRepository } from './ask.service.js'
import { buildInningsSummary, formatFactsSummary } from './match-facts.js'

export interface InningsSummaryService {
  getSummary(input: { matchId: string; inningsNumber?: number; rateLimitKey: string }): Promise<InningsSummaryResponse>
}

export function createInningsSummaryService(
  repository: MatchFactsRepository,
  provider: AiProvider,
  rateLimiter: ChatRateLimiter = createSlidingWindowRateLimiter({ maxRequests: 12, windowMs: 10_000 }),
): InningsSummaryService {
  return {
    async getSummary(input) {
      const facts = await repository.getMatchFacts(input.matchId)
      if (!facts) throw new AppError(404, 'MATCH_NOT_FOUND', 'Match not found.')

      const computed = buildInningsSummary(facts, input.inningsNumber)
      if (!computed) throw new AppError(404, 'INNINGS_NOT_FOUND', 'Requested innings was not found for this match.')

      if (!provider.configured || !provider.summarizeInnings || facts.deliveryCount === 0) {
        return computed
      }

      const limit = rateLimiter.consume(input.rateLimitKey)
      if (!limit.allowed) {
        return computed
      }

      const factsSummary = formatFactsSummary(facts)
      try {
        const rawLines = await provider.summarizeInnings({ factsSummary, inningsNumber: computed.inningsNumber })
        if (!Array.isArray(rawLines) || rawLines.length !== 3) return computed
        const validated = rawLines.map((line) => validateAnswerText(line, factsSummary))
        return {
          ...computed,
          source: 'ai',
          highlights: computed.highlights.map((item, idx) => ({
            ...item,
            detail: validated[idx],
          })),
        }
      } catch {
        return computed
      }
    },
  }
}

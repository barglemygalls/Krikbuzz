import { z } from 'zod'
import type { AppConfig } from '../../config.js'
import { AppError } from '../../errors/app-error.js'

export type ModerationCategory = 'abuse' | 'harassment' | 'hate' | 'threat' | 'spam' | 'policy'

export interface ModerationDecision {
  allowed: boolean
  category?: ModerationCategory
  reason?: string
}

export interface ModerationContext {
  matchId: string
  userId: string
}

export interface ModerationProvider {
  readonly name: string
  moderate(text: string, context: ModerationContext): Promise<ModerationDecision>
}

const decisionSchema = z.object({
  allowed: z.boolean(),
  category: z.enum(['abuse', 'harassment', 'hate', 'threat', 'spam', 'policy']).optional(),
  reason: z.string().trim().max(240).optional(),
})

const openAiModerationResponseSchema = z.object({
  results: z.array(z.object({
    flagged: z.boolean(),
    categories: z.record(z.string(), z.boolean()).optional(),
  })).min(1),
})

export function validateModerationDecision(value: unknown): ModerationDecision {
  const parsed = decisionSchema.safeParse(value)
  if (!parsed.success) {
    throw new AppError(503, 'MODERATION_UNAVAILABLE', 'Chat moderation returned an invalid response. Please try again.')
  }
  return parsed.data
}

function mapOpenAiCategory(categories: Record<string, boolean> | undefined): ModerationCategory {
  if (!categories) return 'policy'
  const flaggedKeys = Object.entries(categories).filter(([, value]) => value).map(([key]) => key.toLowerCase())
  if (flaggedKeys.some((key) => key.includes('hate'))) return 'hate'
  if (flaggedKeys.some((key) => key.includes('harassment'))) return 'harassment'
  if (flaggedKeys.some((key) => key.includes('violence') || key.includes('threat') || key.includes('self-harm'))) return 'threat'
  if (flaggedKeys.some((key) => key.includes('sexual') || key.includes('illicit'))) return 'abuse'
  return 'policy'
}

export function createFailClosedModerationProvider(name: string, message = 'Chat moderation is unavailable. Messages cannot be posted right now.'): ModerationProvider {
  return {
    name,
    async moderate(): Promise<ModerationDecision> {
      throw new AppError(503, 'MODERATION_UNAVAILABLE', message)
    },
  }
}

export function createOpenAiModerationProvider(options: {
  apiKey: string
  baseUrl?: string
  model?: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}): ModerationProvider {
  const baseUrl = (options.baseUrl ?? 'https://api.openai.com/v1').replace(/\/$/, '')
  const model = options.model ?? 'omni-moderation-latest'
  const timeoutMs = options.timeoutMs ?? 4_000
  const fetchImpl = options.fetchImpl ?? fetch

  return {
    name: 'openai',
    async moderate(text: string): Promise<ModerationDecision> {
      let response: Response
      try {
        response = await fetchImpl(`${baseUrl}/moderations`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${options.apiKey}`,
          },
          body: JSON.stringify({ model, input: text }),
          signal: AbortSignal.timeout(timeoutMs),
        })
      } catch {
        throw new AppError(503, 'MODERATION_UNAVAILABLE', 'Chat moderation timed out or could not be reached. Please try again.')
      }

      if (!response.ok) {
        throw new AppError(503, 'MODERATION_UNAVAILABLE', 'Chat moderation failed. Please try again.')
      }

      let payload: unknown
      try {
        payload = await response.json()
      } catch {
        throw new AppError(503, 'MODERATION_UNAVAILABLE', 'Chat moderation returned an invalid response. Please try again.')
      }

      const parsed = openAiModerationResponseSchema.safeParse(payload)
      if (!parsed.success) {
        throw new AppError(503, 'MODERATION_UNAVAILABLE', 'Chat moderation returned an invalid response. Please try again.')
      }

      const result = parsed.data.results[0]
      if (!result.flagged) return { allowed: true }
      const category = mapOpenAiCategory(result.categories)
      return { allowed: false, category, reason: `Message blocked by moderation (${category}).` }
    },
  }
}

export function createHttpModerationProvider(options: {
  url: string
  apiKey?: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}): ModerationProvider {
  const timeoutMs = options.timeoutMs ?? 4_000
  const fetchImpl = options.fetchImpl ?? fetch

  return {
    name: 'http',
    async moderate(text: string, context: ModerationContext): Promise<ModerationDecision> {
      let response: Response
      try {
        response = await fetchImpl(options.url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(options.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {}),
          },
          body: JSON.stringify({ text, matchId: context.matchId, userId: context.userId }),
          signal: AbortSignal.timeout(timeoutMs),
        })
      } catch {
        throw new AppError(503, 'MODERATION_UNAVAILABLE', 'Chat moderation timed out or could not be reached. Please try again.')
      }

      if (!response.ok) {
        throw new AppError(503, 'MODERATION_UNAVAILABLE', 'Chat moderation failed. Please try again.')
      }

      let payload: unknown
      try {
        payload = await response.json()
      } catch {
        throw new AppError(503, 'MODERATION_UNAVAILABLE', 'Chat moderation returned an invalid response. Please try again.')
      }

      return validateModerationDecision(payload)
    },
  }
}

export function createModerationProvider(config: Pick<AppConfig, 'MODERATION_PROVIDER' | 'MODERATION_API_KEY' | 'MODERATION_API_URL' | 'MODERATION_BASE_URL' | 'MODERATION_MODEL' | 'MODERATION_TIMEOUT_MS'>): ModerationProvider {
  if (config.MODERATION_PROVIDER === 'openai') {
    if (!config.MODERATION_API_KEY) {
      return createFailClosedModerationProvider('openai-unconfigured', 'Chat moderation is not configured; messages cannot be posted right now.')
    }
    return createOpenAiModerationProvider({
      apiKey: config.MODERATION_API_KEY,
      baseUrl: config.MODERATION_BASE_URL,
      model: config.MODERATION_MODEL,
      timeoutMs: config.MODERATION_TIMEOUT_MS,
    })
  }
  if (config.MODERATION_PROVIDER === 'http') {
    if (!config.MODERATION_API_URL) {
      return createFailClosedModerationProvider('http-unconfigured', 'Chat moderation is not configured; messages cannot be posted right now.')
    }
    return createHttpModerationProvider({
      url: config.MODERATION_API_URL,
      apiKey: config.MODERATION_API_KEY,
      timeoutMs: config.MODERATION_TIMEOUT_MS,
    })
  }
  return createFailClosedModerationProvider('unconfigured', 'Chat moderation is not configured; messages cannot be posted right now.')
}

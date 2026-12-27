import { z } from 'zod'
import type { AppConfig } from '../../config.js'

export interface DeliveryCommentaryContext {
  matchId: string
  matchTitle: string
  seq: number
  inningsNumber: number
  over: number
  ball: number
  battingTeam: string
  bowlingTeam: string
  batterName: string
  bowlerName: string
  batterRuns: number
  extraRuns: number
  totalRuns: number
  deliveryType: 'legal' | 'wide' | 'noBall' | 'bye' | 'legBye'
  legal: boolean
  wicketKind?: string
  inningsRuns: number
  inningsWickets: number
  oversText: string
  target?: number
}

export interface AiProvider {
  readonly name: string
  readonly configured: boolean
  generateCommentary(context: DeliveryCommentaryContext): Promise<string>
  answerMatchQuestion(input: { question: string; factsSummary: string }): Promise<string>
  summarizeInnings?(input: { factsSummary: string; inningsNumber: number }): Promise<string[]>
}

const openAiCompletionSchema = z.object({
  choices: z.array(z.object({
    message: z.object({
      content: z.string(),
    }),
  })).min(1),
})

const httpResponseSchema = z.object({
  text: z.string().optional(),
  answer: z.string().optional(),
}).refine((data) => typeof data.text === 'string' || typeof data.answer === 'string', 'Response must include text or answer.')

export function buildFallbackCommentary(context: DeliveryCommentaryContext): string {
  const prefix = `${context.inningsNumber}.${context.over}.${context.ball}`
  const matchup = `${context.bowlerName} to ${context.batterName}`
  const score = `${context.battingTeam} ${context.inningsRuns}/${context.inningsWickets}`
  if (context.wicketKind) {
    return `${prefix} · WICKET (${context.wicketKind})! ${context.bowlerName} dismisses ${context.batterName}. ${score}.`
  }
  if (context.deliveryType === 'wide') {
    return `${prefix} · ${matchup}, wide (+${context.extraRuns}). ${score}.`
  }
  if (context.deliveryType === 'noBall') {
    return `${prefix} · ${matchup}, no-ball (+${context.totalRuns} total). ${score}.`
  }
  if (context.deliveryType === 'bye') {
    return `${prefix} · ${matchup}, ${context.extraRuns} bye${context.extraRuns === 1 ? '' : 's'}. ${score}.`
  }
  if (context.deliveryType === 'legBye') {
    return `${prefix} · ${matchup}, ${context.extraRuns} leg-bye${context.extraRuns === 1 ? '' : 's'}. ${score}.`
  }
  if (context.batterRuns === 0) return `${prefix} · ${matchup}, dot ball. ${score}.`
  if (context.batterRuns === 4) return `${prefix} · ${matchup}, FOUR! ${score}.`
  if (context.batterRuns === 6) return `${prefix} · ${matchup}, SIX! ${score}.`
  return `${prefix} · ${matchup}, ${context.batterRuns} run${context.batterRuns === 1 ? '' : 's'}. ${score}.`
}

export function isScoreGrounded(text: string, allowedText: string): boolean {
  const allowedScores = new Set(allowedText.match(/\b\d+\/\d+\b/g) ?? [])
  const mentionedScores = text.match(/\b\d+\/\d+\b/g) ?? []
  return mentionedScores.every((score) => allowedScores.has(score))
}

export function validateCommentaryText(raw: unknown, context: DeliveryCommentaryContext): string {
  if (typeof raw !== 'string') throw new Error('Commentary response must be a string.')
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (cleaned.length < 4 || cleaned.length > 240) throw new Error('Commentary response length is outside allowed bounds.')
  if (cleaned.includes('```') || cleaned.startsWith('{') || cleaned.startsWith('[')) {
    throw new Error('Commentary response must be plain prose.')
  }
  const actualScore = `${context.inningsRuns}/${context.inningsWickets}`
  if (!isScoreGrounded(cleaned, actualScore)) {
    throw new Error('Commentary response referenced an ungrounded scoreline.')
  }
  return cleaned
}

export function validateAnswerText(raw: unknown, factsSummary: string): string {
  if (typeof raw !== 'string') throw new Error('Answer response must be a string.')
  const cleaned = raw.replace(/\u0000/g, '').trim()
  if (cleaned.length < 2 || cleaned.length > 1000) throw new Error('Answer response length is outside allowed bounds.')
  if (cleaned.includes('```')) throw new Error('Answer response must be plain prose.')
  if (!isScoreGrounded(cleaned, factsSummary)) {
    throw new Error('Answer response referenced an ungrounded scoreline.')
  }
  const allowedNumbers = new Set(factsSummary.match(/\b\d+(?:\.\d+)?\b/g) ?? [])
  const mentionedNumbers = cleaned.match(/\b\d+(?:\.\d+)?\b/g) ?? []
  for (const token of mentionedNumbers) {
    if (Number(token) >= 10 && !allowedNumbers.has(token)) {
      throw new Error('Answer response referenced an unsupported number.')
    }
  }
  return cleaned
}

function commentaryPrompt(context: DeliveryCommentaryContext): string {
  return [
    `Match: ${context.matchTitle}`,
    `Delivery: Innings ${context.inningsNumber}, ${context.over}.${context.ball} (${context.deliveryType}, legal=${context.legal})`,
    `Bowler: ${context.bowlerName}`,
    `Batter: ${context.batterName}`,
    `Runs: batterRuns=${context.batterRuns}, extraRuns=${context.extraRuns}, totalRuns=${context.totalRuns}`,
    context.wicketKind ? `Wicket: ${context.wicketKind}` : 'Wicket: none',
    `Current score: ${context.battingTeam} ${context.inningsRuns}/${context.inningsWickets} (${context.oversText} overs)`,
    context.target !== undefined ? `Target: ${context.target}` : undefined,
    'Write ONE short, natural cricket commentary sentence (max 180 chars). Never invent facts, players, or numbers.',
  ].filter(Boolean).join('\n')
}

export function createUnconfiguredAiProvider(): AiProvider {
  return {
    name: 'unconfigured',
    configured: false,
    async generateCommentary() {
      throw new Error('AI provider is not configured.')
    },
    async answerMatchQuestion() {
      throw new Error('AI provider is not configured.')
    },
  }
}

export function createOpenAiProvider(options: {
  apiKey: string
  baseUrl?: string
  model?: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}): AiProvider {
  const baseUrl = (options.baseUrl ?? 'https://api.openai.com/v1').replace(/\/$/, '')
  const model = options.model ?? 'gpt-4o-mini'
  const timeoutMs = options.timeoutMs ?? 4_000
  const fetchImpl = options.fetchImpl ?? fetch

  async function complete(system: string, user: string, maxTokens: number): Promise<string> {
    const response = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${options.apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: maxTokens,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) throw new Error(`AI provider returned HTTP ${response.status}.`)
    const payload = await response.json()
    const parsed = openAiCompletionSchema.safeParse(payload)
    if (!parsed.success) throw new Error('AI provider returned an invalid payload.')
    return parsed.data.choices[0].message.content
  }

  return {
    name: 'openai',
    configured: true,
    generateCommentary: (context) => complete(
      'You are a concise cricket commentator. Use only the supplied ball facts. Output one plain sentence with no markdown.',
      commentaryPrompt(context),
      80,
    ),
    answerMatchQuestion: (input) => complete(
      'You answer cricket match questions strictly using the supplied verified facts. Never invent numbers, players, events, or outcomes. If facts do not answer the question, state that clearly. Output plain prose.',
      `Verified match facts:\n${input.factsSummary}\n\nQuestion: ${input.question}`,
      220,
    ),
    summarizeInnings: async (input) => {
      const raw = await complete(
        'You write 3 concise factual cricket innings highlights grounded strictly in the provided facts. Output exactly 3 plain sentences separated by newlines with no bullets, numbering, or markdown. Never invent numbers or events.',
        `Verified match facts:\n${input.factsSummary}\n\nWrite 3 crisp highlights for Innings ${input.inningsNumber}.`,
        220,
      )
      return raw.split(/\r?\n/).map((line) => line.replace(/^[-*\d.)\s]+/, '').trim()).filter(Boolean).slice(0, 3)
    },
  }
}

export function createHttpAiProvider(options: {
  url: string
  apiKey?: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}): AiProvider {
  const timeoutMs = options.timeoutMs ?? 4_000
  const fetchImpl = options.fetchImpl ?? fetch

  async function call(body: Record<string, unknown>): Promise<string> {
    const response = await fetchImpl(options.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(options.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) throw new Error(`AI endpoint returned HTTP ${response.status}.`)
    const payload = await response.json()
    const parsed = httpResponseSchema.safeParse(payload)
    if (!parsed.success) throw new Error('AI endpoint returned an invalid payload.')
    return parsed.data.text ?? parsed.data.answer ?? ''
  }

  return {
    name: 'http',
    configured: true,
    generateCommentary: (context) => call({ task: 'commentary', context }),
    answerMatchQuestion: (input) => call({ task: 'ask', question: input.question, factsSummary: input.factsSummary }),
    summarizeInnings: async (input) => {
      const raw = await call({ task: 'summary', inningsNumber: input.inningsNumber, factsSummary: input.factsSummary })
      return raw.split(/\r?\n/).map((line) => line.replace(/^[-*\d.)\s]+/, '').trim()).filter(Boolean).slice(0, 3)
    },
  }
}

export function createAiProvider(
  config: Pick<AppConfig, 'AI_PROVIDER' | 'AI_API_KEY' | 'AI_API_URL' | 'AI_BASE_URL' | 'AI_MODEL' | 'AI_TIMEOUT_MS'>,
): AiProvider {
  if (config.AI_PROVIDER === 'openai' && config.AI_API_KEY) {
    return createOpenAiProvider({
      apiKey: config.AI_API_KEY,
      baseUrl: config.AI_BASE_URL,
      model: config.AI_MODEL,
      timeoutMs: config.AI_TIMEOUT_MS,
    })
  }
  if (config.AI_PROVIDER === 'http' && config.AI_API_URL) {
    return createHttpAiProvider({
      url: config.AI_API_URL,
      apiKey: config.AI_API_KEY,
      timeoutMs: config.AI_TIMEOUT_MS,
    })
  }
  return createUnconfiguredAiProvider()
}

import type { AskMatchResponse, BallDelivery, ChatHistoryResponse, ChatMessageRecord, InningsSummaryResponse, LeaderboardEntry, MatchScore, PredictionBucket, PredictionWindowResponse, ScorecardResponse } from '../../../shared/match-contract'
import type { MatchSummary } from './model'

export interface MatchDetailResponse extends MatchSummary {
  title: string
  venue?: string
  currentInnings: number
  createdAt: string
  updatedAt: string
  deliveryCount: number
  lastSequence?: number
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string | undefined,
    message: string,
    public readonly retryAfterMs?: number,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

async function readApiError(response: Response): Promise<ApiError> {
  const body = await response.json().catch(() => ({})) as { error?: { code?: string; message?: string; retryAfterMs?: number } }
  const retryHeader = response.headers.get('retry-after')
  const headerMs = retryHeader && /^\d+$/.test(retryHeader) ? Number(retryHeader) * 1000 : undefined
  const retryAfterMs = typeof body.error?.retryAfterMs === 'number' ? body.error.retryAfterMs : headerMs
  return new ApiError(response.status, body.error?.code, body.error?.message ?? `Request failed (${response.status}).`, retryAfterMs)
}

async function getJson<T>(url: string, options: { signal?: AbortSignal; auth?: boolean } = {}): Promise<T> {
  const token = options.auth && typeof localStorage !== 'undefined' ? localStorage.getItem('krikbuzz-token') : null
  const response = await fetch(url, { signal: options.signal, headers: { accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) } })
  if (!response.ok) throw await readApiError(response)
  return response.json() as Promise<T>
}

async function postJson<T>(url: string, payload: unknown, token: string): Promise<T> {
  const response = await fetch(url, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(payload) })
  if (!response.ok) throw await readApiError(response)
  return response.json() as Promise<T>
}

export interface AuthResponse { token: string; user: { id: string; name: string; email: string; role: 'fan' | 'admin' } }
export function authenticate(input: { email: string; password: string; name?: string; signup: boolean }): Promise<AuthResponse> {
  return postJson(input.signup ? '/api/auth/signup' : '/api/auth/login', input.signup ? { name: input.name, email: input.email, password: input.password } : { email: input.email, password: input.password }, '')
}

export function getPredictionWindow(innings?: number, over?: number, signal?: AbortSignal, options: { auth?: boolean } = {}): Promise<PredictionWindowResponse> {
  const query = innings === undefined || over === undefined ? '' : `?innings=${innings}&over=${over}`
  return getJson(`/api/matches/demo/predictions${query}`, { signal, auth: options.auth ?? true })
}
export function submitPrediction(innings: number, over: number, bucket: PredictionBucket, token: string): Promise<PredictionWindowResponse> {
  return postJson('/api/matches/demo/predictions', { innings, over, bucket }, token)
}
export function getLeaderboard(signal?: AbortSignal): Promise<{ matchId: string; entries: LeaderboardEntry[] }> {
  return getJson('/api/matches/demo/leaderboard', { signal })
}

export function getChatHistory(options: { limit?: number; before?: string; after?: string; signal?: AbortSignal } = {}): Promise<ChatHistoryResponse> {
  const params = new URLSearchParams()
  if (options.limit !== undefined) params.set('limit', String(options.limit))
  if (options.before) params.set('before', options.before)
  if (options.after) params.set('after', options.after)
  const query = params.toString()
  return getJson(`/api/matches/demo/chat${query ? `?${query}` : ''}`, { signal: options.signal })
}

export async function postChatMessage(text: string, token: string): Promise<ChatMessageRecord> {
  const response = await postJson<{ message: ChatMessageRecord }>('/api/matches/demo/chat', { text }, token)
  return response.message
}

export function askMatch(question: string, signal?: AbortSignal): Promise<AskMatchResponse> {
  return fetch('/api/matches/demo/ask', {
    method: 'POST',
    signal,
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ question }),
  }).then(async (response) => {
    if (!response.ok) throw await readApiError(response)
    return response.json() as Promise<AskMatchResponse>
  })
}

export async function getCurrentUser(token: string, signal?: AbortSignal): Promise<AuthResponse['user']> {
  const response = await fetch('/api/auth/me', { signal, headers: { accept: 'application/json', authorization: `Bearer ${token}` } })
  if (!response.ok) throw await readApiError(response)
  const body = await response.json() as { user: AuthResponse['user'] }
  return body.user
}

export function getInningsSummary(innings?: number, signal?: AbortSignal): Promise<InningsSummaryResponse> {
  const query = innings === undefined ? '' : `?innings=${innings}`
  return getJson(`/api/matches/demo/summary${query}`, { signal })
}

export function getDemoMatch(signal?: AbortSignal): Promise<MatchDetailResponse> {
  return getJson('/api/matches/demo', { signal })
}

export function getScorecard(signal?: AbortSignal): Promise<ScorecardResponse> {
  return getJson('/api/matches/demo/scorecard', { signal })
}

export async function getBallsSince(since: number, signal?: AbortSignal): Promise<BallDelivery[]> {
  const response = await getJson<{ balls: BallDelivery[] }>(`/api/matches/demo/balls?since=${since}`, { signal })
  return response.balls
}

export async function getBallPage(since: number, limit = 200, signal?: AbortSignal): Promise<{ balls: BallDelivery[]; hasMore: boolean }> {
  return getJson<{ balls: BallDelivery[]; hasMore: boolean }>(`/api/matches/demo/balls?since=${since}&limit=${limit}`, { signal })
}

export function activeScore(score?: MatchScore): string {
  return score ? `${score.runs}/${score.wickets ?? 0}` : '—'
}

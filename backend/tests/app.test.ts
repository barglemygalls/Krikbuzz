import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { loadConfig, type AppConfig } from '../src/config.js'
import { buildApp } from '../src/app.js'
import { AppError } from '../src/errors/app-error.js'
import { createMatchService } from '../src/modules/matches/match.service.js'
import { assertRole } from '../src/modules/auth/auth.guard.js'
import { hashPassword, verifyPassword } from '../src/modules/auth/password.js'
import type { AuthService, PublicUser } from '../src/modules/auth/auth.types.js'
import type { BallDelivery, MatchSummary } from '../../shared/match-contract.js'
import type { ScorecardResponse } from '../../shared/match-contract.js'
import { createPredictionService, type SubmitPredictionInput } from '../src/modules/predictions/prediction.service.js'
import { createChatService } from '../src/modules/chat/chat.service.js'
import { createSlidingWindowRateLimiter } from '../src/modules/chat/rate-limiter.js'
import { createAskService } from '../src/modules/ai/ask.service.js'
import { createInningsSummaryService } from '../src/modules/ai/innings-summary.service.js'
import { createUnconfiguredAiProvider } from '../src/modules/ai/ai-provider.js'
import type { ChatMessageRecord } from '../../shared/match-contract.js'

const config: AppConfig = {
  NODE_ENV: 'test', DATABASE_URL: 'postgresql://test:test@127.0.0.1:5432/test',
  JWT_SECRET: 'test-secret-that-is-at-least-thirty-two-characters', HOST: '127.0.0.1', PORT: 3001,
  CORS_ORIGIN: 'http://127.0.0.1:5173', TRUST_PROXY: false, SIMULATOR_INTERVAL_MS: 3_000, SIMULATOR_LEASE_MS: 10_000, DEMO_RESET_PAUSE_MS: 15_000,
  MODERATION_PROVIDER: 'unconfigured', MODERATION_BASE_URL: 'https://api.openai.com/v1', MODERATION_MODEL: 'omni-moderation-latest', MODERATION_TIMEOUT_MS: 4_000,
  AI_PROVIDER: 'unconfigured', AI_BASE_URL: 'https://api.openai.com/v1', AI_MODEL: 'gpt-4o-mini', AI_TIMEOUT_MS: 4_000,
}
const user: PublicUser = { id: 'user-1', name: 'Rae', email: 'rae@example.test', role: 'fan' }
const demo: MatchSummary = {
  id: 'demo', status: 'live', isDemo: true, statusText: 'LIVE',
  teams: [{ id: 'a', name: 'Demo Side A' }, { id: 'b', name: 'Demo Side B' }],
}
const scorecard: ScorecardResponse = { matchId: 'demo', maxOvers: 5, currentInnings: 1, lastSequence: 3, innings: [] }
const ball = (seq: number): BallDelivery => ({
  seq, innings: 1, over: 1, ball: seq, batterId: null, bowlerId: null,
  batterRuns: 0, extraRuns: 0, totalRuns: 0, extras: null, wickets: null,
  deliveryType: 'legal', legal: true, timestamp: '2026-12-26T00:00:00.000Z', metadata: null,
})

let ready = true
let balls = [ball(3), ball(1), ball(2)]
const matches = createMatchService({
  async listMatches() { return [demo] },
  async getMatch(id) { return id === 'demo' ? { ...demo, title: 'Demo match', currentInnings: 1, createdAt: '2026-12-26T00:00:00.000Z', updatedAt: '2026-12-26T00:00:00.000Z', deliveryCount: balls.length, lastSequence: 3 } : null },
  async matchExists(id) { return id === 'demo' },
  async listBallsAfter(_id, since) { return balls.filter((item) => item.seq > since).sort((a, b) => a.seq - b.seq) },
  async listBallPage(_id, since, through, limit) { return balls.filter((item) => item.seq > since && item.seq <= through).sort((a, b) => a.seq - b.seq).slice(0, limit) },
  async getScorecard(id) { return id === 'demo' ? scorecard : null },
})
const auth: AuthService = {
  async signup(input) { return { ...user, name: input.name, email: input.email } },
  async login() { return user },
  async findById(id) { return id === user.id ? user : null },
}
let submitted: SubmitPredictionInput | null = null
let predictionLocked = false
const chatStore: ChatMessageRecord[] = []
let chatModerationMode: 'allow' | 'reject' | 'fail' = 'allow'
const chat = createChatService(
  {
    async matchExists(id) { return id === 'demo' },
    async listMessages(input) {
      if (input.matchId !== 'demo') return null
      return { matchId: input.matchId, messages: chatStore.slice(-input.limit), hasMore: chatStore.length > input.limit, nextCursor: chatStore[0]?.id ?? null }
    },
    async createApprovedMessage(input) {
      const message: ChatMessageRecord = { id: `chat-${chatStore.length + 1}`, matchId: input.matchId, author: { id: input.userId, name: user.name }, text: input.text, createdAt: input.moderatedAt.toISOString() }
      chatStore.push(message)
      return message
    },
  },
  {
    name: 'mock',
    async moderate() {
      if (chatModerationMode === 'fail') throw new Error('down')
      if (chatModerationMode === 'reject') return { allowed: false, category: 'abuse', reason: 'Message blocked for abuse.' }
      return { allowed: true }
    },
  },
  createSlidingWindowRateLimiter({ maxRequests: 5, windowMs: 10_000, now: () => 1_000 }),
)
const predictions = createPredictionService({
  async getWindow(matchId, innings, over, userId) { return matchId !== 'demo' ? null : { matchId, innings: innings ?? 1, over: over ?? 1, status: predictionLocked ? 'LOCKED' : 'OPEN', participationCount: submitted ? 1 : 0, ownPrediction: submitted?.userId === userId ? { id: 'prediction-1', innings: submitted.innings, over: submitted.over, bucket: submitted.bucket, status: predictionLocked ? 'LOCKED' : 'OPEN', submittedAt: '2026-12-29T00:00:00.000Z' } : null } },
  async submit(input) { if (input.matchId !== 'demo') throw new AppError(404, 'MATCH_NOT_FOUND', 'Match not found.'); if (predictionLocked) throw new AppError(409, 'PREDICTION_WINDOW_CLOSED', 'This prediction window is locked.'); if (submitted) throw new AppError(409, 'PREDICTION_EXISTS', 'You already submitted a prediction for this over.'); submitted = input; return { matchId: input.matchId, innings: input.innings, over: input.over, status: 'OPEN', participationCount: 1, ownPrediction: { id: 'prediction-1', innings: input.innings, over: input.over, bucket: input.bucket, status: 'OPEN', submittedAt: '2026-12-29T00:00:00.000Z' } } },
  async leaderboard(matchId) { return matchId === 'demo' ? [{ rank: 1, userId: user.id, displayName: user.name, points: 10, correctPredictions: 1, completedPredictions: 1 }] : null },
})
const matchFactsRepo = {
  async getMatchFacts(id: string) {
    if (id !== 'demo') return null
    return {
      matchId: 'demo',
      title: 'Demo match',
      status: 'live' as const,
      isDemo: true,
      maxOvers: 5,
      currentInnings: 1,
      teams: [{ id: 'a', name: 'Demo Side A' }, { id: 'b', name: 'Demo Side B' }],
      innings: [{
        inningsNumber: 1, battingTeamId: 'a', bowlingTeamId: 'b', runs: 14, wickets: 1, legalBalls: 6, overs: '1.0', runRate: 14, status: 'inProgress' as const, strikerId: null, nonStrikerId: null, batters: [], bowlers: [],
      }],
      deliveryCount: 6,
      extrasByInnings: { 1: { wides: 1, noBalls: 0, byes: 0, legByes: 0, total: 1 } },
      recentBalls: [],
      playerNames: new Map<string, string>(),
    }
  },
}
const ask = createAskService(matchFactsRepo, createUnconfiguredAiProvider())
const inningsSummary = createInningsSummaryService(matchFactsRepo, createUnconfiguredAiProvider())
const app = buildApp(config, { matches, auth, predictions, chat, ask, inningsSummary, checkDatabase: async () => { if (!ready) throw new Error('offline') } })

before(async () => app.ready())
after(async () => app.close())

test('health returns the exact public contract', async () => {
  const response = await app.inject('/api/health')
  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.json(), { status: 'ok' })
})

test('readiness reports database availability separately', async () => {
  ready = false
  const down = await app.inject('/api/health/ready')
  assert.equal(down.statusCode, 503)
  assert.deepEqual(down.json(), { status: 'not_ready' })
  ready = true
  const up = await app.inject('/api/health/ready')
  assert.equal(up.statusCode, 200)
  assert.deepEqual(up.json(), { status: 'ready' })
})

test('match list uses the frontend collection contract and labels demo data', async () => {
  const response = await app.inject('/api/matches')
  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.json(), { matches: [demo] })
  assert.equal(response.json().matches[0].isDemo, true)
})

test('match detail returns a match and unknown IDs return a stable 404', async () => {
  const found = await app.inject('/api/matches/demo')
  assert.equal(found.statusCode, 200)
  assert.equal(found.json().id, 'demo')
  const missing = await app.inject('/api/matches/missing')
  assert.equal(missing.statusCode, 404)
  assert.equal(missing.json().error.code, 'MATCH_NOT_FOUND')
})

test('ball history is ascending and applies the exclusive since cursor', async () => {
  const response = await app.inject('/api/matches/demo/balls?since=1')
  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.json().balls.map((item: BallDelivery) => item.seq), [2, 3])
  const invalid = await app.inject('/api/matches/demo/balls?since=-1')
  assert.equal(invalid.statusCode, 400)
  const missing = await app.inject('/api/matches/nope/balls')
  assert.equal(missing.statusCode, 404)
})

test('scorecard endpoint returns persisted projection or a match 404', async () => {
  const found = await app.inject('/api/matches/demo/scorecard')
  assert.deepEqual(found.json(), scorecard)
  const missing = await app.inject('/api/matches/unknown/scorecard')
  assert.equal(missing.statusCode, 404)
})

test('prediction API requires identity, validates inputs, prevents duplicates and keeps results private', async () => {
  const anonymous = await app.inject({ method: 'POST', url: '/api/matches/demo/predictions', payload: { innings: 1, over: 1, bucket: '0-5' } })
  assert.equal(anonymous.statusCode, 401)
  const token = app.jwt.sign({ sub: user.id, role: user.role })
  const headers = { authorization: `Bearer ${token}` }
  const badBucket = await app.inject({ method: 'POST', url: '/api/matches/demo/predictions', headers, payload: { innings: 1, over: 1, bucket: 'runs' } })
  assert.equal(badBucket.statusCode, 400)
  const forged = await app.inject({ method: 'POST', url: '/api/matches/demo/predictions', headers, payload: { innings: 1, over: 1, bucket: '6-10', points: 100, actualRuns: 99 } })
  assert.equal(forged.statusCode, 400)
  assert.equal((await app.inject({ method: 'POST', url: '/api/matches/demo/predictions', headers, payload: { innings: 0, over: 0, bucket: '0-5' } })).statusCode, 400)
  const created = await app.inject({ method: 'POST', url: '/api/matches/demo/predictions', headers, payload: { innings: 1, over: 1, bucket: '6-10' } })
  assert.equal(created.statusCode, 201)
  assert.equal(created.json().ownPrediction.bucket, '6-10')
  assert.equal(created.json().ownPrediction.points, undefined)
  const duplicate = await app.inject({ method: 'POST', url: '/api/matches/demo/predictions', headers, payload: { innings: 1, over: 1, bucket: '0-5' } })
  assert.equal(duplicate.statusCode, 409)
  predictionLocked = true
  assert.equal((await app.inject({ method: 'POST', url: '/api/matches/demo/predictions', headers, payload: { innings: 1, over: 1, bucket: '0-5' } })).statusCode, 409)
  const publicState = await app.inject('/api/matches/demo/predictions?innings=1&over=1')
  assert.equal(publicState.statusCode, 200)
  assert.equal(publicState.json().ownPrediction, null)
  const privateState = await app.inject({ url: '/api/matches/demo/predictions?innings=1&over=1', headers })
  assert.equal(privateState.json().ownPrediction.bucket, '6-10')
  const invalidTokenState = await app.inject({ url: '/api/matches/demo/predictions?innings=1&over=1', headers: { authorization: 'Bearer invalid-token' } })
  assert.equal(invalidTokenState.statusCode, 401)
  const partialQuery = await app.inject('/api/matches/demo/predictions?innings=1')
  assert.equal(partialQuery.statusCode, 400)
  for (const method of ['PUT', 'PATCH', 'DELETE'] as const) {
    assert.equal((await app.inject({ method, url: '/api/matches/demo/predictions', headers, payload: { innings: 1, over: 1, bucket: '11+' } })).statusCode, 404)
  }
  assert.equal((await app.inject('/api/matches/unknown/leaderboard')).statusCode, 404)
  assert.equal((await app.inject('/api/matches/demo/leaderboard')).json().entries[0].points, 10)
})

test('auth signup, login and bearer identity use a public user projection', async () => {
  const signup = await app.inject({ method: 'POST', url: '/api/auth/signup', payload: { name: ' Rae ', email: 'RAE@example.test', password: 'password' } })
  assert.equal(signup.statusCode, 201)
  assert.equal(signup.json().user.email, 'rae@example.test')
  assert.equal('passwordHash' in signup.json().user, false)
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'rae@example.test', password: 'password' } })
  assert.equal(login.statusCode, 200)
  const me = await app.inject({ url: '/api/auth/me', headers: { authorization: `Bearer ${login.json().token}` } })
  assert.deepEqual(me.json(), { user })
  const rejected = await app.inject('/api/auth/me')
  assert.equal(rejected.statusCode, 401)
  const simulate = await app.inject({ method: 'POST', url: '/api/matches/demo/simulate', headers: { authorization: `Bearer ${login.json().token}` }, payload: { action: 'start' } })
  assert.equal(simulate.statusCode, 403)
})

test('password hashes verify without exposing the original password', async () => {
  const encoded = await hashPassword('cricket-password')
  assert.notEqual(encoded, 'cricket-password')
  assert.equal(await verifyPassword('cricket-password', encoded), true)
  assert.equal(await verifyPassword('wrong-password', encoded), false)
})

test('role guard rejects insufficient role with a stable forbidden error', () => {
  assert.throws(() => assertRole('fan', 'admin'), (error: unknown) => error instanceof AppError && error.statusCode === 403)
})

test('chat API enforces auth, strict validation, moderation, fail-closed errors and rate limit', async () => {
  const token = app.jwt.sign({ sub: user.id, role: user.role })
  const headers = { authorization: `Bearer ${token}` }

  assert.equal((await app.inject({ method: 'POST', url: '/api/matches/demo/chat', payload: { text: 'hello' } })).statusCode, 401)
  assert.equal((await app.inject({ method: 'POST', url: '/api/matches/demo/chat', headers, payload: { text: '   ' } })).statusCode, 400)
  assert.equal((await app.inject({ method: 'POST', url: '/api/matches/demo/chat', headers, payload: { text: 'a'.repeat(501) } })).statusCode, 400)
  assert.equal((await app.inject({ method: 'POST', url: '/api/matches/demo/chat', headers, payload: { text: 'hi\u0000there' } })).statusCode, 400)
  assert.equal((await app.inject({ method: 'POST', url: '/api/matches/demo/chat', headers, payload: { text: 'hi', author: 'spoofed', moderation: 'APPROVED' } })).statusCode, 400)
  assert.equal((await app.inject('/api/matches/unknown/chat')).statusCode, 404)
  assert.equal((await app.inject('/api/matches/demo/chat?before=a&after=b')).statusCode, 400)

  chatModerationMode = 'allow'
  const first = await app.inject({ method: 'POST', url: '/api/matches/demo/chat', headers, payload: { text: '  Lovely cover drive!  ' } })
  assert.equal(first.statusCode, 201)
  assert.equal(first.json().message.text, 'Lovely cover drive!')
  assert.equal(first.json().message.author.id, user.id)

  const second = await app.inject({ method: 'POST', url: '/api/matches/demo/chat', headers, payload: { text: 'Second message' } })
  assert.equal(second.statusCode, 201)

  chatModerationMode = 'reject'
  const rejected = await app.inject({ method: 'POST', url: '/api/matches/demo/chat', headers, payload: { text: 'abusive text' } })
  assert.equal(rejected.statusCode, 422)
  assert.equal(rejected.json().error.code, 'CHAT_MESSAGE_REJECTED')

  chatModerationMode = 'fail'
  const failed = await app.inject({ method: 'POST', url: '/api/matches/demo/chat', headers, payload: { text: 'checked while down' } })
  assert.equal(failed.statusCode, 503)
  assert.equal(failed.json().error.code, 'MODERATION_UNAVAILABLE')

  chatModerationMode = 'allow'
  const fifth = await app.inject({ method: 'POST', url: '/api/matches/demo/chat', headers, payload: { text: 'Fifth attempt' } })
  assert.equal(fifth.statusCode, 201)

  const rateLimited = await app.inject({ method: 'POST', url: '/api/matches/demo/chat', headers, payload: { text: 'Sixth attempt' } })
  assert.equal(rateLimited.statusCode, 429)
  assert.equal(rateLimited.json().error.code, 'CHAT_RATE_LIMITED')
  assert.ok(Number(rateLimited.headers['retry-after']) >= 1)

  const history = await app.inject('/api/matches/demo/chat?limit=10')
  assert.equal(history.statusCode, 200)
  assert.deepEqual(history.json().messages.map((m: ChatMessageRecord) => m.text), ['Lovely cover drive!', 'Second message', 'Fifth attempt'])
})

test('ask API validates input, refuses unavailable topics and answers from recorded facts', async () => {
  assert.equal((await app.inject({ method: 'POST', url: '/api/matches/demo/ask', payload: { question: 'a' } })).statusCode, 400)
  assert.equal((await app.inject({ method: 'POST', url: '/api/matches/demo/ask', payload: { question: 'x'.repeat(301) } })).statusCode, 400)
  assert.equal((await app.inject({ method: 'POST', url: '/api/matches/demo/ask', payload: { question: 'score?', extra: true } })).statusCode, 400)
  assert.equal((await app.inject({ method: 'POST', url: '/api/matches/unknown/ask', payload: { question: 'score?' } })).statusCode, 404)

  const scoreRes = await app.inject({ method: 'POST', url: '/api/matches/demo/ask', payload: { question: 'What is the current score?' } })
  assert.equal(scoreRes.statusCode, 200)
  assert.equal(scoreRes.json().source, 'computed')
  assert.equal(scoreRes.json().dataAvailable, true)
  assert.match(scoreRes.json().answer, /14\/1/)

  const refused = await app.inject({ method: 'POST', url: '/api/matches/demo/ask', payload: { question: 'What is the weather forecast?' } })
  assert.equal(refused.statusCode, 200)
  assert.equal(refused.json().dataAvailable, false)
  assert.equal(refused.json().source, 'unavailable')
})

test('production config fails safely on placeholder JWT secret or incomplete provider keys', () => {
  const baseEnv: NodeJS.ProcessEnv = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://user:pass@db.example.test:5432/krikbuzz',
    JWT_SECRET: 'unique-production-secret-that-is-well-over-32-chars',
    CORS_ORIGIN: 'https://krikbuzz.example.test',
  }
  assert.equal(loadConfig(baseEnv).NODE_ENV, 'production')
  assert.throws(() => loadConfig({ ...baseEnv, JWT_SECRET: 'dev-only-change-this-to-a-random-secret-of-at-least-32-characters' }))
  assert.throws(() => loadConfig({ ...baseEnv, CORS_ORIGIN: undefined }))
  assert.throws(() => loadConfig({ ...baseEnv, CORS_ORIGIN: 'http://127.0.0.1:5173' }))
  assert.throws(() => loadConfig({ ...baseEnv, CORS_ORIGIN: 'http://localhost:5173' }))
  assert.throws(() => loadConfig({ ...baseEnv, MODERATION_PROVIDER: 'openai' }))
  assert.throws(() => loadConfig({ ...baseEnv, MODERATION_PROVIDER: 'http' }))
  assert.throws(() => loadConfig({ ...baseEnv, AI_PROVIDER: 'openai' }))
  assert.throws(() => loadConfig({ ...baseEnv, AI_PROVIDER: 'http' }))
})

test('responses include baseline security headers', async () => {
  const response = await app.inject('/api/health')
  assert.equal(response.headers['x-content-type-options'], 'nosniff')
  assert.equal(response.headers['x-frame-options'], 'DENY')
  assert.equal(response.headers['referrer-policy'], 'strict-origin-when-cross-origin')
})

test('service refuses ball history for unknown matches', async () => {
  assert.equal(await matches.getBallsAfter('missing', 0), null)
  balls = [ball(1), ball(2), ball(3)]
})

test('summary API returns 3 computed highlights and validates innings query', async () => {
  const ok = await app.inject('/api/matches/demo/summary?innings=1')
  assert.equal(ok.statusCode, 200)
  assert.equal(ok.json().highlights.length, 3)
  assert.equal(ok.json().source, 'computed')
  assert.equal((await app.inject('/api/matches/demo/summary?innings=0')).statusCode, 400)
  assert.equal((await app.inject('/api/matches/demo/summary?innings=9')).statusCode, 404)
  assert.equal((await app.inject('/api/matches/unknown/summary')).statusCode, 404)
})

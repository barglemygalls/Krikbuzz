import cors from '@fastify/cors'
import jwt from '@fastify/jwt'
import websocket from '@fastify/websocket'
import Fastify, { type FastifyInstance, type FastifyRequest, type FastifyServerOptions } from 'fastify'
import { z } from 'zod'
import type { AppConfig } from './config.js'
import { AppError, validationError } from './errors/app-error.js'
import type { AuthService, PublicUser } from './modules/auth/auth.types.js'
import type { MatchService } from './modules/matches/match.types.js'
import type { SimulatorService } from './modules/simulator/simulator.service.js'
import { assertRole } from './modules/auth/auth.guard.js'
import type { RealtimeHub, ReplaySource } from './modules/realtime/realtime-hub.js'
import type { PredictionService } from './modules/predictions/prediction.service.js'
import { RateLimitError, type ChatService } from './modules/chat/chat.service.js'
import { createSlidingWindowRateLimiter } from './modules/chat/rate-limiter.js'
import type { AskService } from './modules/ai/ask.service.js'
import type { InningsSummaryService } from './modules/ai/innings-summary.service.js'

export interface AppDependencies {
  matches: MatchService
  auth: AuthService
  checkDatabase: () => Promise<void>
  simulator?: SimulatorService
  realtime?: RealtimeHub
  replaySource?: ReplaySource
  predictions?: PredictionService
  chat?: ChatService
  ask?: AskService
  inningsSummary?: InningsSummaryService
}

const idSchema = z.object({ id: z.string().trim().min(1).max(100) })
const sinceSchema = z.object({
  since: z.string().regex(/^(0|[1-9]\d*)$/, 'since must be a non-negative integer').optional().transform((value) => value === undefined ? 0 : Number(value)).refine((value) => Number.isSafeInteger(value), 'since is outside the supported integer range'),
  limit: z.string().regex(/^[1-9]\d*$/).optional().transform((value) => value === undefined ? undefined : Number(value)).refine((value) => value === undefined || (Number.isSafeInteger(value) && value <= 200), 'limit must be an integer from 1 to 200').optional(),
})
const signupSchema = z.object({
  name: z.string().trim().min(1).max(80),
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  password: z.string().min(8).max(72).refine((value) => Buffer.byteLength(value, 'utf8') <= 72, 'password must be at most 72 bytes'),
})
const loginSchema = z.object({
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  password: z.string().min(1).max(72),
})
const simulatorSchema = z.object({ action: z.enum(['start', 'stop']).default('start') })
const predictionSchema = z.object({ innings: z.number().int().min(1).max(100), over: z.number().int().min(1).max(100), bucket: z.enum(['0-5', '6-10', '11+']) }).strict()
const predictionQuerySchema = z.object({ innings: z.string().regex(/^[1-9]\d*$/).optional().transform((value) => value === undefined ? undefined : Number(value)).refine((value) => value === undefined || Number.isSafeInteger(value)), over: z.string().regex(/^[1-9]\d*$/).optional().transform((value) => value === undefined ? undefined : Number(value)).refine((value) => value === undefined || Number.isSafeInteger(value)) }).strict().refine((value) => (value.innings === undefined) === (value.over === undefined), 'innings and over must be provided together')
const chatPostSchema = z.object({
  text: z.string().trim().min(1, 'Message cannot be empty.').max(500, 'Message must be 500 characters or fewer.').refine((value) => !value.includes('\u0000'), 'Message contains invalid control characters.'),
}).strict()
const chatQuerySchema = z.object({
  limit: z.string().regex(/^[1-9]\d*$/).optional().transform((value) => value === undefined ? 50 : Number(value)).refine((value) => Number.isSafeInteger(value) && value >= 1 && value <= 100, 'limit must be an integer from 1 to 100'),
  before: z.string().trim().min(1).max(100).optional(),
  after: z.string().trim().min(1).max(100).optional(),
}).strict().refine((value) => !(value.before && value.after), 'before and after cannot be used together')
const askSchema = z.object({
  question: z.string().trim().min(2, 'Question must be at least 2 characters.').max(300, 'Question must be 300 characters or fewer.').refine((value) => !value.includes('\u0000'), 'Question contains invalid control characters.'),
}).strict()
const summaryQuerySchema = z.object({
  innings: z.string().regex(/^[1-9]\d*$/).optional().transform((value) => value === undefined ? undefined : Number(value)).refine((value) => value === undefined || Number.isSafeInteger(value), 'innings must be a positive integer'),
}).strict()
const websocketQuerySchema = z.object({ matchId: z.string().trim().min(1).max(100), since: z.string().regex(/^(0|[1-9]\d*)$/).optional().transform((value) => value === undefined ? 0 : Number(value)).refine(Number.isSafeInteger) }).strict()

function parseInput<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    throw validationError(parsed.error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })))
  }
  return parsed.data
}

function tokenFor(app: FastifyInstance, user: PublicUser) {
  return app.jwt.sign({ sub: user.id, role: user.role })
}

async function authenticatedUser(request: FastifyRequest, auth: AuthService) {
  let payload: { sub: string; role: PublicUser['role'] }
  try {
    payload = await request.jwtVerify<{ sub: string; role: PublicUser['role'] }>()
  } catch {
    throw new AppError(401, 'UNAUTHORIZED', 'A valid bearer token is required.')
  }
  const user = await auth.findById(payload.sub)
  if (!user) throw new AppError(401, 'UNAUTHORIZED', 'A valid bearer token is required.')
  return user
}

function errorDetails(error: unknown) {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined
  return String(error.code)
}

export function buildApp(config: AppConfig, dependencies: AppDependencies, options: FastifyServerOptions = {}): FastifyInstance {
  const app = Fastify({ logger: config.NODE_ENV !== 'test', trustProxy: config.TRUST_PROXY ?? false, ...options })
  const authRateLimiter = createSlidingWindowRateLimiter({ maxRequests: 20, windowMs: 60_000 })
  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff')
    reply.header('x-frame-options', 'DENY')
    reply.header('referrer-policy', 'strict-origin-when-cross-origin')
    return payload
  })
  app.register(websocket, { options: { maxPayload: 16 * 1024, perMessageDeflate: false } })
  app.register(cors, { origin: config.CORS_ORIGIN })
  app.register(jwt, { secret: config.JWT_SECRET, sign: { algorithm: 'HS256', expiresIn: '12h' } })

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof RateLimitError) {
      reply.header('retry-after', String(Math.max(1, Math.ceil(error.retryAfterMs / 1000))))
      return reply.status(error.statusCode).send({ error: { code: error.code, message: error.message, retryAfterMs: error.retryAfterMs, ...(error.details ? { details: error.details } : {}) } })
    }
    if (error instanceof AppError) {
      return reply.status(error.statusCode).send({ error: { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) } })
    }

    const code = errorDetails(error)
    if (code?.startsWith('FST_JWT_')) return reply.status(401).send({ error: { code: 'UNAUTHORIZED', message: 'A valid bearer token is required.' } })
    if (code === 'FST_ERR_CTP_INVALID_JSON_BODY') return reply.status(400).send({ error: { code: 'INVALID_JSON', message: 'Request body must be valid JSON.' } })
    if (code === 'P2002') return reply.status(409).send({ error: { code: 'CONFLICT', message: 'A record with those unique values already exists.' } })
    if (code === 'P2003') return reply.status(409).send({ error: { code: 'RELATION_CONFLICT', message: 'The request conflicts with related records.' } })
    if (code === 'P2025') return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'The requested resource was not found.' } })
    if (code === 'P1001' || code === 'P1002' || code === 'P1017' || (error instanceof Error && error.name === 'PrismaClientInitializationError')) {
      return reply.status(503).send({ error: { code: 'DATABASE_UNAVAILABLE', message: 'The data service is temporarily unavailable.' } })
    }

    request.log.error({ err: error }, 'Unhandled request error')
    return reply.status(500).send({ error: { code: 'INTERNAL_ERROR', message: 'An unexpected server error occurred.' } })
  })

  app.get('/api/health', async () => ({ status: 'ok' as const }))
  app.get('/api/health/ready', async (_request, reply) => {
    try {
      await dependencies.checkDatabase()
      return { status: 'ready' as const }
    } catch {
      return reply.status(503).send({ status: 'not_ready' as const })
    }
  })

  app.post('/api/auth/signup', async (request, reply) => {
    const limit = authRateLimiter.consume(`signup:${request.ip}`)
    if (!limit.allowed) {
      reply.header('retry-after', String(Math.max(1, Math.ceil(limit.retryAfterMs / 1000))))
      throw new AppError(429, 'AUTH_RATE_LIMITED', 'Too many authentication attempts. Please try again shortly.')
    }
    const body = parseInput(signupSchema, request.body)
    const user = await dependencies.auth.signup(body)
    return reply.status(201).send({ token: tokenFor(app, user), user })
  })
  app.post('/api/auth/login', async (request, reply) => {
    const limit = authRateLimiter.consume(`login:${request.ip}`)
    if (!limit.allowed) {
      reply.header('retry-after', String(Math.max(1, Math.ceil(limit.retryAfterMs / 1000))))
      throw new AppError(429, 'AUTH_RATE_LIMITED', 'Too many authentication attempts. Please try again shortly.')
    }
    const body = parseInput(loginSchema, request.body)
    const user = await dependencies.auth.login(body)
    return { token: tokenFor(app, user), user }
  })
  app.get('/api/auth/me', async (request) => ({ user: await authenticatedUser(request, dependencies.auth) }))

  app.get('/api/matches', async () => ({ matches: await dependencies.matches.listMatches() }))
  app.get('/api/matches/:id', async (request, reply) => {
    const { id } = parseInput(idSchema, request.params)
    const match = await dependencies.matches.getMatch(id)
    if (!match) throw new AppError(404, 'MATCH_NOT_FOUND', 'Match not found.')
    return reply.send(match)
  })
  app.get('/api/matches/:id/balls', async (request, reply) => {
    const { id } = parseInput(idSchema, request.params)
    const { since, limit } = parseInput(sinceSchema, request.query)
    if (limit === undefined) {
      const balls = await dependencies.matches.getBallsAfter(id, since)
      if (balls === null) throw new AppError(404, 'MATCH_NOT_FOUND', 'Match not found.')
      return reply.send({ balls })
    }
    const match = await dependencies.matches.getMatch(id)
    if (!match) throw new AppError(404, 'MATCH_NOT_FOUND', 'Match not found.')
    const balls = await dependencies.matches.getBallPage(id, since, match.lastSequence ?? 0, limit)
    if (balls === null) throw new AppError(404, 'MATCH_NOT_FOUND', 'Match not found.')
    return reply.send({ balls, hasMore: balls.length === limit })
  })
  app.get('/api/matches/:id/scorecard', async (request, reply) => {
    const { id } = parseInput(idSchema, request.params)
    const scorecard = await dependencies.matches.getScorecard(id)
    if (!scorecard) throw new AppError(404, 'MATCH_NOT_FOUND', 'Match not found.')
    return reply.send(scorecard)
  })
  app.get('/api/matches/:id/predictions', async (request, reply) => {
    if (!dependencies.predictions) throw new AppError(503, 'PREDICTIONS_UNAVAILABLE', 'Prediction service is unavailable.')
    const { id } = parseInput(idSchema, request.params)
    const query = parseInput(predictionQuerySchema, request.query)
    const user = request.headers.authorization ? await authenticatedUser(request, dependencies.auth) : undefined
    const state = await dependencies.predictions.getWindow(id, query.innings, query.over, user?.id)
    if (!state) throw new AppError(404, 'MATCH_NOT_FOUND', 'Match not found.')
    return reply.send(state)
  })
  app.post('/api/matches/:id/predictions', async (request, reply) => {
    if (!dependencies.predictions) throw new AppError(503, 'PREDICTIONS_UNAVAILABLE', 'Prediction service is unavailable.')
    const { id } = parseInput(idSchema, request.params)
    const body = parseInput(predictionSchema, request.body)
    const user = await authenticatedUser(request, dependencies.auth)
    const prediction = await dependencies.predictions.submit({ matchId: id, userId: user.id, ...body })
    return reply.status(201).send(prediction)
  })
  app.get('/api/matches/:id/leaderboard', async (request, reply) => {
    if (!dependencies.predictions) throw new AppError(503, 'PREDICTIONS_UNAVAILABLE', 'Prediction service is unavailable.')
    const { id } = parseInput(idSchema, request.params)
    const entries = await dependencies.predictions.leaderboard(id)
    if (!entries) throw new AppError(404, 'MATCH_NOT_FOUND', 'Match not found.')
    return reply.send({ matchId: id, entries })
  })
  app.get('/api/matches/:id/chat', async (request, reply) => {
    if (!dependencies.chat) throw new AppError(503, 'CHAT_UNAVAILABLE', 'Chat service is unavailable.')
    const { id } = parseInput(idSchema, request.params)
    const query = parseInput(chatQuerySchema, request.query)
    const history = await dependencies.chat.listMessages({ matchId: id, limit: query.limit, before: query.before, after: query.after })
    if (!history) throw new AppError(404, 'MATCH_NOT_FOUND', 'Match not found.')
    return reply.send(history)
  })
  app.post('/api/matches/:id/chat', async (request, reply) => {
    if (!dependencies.chat) throw new AppError(503, 'CHAT_UNAVAILABLE', 'Chat service is unavailable.')
    const { id } = parseInput(idSchema, request.params)
    const body = parseInput(chatPostSchema, request.body)
    const user = await authenticatedUser(request, dependencies.auth)
    const message = await dependencies.chat.postMessage({ matchId: id, userId: user.id, text: body.text })
    return reply.status(201).send({ message })
  })
  app.post('/api/matches/:id/ask', async (request, reply) => {
    if (!dependencies.ask) throw new AppError(503, 'ASK_UNAVAILABLE', 'Ask the Match service is unavailable.')
    const { id } = parseInput(idSchema, request.params)
    const body = parseInput(askSchema, request.body)
    const result = await dependencies.ask.ask({ matchId: id, question: body.question, rateLimitKey: `ask:${request.ip}` })
    return reply.send(result)
  })
  app.get('/api/matches/:id/summary', async (request, reply) => {
    if (!dependencies.inningsSummary) throw new AppError(503, 'SUMMARY_UNAVAILABLE', 'Innings summary service is unavailable.')
    const { id } = parseInput(idSchema, request.params)
    const query = parseInput(summaryQuerySchema, request.query)
    const summary = await dependencies.inningsSummary.getSummary({ matchId: id, inningsNumber: query.innings, rateLimitKey: `summary:${request.ip}` })
    return reply.send(summary)
  })
  app.post('/api/matches/:id/simulate', async (request, reply) => {
    const { id } = parseInput(idSchema, request.params)
    const user = await authenticatedUser(request, dependencies.auth)
    assertRole(user.role, 'admin')
    if (id !== 'demo' || !dependencies.simulator) throw new AppError(404, 'MATCH_NOT_FOUND', 'Simulator not found for this match.')
    const { action } = parseInput(simulatorSchema, request.body ?? {})
    if (action === 'start') dependencies.simulator.start()
    else await dependencies.simulator.stop()
    return reply.send({ matchId: id, ...dependencies.simulator.status() })
  })

  if (dependencies.realtime && dependencies.replaySource) {
    app.register(async (realtimeApp) => {
      realtimeApp.get('/ws', {
        websocket: true,
        preValidation: async (request, reply) => {
          const { matchId, since } = parseInput(websocketQuerySchema, request.query)
          const match = await dependencies.matches.getMatch(matchId)
          if (!match) return reply.code(404).send({ error: { code: 'MATCH_NOT_FOUND', message: 'Match not found.' } })
          if (since > (match.lastSequence ?? 0)) return reply.code(400).send({ error: { code: 'INVALID_SEQUENCE', message: 'since cannot be greater than the latest match sequence.' } })
        },
      }, (socket, request) => {
        const { matchId, since } = parseInput(websocketQuerySchema, request.query)
        void dependencies.realtime?.subscribe(socket, matchId, since, dependencies.replaySource!)
      })
    })
  }

  return app
}

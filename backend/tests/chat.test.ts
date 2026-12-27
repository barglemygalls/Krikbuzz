import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PrismaClient } from '@prisma/client'
import { AppError } from '../src/errors/app-error.js'
import { createChatService, RateLimitError, type ChatRepository } from '../src/modules/chat/chat.service.js'
import { createHttpModerationProvider, createModerationProvider, createOpenAiModerationProvider, type ModerationProvider } from '../src/modules/chat/moderation.js'
import { PrismaChatRepository } from '../src/modules/chat/prisma-chat.repository.js'
import { createSlidingWindowRateLimiter } from '../src/modules/chat/rate-limiter.js'

test('rate limiter allows 5 messages per user per 10 seconds and resets after the window', () => {
  let clock = 1_000
  const limiter = createSlidingWindowRateLimiter({ maxRequests: 5, windowMs: 10_000, now: () => clock })
  for (let i = 0; i < 5; i += 1) {
    assert.equal(limiter.consume('user-1').allowed, true)
    clock += 500
  }
  const blocked = limiter.consume('user-1')
  assert.equal(blocked.allowed, false)
  assert.equal(blocked.retryAfterMs, 7_500)
  // Independent user is unaffected
  assert.equal(limiter.consume('user-2').allowed, true)
  // First message expires at t = 11_000
  clock = 11_001
  assert.equal(limiter.consume('user-1').allowed, true)
})

test('unconfigured moderation provider fails closed with 503', async () => {
  const provider = createModerationProvider({
    MODERATION_PROVIDER: 'unconfigured',
    MODERATION_API_KEY: undefined,
    MODERATION_API_URL: undefined,
    MODERATION_BASE_URL: 'https://api.openai.com/v1',
    MODERATION_MODEL: 'omni-moderation-latest',
    MODERATION_TIMEOUT_MS: 1_000,
  })
  await assert.rejects(
    provider.moderate('hello', { matchId: 'demo', userId: 'u-1' }),
    (error: unknown) => error instanceof AppError && error.statusCode === 503 && error.code === 'MODERATION_UNAVAILABLE',
  )
})

test('openai moderation provider approves safe text, maps flagged categories and fails closed on errors', async () => {
  const approvedProvider = createOpenAiModerationProvider({
    apiKey: 'test-key',
    fetchImpl: async () => new Response(JSON.stringify({ results: [{ flagged: false, categories: {} }] }), { status: 200 }),
  })
  assert.deepEqual(await approvedProvider.moderate('Great bowling!', { matchId: 'demo', userId: 'u-1' }), { allowed: true })

  const hateProvider = createOpenAiModerationProvider({
    apiKey: 'test-key',
    fetchImpl: async () => new Response(JSON.stringify({ results: [{ flagged: true, categories: { hate: true } }] }), { status: 200 }),
  })
  const hateDecision = await hateProvider.moderate('hate speech', { matchId: 'demo', userId: 'u-1' })
  assert.equal(hateDecision.allowed, false)
  assert.equal(hateDecision.category, 'hate')

  const threatProvider = createOpenAiModerationProvider({
    apiKey: 'test-key',
    fetchImpl: async () => new Response(JSON.stringify({ results: [{ flagged: true, categories: { 'violence/graphic': true } }] }), { status: 200 }),
  })
  assert.equal((await threatProvider.moderate('threat', { matchId: 'demo', userId: 'u-1' })).category, 'threat')

  const badStatus = createOpenAiModerationProvider({
    apiKey: 'test-key',
    fetchImpl: async () => new Response('error', { status: 502 }),
  })
  await assert.rejects(badStatus.moderate('hi', { matchId: 'demo', userId: 'u-1' }), (e: unknown) => e instanceof AppError && e.statusCode === 503)

  const invalidPayload = createOpenAiModerationProvider({
    apiKey: 'test-key',
    fetchImpl: async () => new Response(JSON.stringify({ unexpected: true }), { status: 200 }),
  })
  await assert.rejects(invalidPayload.moderate('hi', { matchId: 'demo', userId: 'u-1' }), (e: unknown) => e instanceof AppError && e.statusCode === 503)

  const timeoutFailure = createOpenAiModerationProvider({
    apiKey: 'test-key',
    fetchImpl: async () => { throw new Error('ETIMEDOUT') },
  })
  await assert.rejects(timeoutFailure.moderate('hi', { matchId: 'demo', userId: 'u-1' }), (e: unknown) => e instanceof AppError && e.statusCode === 503)
})

test('http moderation provider handles decisions and fails closed on invalid output', async () => {
  const provider = createHttpModerationProvider({
    url: 'https://mod.example.test/check',
    fetchImpl: async () => new Response(JSON.stringify({ allowed: false, category: 'spam', reason: 'Spam link detected.' }), { status: 200 }),
  })
  assert.deepEqual(await provider.moderate('buy now', { matchId: 'demo', userId: 'u-1' }), {
    allowed: false,
    category: 'spam',
    reason: 'Spam link detected.',
  })

  const broken = createHttpModerationProvider({
    url: 'https://mod.example.test/check',
    fetchImpl: async () => new Response(JSON.stringify({ allowed: 'yes' }), { status: 200 }),
  })
  await assert.rejects(broken.moderate('hello', { matchId: 'demo', userId: 'u-1' }), (e: unknown) => e instanceof AppError && e.statusCode === 503)
})

test('chat service checks rate limit before moderation, rejects disallowed messages without persisting, and fails closed on errors', async () => {
  let persisted = 0
  let moderationCalls = 0
  const repo: ChatRepository = {
    async matchExists(id) { return id === 'demo' },
    async listMessages() { return { matchId: 'demo', messages: [], hasMore: false, nextCursor: null } },
    async createApprovedMessage(input) {
      persisted += 1
      return { id: `m-${persisted}`, matchId: input.matchId, author: { id: input.userId, name: 'Fan' }, text: input.text, createdAt: input.moderatedAt.toISOString() }
    },
  }
  let mode: 'allow' | 'reject' | 'throw' | 'malformed' = 'allow'
  const mockModeration: ModerationProvider = {
    name: 'mock',
    async moderate() {
      moderationCalls += 1
      if (mode === 'throw') throw new Error('provider down')
      if (mode === 'malformed') return { okay: true } as unknown as { allowed: boolean }
      if (mode === 'reject') return { allowed: false, category: 'harassment', reason: 'Blocked for harassment.' }
      return { allowed: true }
    },
  }
  const limiter = createSlidingWindowRateLimiter({ maxRequests: 5, windowMs: 10_000, now: () => 0 })
  const service = createChatService(repo, mockModeration, limiter, () => new Date('2026-12-29T00:00:00.000Z'))

  const first = await service.postMessage({ matchId: 'demo', userId: 'u-1', text: '  What a shot!  ' })
  assert.equal(first.text, 'What a shot!')
  assert.equal(persisted, 1)

  mode = 'reject'
  await assert.rejects(
    service.postMessage({ matchId: 'demo', userId: 'u-1', text: 'insult' }),
    (error: unknown) => error instanceof AppError && error.statusCode === 422 && error.code === 'CHAT_MESSAGE_REJECTED',
  )
  assert.equal(persisted, 1)

  mode = 'throw'
  await assert.rejects(
    service.postMessage({ matchId: 'demo', userId: 'u-1', text: 'test' }),
    (error: unknown) => error instanceof AppError && error.statusCode === 503 && error.code === 'MODERATION_UNAVAILABLE',
  )
  assert.equal(persisted, 1)

  mode = 'malformed'
  await assert.rejects(
    service.postMessage({ matchId: 'demo', userId: 'u-1', text: 'test' }),
    (error: unknown) => error instanceof AppError && error.statusCode === 503,
  )
  mode = 'allow'
  await service.postMessage({ matchId: 'demo', userId: 'u-1', text: 'fifth attempt' })
  assert.equal(moderationCalls, 5)

  // 6th message blocked by rate limit before invoking moderation
  await assert.rejects(
    service.postMessage({ matchId: 'demo', userId: 'u-1', text: 'sixth attempt' }),
    (error: unknown) => error instanceof RateLimitError && error.statusCode === 429,
  )
  assert.equal(moderationCalls, 5)
})

test('PrismaChatRepository paginates chronologically and writes message + outbox atomically', async () => {
  const rows = [
    { id: 'm-1', matchId: 'demo', text: 'One', createdAt: new Date('2026-12-29T00:00:01.000Z'), user: { id: 'u-1', name: 'A' } },
    { id: 'm-2', matchId: 'demo', text: 'Two', createdAt: new Date('2026-12-29T00:00:02.000Z'), user: { id: 'u-2', name: 'B' } },
    { id: 'm-3', matchId: 'demo', text: 'Three', createdAt: new Date('2026-12-29T00:00:03.000Z'), user: { id: 'u-1', name: 'A' } },
  ]
  const outboxWrites: Array<{ id: string; eventId: string; matchId: string; event: { type: string } }> = []
  const tx = {
    chatMessage: {
      async create({ data }: { data: { matchId: string; userId: string; text: string; moderation: string; moderatedAt: Date; createdAt: Date } }) {
        assert.equal(data.moderation, 'APPROVED')
        return { id: 'm-4', matchId: data.matchId, text: data.text, createdAt: data.createdAt, user: { id: data.userId, name: 'A' } }
      },
    },
    realtimeEventOutbox: {
      async create({ data }: { data: { id: string; eventId: string; matchId: string; event: { type: string } } }) {
        outboxWrites.push(data)
        return data
      },
    },
  }
  const fakePrisma = {
    match: { async count({ where }: { where: { id: string } }) { return where.id === 'demo' ? 1 : 0 } },
    chatMessage: {
      async findFirst({ where }: { where: { id: string; matchId: string; moderation: string } }) {
        assert.equal(where.moderation, 'APPROVED')
        const found = rows.find((row) => row.id === where.id && row.matchId === where.matchId)
        return found ? { id: found.id, createdAt: found.createdAt } : null
      },
      async findMany({ where, orderBy, take }: { where: { moderation: string; OR?: unknown }; orderBy: Array<{ createdAt: string }>; take: number }) {
        assert.equal(where.moderation, 'APPROVED')
        const ordered = orderBy[0].createdAt === 'desc' ? [...rows].reverse() : [...rows]
        if (where.OR) {
          const isAfter = orderBy[0].createdAt === 'asc'
          return ordered.filter((row) => isAfter ? row.createdAt.getTime() > rows[0].createdAt.getTime() : row.createdAt.getTime() < rows[2].createdAt.getTime()).slice(0, take)
        }
        return ordered.slice(0, take)
      },
    },
    async $transaction<T>(fn: (client: typeof tx) => Promise<T>) { return fn(tx) },
  } as unknown as PrismaClient

  const repository = new PrismaChatRepository(fakePrisma)
  assert.equal(await repository.listMessages({ matchId: 'missing', limit: 2 }), null)

  const latest = await repository.listMessages({ matchId: 'demo', limit: 2 })
  assert.deepEqual(latest?.messages.map((m) => m.id), ['m-2', 'm-3'])
  assert.equal(latest?.hasMore, true)
  assert.equal(latest?.nextCursor, 'm-2')

  const older = await repository.listMessages({ matchId: 'demo', limit: 2, before: 'm-3' })
  assert.deepEqual(older?.messages.map((m) => m.id), ['m-1', 'm-2'])
  assert.equal(older?.hasMore, false)

  const newer = await repository.listMessages({ matchId: 'demo', limit: 1, after: 'm-1' })
  assert.deepEqual(newer?.messages.map((m) => m.id), ['m-2'])
  assert.equal(newer?.hasMore, true)

  await assert.rejects(
    repository.listMessages({ matchId: 'demo', limit: 2, before: 'missing-cursor' }),
    (error: unknown) => error instanceof AppError && error.statusCode === 400 && error.code === 'INVALID_CURSOR',
  )

  const saved = await repository.createApprovedMessage({ matchId: 'demo', userId: 'u-1', text: 'Four!', moderatedAt: new Date('2026-12-29T00:00:04.000Z') })
  assert.equal(saved.id, 'm-4')
  assert.equal(outboxWrites.length, 1)
  assert.equal(outboxWrites[0].eventId, 'chat-message:m-4')
  assert.equal(outboxWrites[0].event.type, 'chat-message')
})

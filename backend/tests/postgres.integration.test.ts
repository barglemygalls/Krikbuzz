import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PrismaClient } from '@prisma/client'
import { createInningsState, type InningsState } from '../src/modules/cricket/scoring.js'
import { PrismaMatchRepository } from '../src/modules/matches/prisma-match.repository.js'
import { PrismaPredictionRepository } from '../src/modules/predictions/prisma-prediction.repository.js'
import { bucketForRuns, createPredictionService, scorePrediction } from '../src/modules/predictions/prediction.service.js'
import { createChatService } from '../src/modules/chat/chat.service.js'
import { PrismaChatRepository } from '../src/modules/chat/prisma-chat.repository.js'
import { createUnconfiguredAiProvider } from '../src/modules/ai/ai-provider.js'
import { createAskService } from '../src/modules/ai/ask.service.js'
import { createCommentaryWorker } from '../src/modules/ai/commentary.worker.js'
import { PrismaCommentaryRepository } from '../src/modules/ai/prisma-commentary.repository.js'
import { PrismaMatchFactsRepository } from '../src/modules/ai/prisma-match-facts.repository.js'

const databaseUrl = process.env.TEST_DATABASE_URL

async function fixture(prisma: PrismaClient, suffix: string, missingBowler = false) {
  const matchId = `phase5-test-${suffix}`
  const sideA = await prisma.team.create({ data: { name: `Phase5 A ${suffix}` } })
  const sideB = await prisma.team.create({ data: { name: `Phase5 B ${suffix}` } })
  const sideABatters = await Promise.all(
    Array.from({ length: 8 }, (_, index) =>
      prisma.player.create({ data: { teamId: sideA.id, name: `Batter ${index + 1} ${suffix}`, battingOrder: index + 1 } }),
    ),
  )
  const bowler1 = await prisma.player.create({ data: { teamId: sideB.id, name: `Bowler One ${suffix}`, battingOrder: 1 } })
  const bowler2 = await prisma.player.create({ data: { teamId: sideB.id, name: `Bowler Two ${suffix}`, battingOrder: 2 } })
  await prisma.match.create({ data: { id: matchId, title: `Phase 5 ${suffix}`, isDemo: true, status: 'LIVE', maxOvers: 1, format: 'T1', currentInnings: 1 } })
  await prisma.matchTeam.createMany({ data: [{ matchId, teamId: sideA.id, position: 0 }, { matchId, teamId: sideB.id, position: 1 }] })
  const state = createInningsState({ inningsNumber: 1, battingTeamId: sideA.id, bowlingTeamId: sideB.id, battingOrder: sideABatters.map((p) => p.id), bowlingOrder: [missingBowler ? `missing-${suffix}` : bowler1.id, bowler2.id], maxOvers: 1 })
  await prisma.innings.create({ data: { matchId, number: 1, battingTeamId: sideA.id, scoreState: JSON.parse(JSON.stringify(state)) } })
  return { matchId, state, teamIds: [sideA.id, sideB.id], playerIds: [...sideABatters.map((p) => p.id), bowler1.id, bowler2.id] }
}

async function cleanup(prisma: PrismaClient, matchId: string, teamIds: string[], playerIds: string[]) {
  await prisma.realtimeEventOutbox.deleteMany({ where: { matchId } })
  await prisma.deliveryCommentary.deleteMany({ where: { matchId } })
  await prisma.chatMessage.deleteMany({ where: { matchId } })
  await prisma.prediction.deleteMany({ where: { matchId } })
  await prisma.predictionWindow.deleteMany({ where: { matchId } })
  await prisma.delivery.deleteMany({ where: { matchId } })
  await prisma.simulatorLease.deleteMany({ where: { matchId } })
  await prisma.innings.deleteMany({ where: { matchId } })
  await prisma.matchTeam.deleteMany({ where: { matchId } })
  await prisma.match.deleteMany({ where: { id: matchId } })
  await prisma.player.deleteMany({ where: { id: { in: playerIds } } })
  await prisma.team.deleteMany({ where: { id: { in: teamIds } } })
}

test('PostgreSQL persists score and event atomically, orders sequences, and resumes without resetting', { skip: !databaseUrl }, async () => {
  process.env.DATABASE_URL = databaseUrl
  const prisma = new PrismaClient()
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
  let data: Awaited<ReturnType<typeof fixture>> | undefined
  try {
    data = await fixture(prisma, suffix)
    let repository = new PrismaMatchRepository(prisma, data.matchId)
    assert.equal(await repository.claimLease('owner-one', 10_000), true)
    assert.equal(await repository.generateAndPersistNext('owner-one'), true)
    const historyAfterFirst = await repository.listBallsAfter(data.matchId, 0)
    assert.equal(historyAfterFirst.length, 1)
    assert.equal(historyAfterFirst[0].seq, 1)
    assert.equal(await prisma.outboxEvent.count({ where: { matchId: data.matchId, sequence: 1, publishedAt: null } }), 1)
    const savedInnings = await prisma.innings.findFirst({ where: { matchId: data.matchId, number: 1 } })
    const savedState = savedInnings?.scoreState as unknown as InningsState
    assert.equal(savedState.runs, historyAfterFirst[0].totalRuns)
    assert.equal(savedState.legalBalls, historyAfterFirst[0].legal ? 1 : 0)
    await repository.releaseLease('owner-one')

    repository = new PrismaMatchRepository(prisma, data.matchId)
    assert.equal(await repository.claimLease('owner-two', 10_000), true)
    assert.equal(await repository.generateAndPersistNext('owner-two'), true)
    const history = await repository.listBallsAfter(data.matchId, 0)
    assert.deepEqual(history.map((ball) => ball.seq), [1, 2])
    assert.equal(new Set(history.map((ball) => ball.seq)).size, history.length)
    assert.equal(await prisma.outboxEvent.count({ where: { matchId: data.matchId } }), 2)
    const scorecard = await repository.getScorecard(data.matchId)
    assert.ok(scorecard?.innings.length >= 1)
    assert.equal(await repository.listBallsAfter(data.matchId, 1).then((balls) => balls[0]?.seq), 2)
    await assert.rejects(prisma.delivery.create({ data: { id: `${data.matchId}-duplicate`, matchId: data.matchId, inningsId: savedInnings!.id, sequence: 1, overNumber: 1, ballNumber: 1 } }), (error: unknown) => typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002')
  } finally {
    if (data) await cleanup(prisma, data.matchId, data.teamIds, data.playerIds)
    await prisma.$disconnect()
  }
})

test('failed delivery transaction rolls back delivery history and score state', { skip: !databaseUrl }, async () => {
  process.env.DATABASE_URL = databaseUrl
  const prisma = new PrismaClient()
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
  let data: Awaited<ReturnType<typeof fixture>> | undefined
  try {
    data = await fixture(prisma, suffix, true)
    const repository = new PrismaMatchRepository(prisma, data.matchId)
    assert.equal(await repository.claimLease('rollback-owner', 10_000), true)
    await assert.rejects(repository.generateAndPersistNext('rollback-owner'))
    assert.equal(await prisma.delivery.count({ where: { matchId: data.matchId } }), 0)
    assert.equal(await prisma.outboxEvent.count({ where: { matchId: data.matchId } }), 0)
    const unchanged = await prisma.innings.findFirst({ where: { matchId: data.matchId, number: 1 } })
    assert.equal((unchanged?.scoreState as unknown as InningsState).runs, 0)
  } finally {
    if (data) await cleanup(prisma, data.matchId, data.teamIds, data.playerIds)
    await prisma.$disconnect()
  }
})

test('prediction is locked on first delivery and scored once from completed persisted over including extras', { skip: !databaseUrl }, async () => {
  process.env.DATABASE_URL = databaseUrl
  const prisma = new PrismaClient()
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
  let data: Awaited<ReturnType<typeof fixture>> | undefined
  let userId: string | undefined
  try {
    data = await fixture(prisma, suffix)
    const user = await prisma.user.create({ data: { name: `Predictor ${suffix}`, email: `predictor-${suffix}@example.test`, passwordHash: 'not-used' } })
    userId = user.id
    const repository = new PrismaMatchRepository(prisma, data.matchId)
    const predictions = createPredictionService(new PrismaPredictionRepository(prisma))
    assert.equal(await repository.claimLease('prediction-owner', 10_000), true)
    await predictions.submit({ matchId: data.matchId, userId, innings: 1, over: 1, bucket: '0-5' })
    await assert.rejects(predictions.submit({ matchId: data.matchId, userId, innings: 1, over: 1, bucket: '6-10' }))
    for (let attempt = 0; attempt < 80; attempt += 1) {
      await repository.generateAndPersistNext('prediction-owner')
      const window = await prisma.predictionWindow.findUnique({ where: { matchId_inningsNumber_overNumber: { matchId: data.matchId, inningsNumber: 1, overNumber: 1 } } })
      if (window?.status === 'SCORED') break
    }
    const window = await prisma.predictionWindow.findUniqueOrThrow({ where: { matchId_inningsNumber_overNumber: { matchId: data.matchId, inningsNumber: 1, overNumber: 1 } } })
    const prediction = await prisma.prediction.findUniqueOrThrow({ where: { userId_matchId_inningsNumber_overNumber: { userId, matchId: data.matchId, inningsNumber: 1, overNumber: 1 } } })
    const deliveries = await prisma.delivery.findMany({ where: { matchId: data.matchId, inningsId: window.inningsId, overNumber: 1 } })
    const actualRuns = deliveries.reduce((sum, delivery) => sum + delivery.totalRuns, 0)
    const actualBucket = bucketForRuns(actualRuns)
    assert.equal(window.status, 'SCORED')
    assert.equal(prediction.status, 'SCORED')
    assert.equal(prediction.actualRuns, actualRuns)
    assert.equal(prediction.points, scorePrediction('0-5', actualBucket))
    assert.equal(await prisma.realtimeEventOutbox.count({ where: { matchId: data.matchId, eventId: `prediction-results:${data.matchId}:1:1` } }), 1)
    assert.ok(deliveries.length >= 6)
  } finally {
    if (data) await cleanup(prisma, data.matchId, data.teamIds, data.playerIds)
    if (userId) await prisma.user.delete({ where: { id: userId } })
    await prisma.$disconnect()
  }
})

test('prediction submission racing the first delivery is accepted before lock or rejected after lock', { skip: !databaseUrl }, async () => {
  process.env.DATABASE_URL = databaseUrl
  const prisma = new PrismaClient()
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
  let data: Awaited<ReturnType<typeof fixture>> | undefined
  let userId: string | undefined
  try {
    data = await fixture(prisma, suffix)
    const user = await prisma.user.create({ data: { name: `Racer ${suffix}`, email: `racer-${suffix}@example.test`, passwordHash: 'not-used' } })
    userId = user.id
    const repository = new PrismaMatchRepository(prisma, data.matchId)
    const predictions = createPredictionService(new PrismaPredictionRepository(prisma))
    assert.equal(await repository.claimLease('racing-owner', 10_000), true)
    const result = await Promise.allSettled([predictions.submit({ matchId: data.matchId, userId, innings: 1, over: 1, bucket: '6-10' }), repository.generateAndPersistNext('racing-owner')])
    assert.equal(result[1].status, 'fulfilled')
    const window = await prisma.predictionWindow.findUniqueOrThrow({ where: { matchId_inningsNumber_overNumber: { matchId: data.matchId, inningsNumber: 1, overNumber: 1 } } })
    const count = await prisma.prediction.count({ where: { matchId: data.matchId, inningsNumber: 1, overNumber: 1 } })
    assert.ok(window.status === 'LOCKED' || window.status === 'SCORED')
    assert.ok(count === 0 || count === 1)
    if (result[0].status === 'fulfilled') assert.equal(count, 1)
    else assert.equal(count, 0)
  } finally {
    if (data) await cleanup(prisma, data.matchId, data.teamIds, data.playerIds)
    if (userId) await prisma.user.delete({ where: { id: userId } })
    await prisma.$disconnect()
  }
})

test('PostgreSQL leaderboard reflects persisted scores and rejects late submissions after over start', { skip: !databaseUrl }, async () => {
  process.env.DATABASE_URL = databaseUrl
  const prisma = new PrismaClient()
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
  let data: Awaited<ReturnType<typeof fixture>> | undefined
  const userIds: string[] = []
  try {
    data = await fixture(prisma, suffix)
    const [alpha, beta, late] = await Promise.all([
      prisma.user.create({ data: { name: `Alpha ${suffix}`, email: `alpha-${suffix}@example.test`, passwordHash: 'not-used' } }),
      prisma.user.create({ data: { name: `Beta ${suffix}`, email: `beta-${suffix}@example.test`, passwordHash: 'not-used' } }),
      prisma.user.create({ data: { name: `Late ${suffix}`, email: `late-${suffix}@example.test`, passwordHash: 'not-used' } }),
    ])
    userIds.push(alpha.id, beta.id, late.id)
    const repository = new PrismaMatchRepository(prisma, data.matchId)
    const predictions = createPredictionService(new PrismaPredictionRepository(prisma))
    assert.equal(await repository.claimLease('leaderboard-owner', 10_000), true)
    await predictions.submit({ matchId: data.matchId, userId: alpha.id, innings: 1, over: 1, bucket: '0-5' })
    await predictions.submit({ matchId: data.matchId, userId: beta.id, innings: 1, over: 1, bucket: '6-10' })
    assert.equal(await repository.generateAndPersistNext('leaderboard-owner'), true)
    await assert.rejects(predictions.submit({ matchId: data.matchId, userId: late.id, innings: 1, over: 1, bucket: '11+' }))
    for (let attempt = 0; attempt < 80; attempt += 1) {
      const window = await prisma.predictionWindow.findUnique({ where: { matchId_inningsNumber_overNumber: { matchId: data.matchId, inningsNumber: 1, overNumber: 1 } } })
      if (window?.status === 'SCORED') break
      await repository.generateAndPersistNext('leaderboard-owner')
    }
    const entries = await predictions.leaderboard(data.matchId)
    assert.ok(entries && entries.length === 2)
    assert.deepEqual(entries.map((entry) => entry.rank), [1, 2])
    assert.ok(entries[0].points >= entries[1].points)
    const completedWindow = await predictions.getWindow(data.matchId, 1, 1)
    assert.equal(completedWindow?.status, 'SCORED')
    assert.equal(completedWindow?.participationCount, 2)
  } finally {
    if (data) await cleanup(prisma, data.matchId, data.teamIds, data.playerIds)
    if (userIds.length > 0) await prisma.user.deleteMany({ where: { id: { in: userIds } } })
    await prisma.$disconnect()
  }
})

test('PostgreSQL persists approved chat messages with outbox events, paginates chronologically and skips rejected messages', { skip: !databaseUrl }, async () => {
  process.env.DATABASE_URL = databaseUrl
  const prisma = new PrismaClient()
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
  let data: Awaited<ReturnType<typeof fixture>> | undefined
  let userId: string | undefined
  try {
    data = await fixture(prisma, suffix)
    const user = await prisma.user.create({ data: { name: `Chatter ${suffix}`, email: `chatter-${suffix}@example.test`, passwordHash: 'not-used' } })
    userId = user.id
    let timestampMs = Date.parse('2026-12-29T00:00:00.000Z')
    const chat = createChatService(
      new PrismaChatRepository(prisma),
      { name: 'mock', async moderate(text) { return text.includes('blocked') ? { allowed: false, category: 'abuse' } : { allowed: true } } },
      undefined,
      () => new Date(timestampMs),
    )
    const m1 = await chat.postMessage({ matchId: data.matchId, userId, text: 'First ball excitement' })
    timestampMs += 1_000
    const m2 = await chat.postMessage({ matchId: data.matchId, userId, text: 'Second ball boundary' })
    await assert.rejects(chat.postMessage({ matchId: data.matchId, userId, text: 'blocked message' }))
    timestampMs += 1_000
    const m3 = await chat.postMessage({ matchId: data.matchId, userId, text: 'Third ball wicket' })

    assert.equal(await prisma.chatMessage.count({ where: { matchId: data.matchId } }), 3)
    assert.equal(await prisma.realtimeEventOutbox.count({ where: { matchId: data.matchId, eventId: `chat-message:${m1.id}` } }), 1)
    assert.equal(await prisma.realtimeEventOutbox.count({ where: { matchId: data.matchId, eventId: `chat-message:${m2.id}` } }), 1)
    assert.equal(await prisma.realtimeEventOutbox.count({ where: { matchId: data.matchId, eventId: `chat-message:${m3.id}` } }), 1)

    const latest = await chat.listMessages({ matchId: data.matchId, limit: 2 })
    assert.deepEqual(latest?.messages.map((message) => message.id), [m2.id, m3.id])
    assert.equal(latest?.hasMore, true)

    const older = await chat.listMessages({ matchId: data.matchId, limit: 2, before: m3.id })
    assert.deepEqual(older?.messages.map((message) => message.id), [m1.id, m2.id])
    assert.equal(older?.hasMore, false)

    const after = await chat.listMessages({ matchId: data.matchId, limit: 2, after: m1.id })
    assert.deepEqual(after?.messages.map((message) => message.id), [m2.id, m3.id])
    assert.equal(after?.hasMore, false)
  } finally {
    if (data) await cleanup(prisma, data.matchId, data.teamIds, data.playerIds)
    if (userId) await prisma.user.delete({ where: { id: userId } })
    await prisma.$disconnect()
  }
})

test('PostgreSQL persists delivery commentary once with outbox event and answers factual Ask questions', { skip: !databaseUrl }, async () => {
  process.env.DATABASE_URL = databaseUrl
  const prisma = new PrismaClient()
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
  let data: Awaited<ReturnType<typeof fixture>> | undefined
  try {
    data = await fixture(prisma, suffix)
    const matchRepo = new PrismaMatchRepository(prisma, data.matchId)
    assert.equal(await matchRepo.claimLease('ai-owner', 10_000), true)
    assert.equal(await matchRepo.generateAndPersistNext('ai-owner'), true)

    const commentaryRepo = new PrismaCommentaryRepository(prisma)
    const worker = createCommentaryWorker(commentaryRepo, createUnconfiguredAiProvider())
    assert.equal(await worker.processOnce(), 1)
    assert.equal(await worker.processOnce(), 0)
    assert.equal(await prisma.deliveryCommentary.count({ where: { matchId: data.matchId } }), 1)
    assert.equal(await prisma.realtimeEventOutbox.count({ where: { matchId: data.matchId, eventId: `ball-commentary:${data.matchId}:1` } }), 1)

    const balls = await matchRepo.listBallsAfter(data.matchId, 0)
    assert.ok(balls[0]?.commentary?.text)
    assert.equal(balls[0]?.commentary?.source, 'FALLBACK')

    const ask = createAskService(new PrismaMatchFactsRepository(prisma), createUnconfiguredAiProvider())
    const answer = await ask.ask({ matchId: data.matchId, question: 'What is the current score?', rateLimitKey: 'test-ip' })
    assert.equal(answer.dataAvailable, true)
    assert.equal(answer.source, 'computed')
  } finally {
    if (data) await cleanup(prisma, data.matchId, data.teamIds, data.playerIds)
    await prisma.$disconnect()
  }
})

test('demo match ends after innings 2 with result, pauses, then resets match state while preserving users', { skip: !databaseUrl }, async () => {
  process.env.DATABASE_URL = databaseUrl
  const prisma = new PrismaClient()
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`
  let data: Awaited<ReturnType<typeof fixture>> | undefined
  let userId: string | undefined
  try {
    data = await fixture(prisma, suffix)
    const user = await prisma.user.create({ data: { name: `Keeper ${suffix}`, email: `keeper-${suffix}@example.test`, passwordHash: 'hashed-pw' } })
    userId = user.id
    let currentTime = new Date('2026-12-30T10:00:00.000Z')
    const resetCalls: Array<{ matchId: string; generation: number }> = []
    const repo = new PrismaMatchRepository(prisma, data.matchId, {
      resetPauseMs: 5_000,
      now: () => currentTime,
      onMatchReset: (matchId, generation) => { resetCalls.push({ matchId, generation }) },
    })
    assert.equal(await repo.claimLease('lifecycle-owner', 30_000), true)

    // Submit a prediction, chat message, and generate commentary during the match
    const predictions = createPredictionService(new PrismaPredictionRepository(prisma))
    await predictions.submit({ matchId: data.matchId, userId, innings: 1, over: 1, bucket: '6-10' })
    const chat = createChatService(
      new PrismaChatRepository(prisma),
      { name: 'mock', async moderate() { return { allowed: true } } },
      undefined,
      () => currentTime,
    )
    await chat.postMessage({ matchId: data.matchId, userId, text: 'Exciting match!' })

    // Play out both innings until match completes (never creates innings 3)
    for (let step = 0; step < 120; step += 1) {
      const progressed = await repo.generateAndPersistNext('lifecycle-owner')
      const match = await prisma.match.findUniqueOrThrow({ where: { id: data.matchId } })
      if (match.status === 'COMPLETED') break
      assert.equal(progressed, true)
    }

    const completedMatch = await prisma.match.findUniqueOrThrow({ where: { id: data.matchId } })
    assert.equal(completedMatch.status, 'COMPLETED')
    assert.equal(completedMatch.currentInnings, 2)
    assert.ok(completedMatch.resultText && completedMatch.resultText.length > 0)
    assert.equal(await prisma.innings.count({ where: { matchId: data.matchId } }), 2)

    const completedScorecard = await repo.getScorecard(data.matchId)
    assert.equal(completedScorecard?.status, 'completed')
    assert.equal(completedScorecard?.resultText, completedMatch.resultText)
    assert.equal(completedScorecard?.generation, 1)

    // Generate commentary for seq 1 so reset cleanup of DeliveryCommentary is verified
    const worker = createCommentaryWorker(new PrismaCommentaryRepository(prisma), createUnconfiguredAiProvider())
    assert.ok((await worker.processOnce()) >= 1)
    assert.ok((await prisma.deliveryCommentary.count({ where: { matchId: data.matchId } })) >= 1)
    assert.ok((await prisma.prediction.count({ where: { matchId: data.matchId } })) === 1)
    assert.ok((await prisma.chatMessage.count({ where: { matchId: data.matchId } })) === 1)

    // Before resetPauseMs elapses, simulator must NOT reset the match
    currentTime = new Date(currentTime.getTime() + 4_999)
    assert.equal(await repo.generateAndPersistNext('lifecycle-owner'), false)
    assert.equal(resetCalls.length, 0)
    assert.equal((await prisma.match.findUniqueOrThrow({ where: { id: data.matchId } })).status, 'COMPLETED')

    // After resetPauseMs elapses, match resets atomically and fires onMatchReset
    currentTime = new Date(currentTime.getTime() + 2)
    assert.equal(await repo.generateAndPersistNext('lifecycle-owner'), true)
    assert.deepEqual(resetCalls, [{ matchId: data.matchId, generation: 2 }])

    const freshMatch = await prisma.match.findUniqueOrThrow({ where: { id: data.matchId } })
    assert.equal(freshMatch.status, 'LIVE')
    assert.equal(freshMatch.currentInnings, 1)
    assert.equal(freshMatch.resultText, null)
    assert.equal(freshMatch.completedAt, null)
    assert.equal(await prisma.innings.count({ where: { matchId: data.matchId } }), 1)
    assert.equal(await prisma.delivery.count({ where: { matchId: data.matchId } }), 0)
    assert.equal(await prisma.outboxEvent.count({ where: { matchId: data.matchId } }), 0)
    assert.equal(await prisma.realtimeEventOutbox.count({ where: { matchId: data.matchId } }), 0)
    assert.equal(await prisma.deliveryCommentary.count({ where: { matchId: data.matchId } }), 0)
    assert.equal(await prisma.prediction.count({ where: { matchId: data.matchId } }), 0)
    assert.equal(await prisma.predictionWindow.count({ where: { matchId: data.matchId } }), 0)
    assert.equal(await prisma.chatMessage.count({ where: { matchId: data.matchId } }), 0)

    // User account is preserved!
    const keptUser = await prisma.user.findUnique({ where: { id: userId } })
    assert.equal(keptUser?.email, `keeper-${suffix}@example.test`)

    // Next delivery starts cleanly at sequence 1 in generation 2
    assert.equal(await repo.generateAndPersistNext('lifecycle-owner'), true)
    const freshBalls = await repo.listBallsAfter(data.matchId, 0)
    assert.deepEqual(freshBalls.map((b) => b.seq), [1])
    const freshScorecard = await repo.getScorecard(data.matchId)
    assert.equal(freshScorecard?.status, 'live')
    assert.equal(freshScorecard?.generation, 2)
    assert.equal(freshScorecard?.lastSequence, 1)
  } finally {
    if (data) await cleanup(prisma, data.matchId, data.teamIds, data.playerIds)
    if (userId) await prisma.user.delete({ where: { id: userId } })
    await prisma.$disconnect()
  }
})

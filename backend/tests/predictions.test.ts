import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PrismaClient } from '@prisma/client'
import { AppError } from '../src/errors/app-error.js'
import { bucketForRuns, scorePrediction } from '../src/modules/predictions/prediction.service.js'
import { PrismaPredictionRepository } from '../src/modules/predictions/prisma-prediction.repository.js'

test('run totals map to exact prediction bucket boundaries', () => {
  assert.equal(bucketForRuns(0), '0-5')
  assert.equal(bucketForRuns(5), '0-5')
  assert.equal(bucketForRuns(6), '6-10')
  assert.equal(bucketForRuns(10), '6-10')
  assert.equal(bucketForRuns(11), '11+')
  assert.throws(() => bucketForRuns(-1))
  assert.throws(() => bucketForRuns(1.5))
})

test('prediction points are 10 exact, 3 adjacent and 0 non-adjacent', () => {
  assert.equal(scorePrediction('0-5', '0-5'), 10)
  assert.equal(scorePrediction('0-5', '6-10'), 3)
  assert.equal(scorePrediction('6-10', '11+'), 3)
  assert.equal(scorePrediction('0-5', '11+'), 0)
  assert.equal(scorePrediction('11+', '0-5'), 0)
})

test('repository resolves current innings and completed final over without overflowing maxOvers', async () => {
  const seenInningsQuery: Array<{ matchId: string; number: number }> = []
  const fakePrisma = {
    match: {
      async findUnique() {
        return { id: 'demo', status: 'LIVE', currentInnings: 2, maxOvers: 5 }
      },
    },
    innings: {
      async findUnique({ where }: { where: { matchId_number: { matchId: string; number: number } } }) {
        seenInningsQuery.push(where.matchId_number)
        return { id: 'inn-2', number: 2, scoreState: { legalBalls: 30, status: 'complete' } }
      },
    },
    predictionWindow: {
      async findUnique() {
        return { id: 'w-2-5', status: 'SCORED', actualRuns: 12, actualBucket: 'RUNS_11_PLUS' }
      },
      async findFirst() {
        return { inningsNumber: 2, overNumber: 5, actualRuns: 12, actualBucket: 'RUNS_11_PLUS' }
      },
    },
    prediction: {
      async count() { return 2 },
      async findUnique() { return null },
    },
  } as unknown as PrismaClient

  const repository = new PrismaPredictionRepository(fakePrisma)
  const result = await repository.getWindow('demo')
  assert.deepEqual(seenInningsQuery, [{ matchId: 'demo', number: 2 }])
  assert.equal(result?.innings, 2)
  assert.equal(result?.over, 5)
  assert.equal(result?.status, 'SCORED')
  assert.equal(result?.actualRuns, 12)
  assert.equal(result?.actualBucket, '11+')
  assert.equal(result?.ownPrediction, null)
})

test('repository leaderboard sorts deterministically by points, exact, completed, name and userId', async () => {
  const fakePrisma = {
    match: { async findUnique() { return { id: 'demo' } } },
    prediction: {
      async groupBy({ where }: { where: { matchId: string; status: string; points?: number } }) {
        assert.equal(where.status, 'SCORED')
        if (where.points === 10) {
          return [
            { userId: 'u-b', _count: { _all: 1 } },
            { userId: 'u-c', _count: { _all: 0 } },
            { userId: 'u-a', _count: { _all: 1 } },
            { userId: 'u-d', _count: { _all: 1 } },
          ]
        }
        return [
          { userId: 'u-b', _sum: { points: 13 }, _count: { _all: 2 } },
          { userId: 'u-c', _sum: { points: 13 }, _count: { _all: 5 } },
          { userId: 'u-a', _sum: { points: 13 }, _count: { _all: 2 } },
          { userId: 'u-d', _sum: { points: 13 }, _count: { _all: 3 } },
          { userId: 'u-e', _sum: { points: 20 }, _count: { _all: 2 } },
        ]
      },
    },
    user: {
      async findMany() {
        return [
          { id: 'u-a', name: 'Ava' },
          { id: 'u-b', name: 'Ava' },
          { id: 'u-c', name: 'Zed' },
          { id: 'u-d', name: 'Ben' },
          { id: 'u-e', name: 'Kia' },
        ]
      },
    },
  } as unknown as PrismaClient

  const entries = await new PrismaPredictionRepository(fakePrisma).leaderboard('demo')
  assert.deepEqual(
    entries?.map((entry) => ({ rank: entry.rank, userId: entry.userId, points: entry.points })),
    [
      { rank: 1, userId: 'u-e', points: 20 },
      { rank: 2, userId: 'u-d', points: 13 },
      { rank: 3, userId: 'u-a', points: 13 },
      { rank: 4, userId: 'u-b', points: 13 },
      { rank: 5, userId: 'u-c', points: 13 },
    ],
  )
})

test('repository submit rejects predictions once a delivery exists for the over', async () => {
  const tx = {
    async $queryRaw() { return [{ id: 'demo' }] },
    match: { async findUnique() { return { id: 'demo', status: 'LIVE', currentInnings: 1, maxOvers: 5 } } },
    innings: { async findUnique() { return { id: 'inn-1', number: 1, status: 'IN_PROGRESS', scoreState: { legalBalls: 0, status: 'inProgress' } } } },
    delivery: { async findFirst() { return { id: 'demo-1' } } },
  }
  const fakePrisma = {
    async $transaction<T>(fn: (client: typeof tx) => Promise<T>) { return fn(tx) },
  } as unknown as PrismaClient

  await assert.rejects(
    new PrismaPredictionRepository(fakePrisma).submit({ matchId: 'demo', userId: 'u-1', innings: 1, over: 1, bucket: '6-10' }),
    (error: unknown) => error instanceof AppError && error.statusCode === 409 && error.code === 'PREDICTION_WINDOW_CLOSED',
  )
})

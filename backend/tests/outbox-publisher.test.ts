import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BallStreamEvent } from '../../shared/match-contract.js'
import { createOutboxPublisher, type PendingOutboxEvent } from '../src/modules/realtime/outbox-publisher.js'

const waitFor = async (condition: () => boolean, timeoutMs = 500) => {
  const started = Date.now()
  while (!condition()) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for outbox publisher.')
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

function event(seq: number): BallStreamEvent {
  return { type: 'ball', matchId: 'demo', seq, innings: 1, over: 1, ball: seq, batterId: 'a', bowlerId: 'b', batterRuns: 1, extraRuns: 0, totalRuns: 1, extras: null, wickets: null, deliveryType: 'legal', legal: true, timestamp: '2026-12-28T00:00:00.000Z', metadata: null, currentInnings: 1, maxOvers: 5 }
}

test('publisher fans out only committed outbox rows and records latency metrics', async () => {
  let committed = false
  let publishedAt = false
  const pending: PendingOutboxEvent = { id: 'outbox-1', event: event(1), createdAt: new Date(Date.now() - 20), attempts: 0 }
  const metrics: unknown[] = []
  const repository = {
    async listPending() { return committed && !publishedAt ? [pending] : [] },
    async markPublished() { publishedAt = true },
    async recordFailure() {},
  }
  let fanoutCount = 0
  const publisher = createOutboxPublisher(repository, { publish() { fanoutCount += 1; return 2 } }, { intervalMs: 5, onPublished: (metric) => metrics.push(metric) })
  publisher.start()
  await new Promise((resolve) => setTimeout(resolve, 15))
  assert.equal(fanoutCount, 0)
  committed = true
  await waitFor(() => publishedAt)
  await publisher.stop()
  assert.equal(fanoutCount, 1)
  assert.equal((metrics[0] as { fanCount: number }).fanCount, 2)
  assert.ok((metrics[0] as { outboxAgeMs: number }).outboxAgeMs >= 20)
})

test('publisher restart replays an unmarked event; duplicate is safe for sequence-aware clients', async () => {
  let publishedAt = false
  let failFirstMark = true
  let fanoutCount = 0
  const pending: PendingOutboxEvent = { id: 'outbox-2', event: event(2), createdAt: new Date(), attempts: 0 }
  const repository = {
    async listPending() { return publishedAt ? [] : [pending] },
    async markPublished() {
      if (failFirstMark) { failFirstMark = false; throw new Error('publisher stopped after fanout') }
      publishedAt = true
    },
    async recordFailure() {},
  }
  const first = createOutboxPublisher(repository, { publish() { fanoutCount += 1; return 1 } }, { intervalMs: 5 })
  first.start()
  await waitFor(() => fanoutCount >= 1)
  await first.stop()
  const restarted = createOutboxPublisher(repository, { publish() { fanoutCount += 1; return 1 } }, { intervalMs: 5 })
  restarted.start()
  await waitFor(() => publishedAt)
  await restarted.stop()
  assert.equal(fanoutCount, 2)
})

test('prediction state notification is published only after its outbox transaction is visible', async () => {
  let committed = false
  let published = 0
  const pending = { id: 'prediction-event-1', event: { type: 'prediction-window-open' as const, eventId: 'open:demo:1:1', matchId: 'demo', innings: 1, over: 1, status: 'OPEN' as const }, createdAt: new Date(), attempts: 0 }
  const repository = {
    async listPending() { return committed ? [pending] : [] },
    async markPublished() {},
    async recordFailure() {},
  }
  const publisher = createOutboxPublisher(repository, { publish(event) { assert.equal(event.type, 'prediction-window-open'); published += 1; return 1 } }, { intervalMs: 5 })
  publisher.start()
  await new Promise((resolve) => setTimeout(resolve, 12))
  assert.equal(published, 0)
  committed = true
  await waitFor(() => published === 1)
  await publisher.stop()
})

test('chat message notification is published only after its outbox transaction is visible', async () => {
  let committed = false
  let published = 0
  const pending = {
    id: 'chat-message:m-1',
    event: {
      type: 'chat-message' as const,
      eventId: 'chat-message:m-1',
      matchId: 'demo',
      message: { id: 'm-1', matchId: 'demo', author: { id: 'u-1', name: 'Rae' }, text: 'What a yorker!', createdAt: '2026-12-29T00:00:00.000Z' },
    },
    createdAt: new Date(),
    attempts: 0,
  }
  const repository = {
    async listPending() { return committed ? [pending] : [] },
    async markPublished() {},
    async recordFailure() {},
  }
  const publisher = createOutboxPublisher(repository, { publish(event) { assert.equal(event.type, 'chat-message'); published += 1; return 1 } }, { intervalMs: 5 })
  publisher.start()
  await new Promise((resolve) => setTimeout(resolve, 12))
  assert.equal(published, 0)
  committed = true
  await waitFor(() => published === 1)
  await publisher.stop()
})

test('ball commentary notification is published only after its outbox transaction is visible', async () => {
  let committed = false
  let published = 0
  const pending = {
    id: 'ball-commentary:demo:1',
    event: {
      type: 'ball-commentary' as const,
      eventId: 'ball-commentary:demo:1',
      matchId: 'demo',
      seq: 1,
      commentary: { text: '1.1.1 Single taken. 1/0.', source: 'FALLBACK' as const, createdAt: '2026-12-29T00:00:00.000Z' },
    },
    createdAt: new Date(),
    attempts: 0,
  }
  const repository = {
    async listPending() { return committed ? [pending] : [] },
    async markPublished() {},
    async recordFailure() {},
  }
  const publisher = createOutboxPublisher(repository, { publish(event) { assert.equal(event.type, 'ball-commentary'); published += 1; return 1 } }, { intervalMs: 5 })
  publisher.start()
  await new Promise((resolve) => setTimeout(resolve, 12))
  assert.equal(published, 0)
  committed = true
  await waitFor(() => published === 1)
  await publisher.stop()
})

test('continueOnError skips a failed realtime notification without blocking later events', async () => {
  const events: PendingOutboxEvent[] = [
    {
      id: 'bad-event',
      event: { type: 'chat-message', eventId: 'bad-event', matchId: 'demo', message: { id: 'm-bad', matchId: 'demo', author: { id: 'u1', name: 'A' }, text: 'bad', createdAt: '2026-12-27T00:00:00.000Z' } },
      createdAt: new Date(),
      attempts: 0,
    },
    {
      id: 'good-event',
      event: { type: 'ball-commentary', eventId: 'good-event', matchId: 'demo', seq: 2, commentary: { text: 'Single.', source: 'FALLBACK', createdAt: '2026-12-27T00:00:00.000Z' } },
      createdAt: new Date(),
      attempts: 0,
    },
  ]
  const failedIds: string[] = []
  const publishedIds: string[] = []
  const repository = {
    async listPending() { return events.filter((item) => !publishedIds.includes(item.id) && !failedIds.includes(item.id)) },
    async markPublished(id: string) { publishedIds.push(id) },
    async recordFailure(id: string) { failedIds.push(id) },
  }
  const publisher = createOutboxPublisher(
    repository,
    {
      publish(event) {
        if (event.type === 'chat-message') throw new Error('poison payload')
        return 1
      },
    },
    { intervalMs: 5, continueOnError: true },
  )
  publisher.start()
  await waitFor(() => publishedIds.includes('good-event'))
  await publisher.stop()
  assert.deepEqual(failedIds, ['bad-event'])
  assert.deepEqual(publishedIds, ['good-event'])
})

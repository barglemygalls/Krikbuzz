import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BallDelivery, BallStreamEvent, ScorecardResponse } from '../../../../shared/match-contract'
import { findMissingCommentarySince, MatchEventProcessor, mergeCommentaryFromBalls } from './event-processor'
import { MatchStreamClient, type StreamSocket } from './match-stream-client'

function delivery(seq: number): BallStreamEvent {
  const base: BallDelivery = { seq, innings: 1, over: 1, ball: seq, batterId: 'batter', bowlerId: 'bowler', batterRuns: 1, extraRuns: 0, totalRuns: 1, extras: null, wickets: null, deliveryType: 'legal', legal: true, timestamp: '2026-12-28T00:00:00.000Z', metadata: null }
  return { ...base, type: 'ball', matchId: 'demo', maxOvers: 5, currentInnings: 1 }
}
const snapshot = (lastSequence: number): ScorecardResponse => ({ matchId: 'demo', maxOvers: 5, currentInnings: 1, lastSequence, innings: [] })
const waitFor = async (predicate: () => boolean) => {
  const started = Date.now()
  while (!predicate()) { if (Date.now() - started > 500) throw new Error('Timed out waiting for stream client.'); await new Promise((resolve) => setTimeout(resolve, 2)) }
}

test('processor ignores duplicate events and applies only contiguous sequence', () => {
  const delivered: number[] = []
  const processor = new MatchEventProcessor('demo', 10, { async history() { return [] }, async snapshot() { return snapshot(10) } }, { onDelivery: (event) => delivered.push(event.seq), onSnapshot() {}, onRecovering() {} })
  processor.receive(delivery(11)); processor.receive(delivery(11)); processor.receive(delivery(10))
  assert.deepEqual(delivered, [11])
  assert.equal(processor.lastContiguousSequence, 11)
})

test('processor detects a gap, recovers missing history in order, and reconciles snapshot', async () => {
  const delivered: number[] = []
  const statuses: boolean[] = []
  let snapshotCalls = 0
  const processor = new MatchEventProcessor('demo', 100, {
    async history(since) { return [101, 102].filter((seq) => seq > since).map((seq) => ({ ...delivery(seq), score: undefined })) },
    async snapshot() { snapshotCalls += 1; return snapshot(102) },
  }, { onDelivery: (event) => delivered.push(event.seq), onSnapshot() {}, onRecovering: (value) => statuses.push(value) })
  processor.receive(delivery(102))
  await waitFor(() => processor.lastContiguousSequence === 102 && !processor.isRecovering)
  assert.deepEqual(delivered, [101, 102])
  assert.deepEqual(statuses, [true, false])
  assert.equal(snapshotCalls, 1)
})

test('recovery failure asks the socket to reconnect instead of discarding the gap', async () => {
  let reconnectRequested = false
  const processor = new MatchEventProcessor('demo', 3, { async history() { throw new Error('offline') }, async snapshot() { return snapshot(3) } }, { onDelivery() {}, onSnapshot() {}, onRecovering() {}, onOverflow: () => { reconnectRequested = true } })
  processor.receive(delivery(5))
  await waitFor(() => reconnectRequested)
  assert.equal(processor.lastContiguousSequence, 3)
})

class FakeSocket implements StreamSocket {
  readyState = 0
  onopen: StreamSocket['onopen'] = null
  onmessage: StreamSocket['onmessage'] = null
  onclose: StreamSocket['onclose'] = null
  onerror: StreamSocket['onerror'] = null
  closeCount = 0
  closedCodes: number[] = []
  open() { this.readyState = 1; this.onopen?.(new Event('open')) }
  frame(value: unknown) { this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(value) })) }
  disconnect() { this.readyState = 3; this.onclose?.(new Event('close') as CloseEvent) }
  close(code = 1000) {
    if (code !== 1000 && (code < 3000 || code > 4999)) {
      throw new Error(`Invalid browser WebSocket close code: ${code}`)
    }
    this.closedCodes.push(code)
    this.closeCount += 1
    this.disconnect()
  }
}

test('client reconnects once from the last contiguous sequence and cleans up on stop', async () => {
  const oldWindow = globalThis.window
  const oldDocument = globalThis.document
  const listeners = new Map<string, () => void>()
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { protocol: 'http:', host: 'localhost:5173' }, addEventListener: (name: string, handler: () => void) => listeners.set(name, handler), removeEventListener: (name: string) => listeners.delete(name) } })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { visibilityState: 'visible', addEventListener: (name: string, handler: () => void) => listeners.set(name, handler), removeEventListener: (name: string) => listeners.delete(name) } })
  try {
    const sockets: FakeSocket[] = []
    const urls: string[] = []
    const applied: number[] = []
    const notifications: string[] = []
    const chatEvents: string[] = []
    const commentaryEvents: number[] = []
    const client = new MatchStreamClient({ matchId: 'demo', initialSequence: 10, source: { async history() { return [] }, async snapshot() { return snapshot(10) } }, onDelivery: (event) => applied.push(event.seq), onPredictionEvent: (event) => notifications.push(event.eventId), onChatMessage: (event) => chatEvents.push(event.message.id), onCommentary: (event) => commentaryEvents.push(event.seq), onSnapshot() {}, onStatus() {}, socketFactory: (url) => { urls.push(url); const socket = new FakeSocket(); sockets.push(socket); return socket }, random: () => 0.5, isOnline: () => true, baseDelayMs: 5, maxDelayMs: 5 })
    client.start(); client.start()
    assert.equal(sockets.length, 1)
    sockets[0].open()
    sockets[0].frame({ type: 'ready', matchId: 'demo', lastSequence: 10 })
    await waitFor(() => client.status === 'live')
    sockets[0].frame({ type: 'prediction-window-open', eventId: 'open:demo:1:1', matchId: 'demo', innings: 1, over: 1, status: 'OPEN' })
    sockets[0].frame({ type: 'prediction-window-open', eventId: 'open:demo:1:1', matchId: 'demo', innings: 1, over: 1, status: 'OPEN' })
    assert.deepEqual(notifications, ['open:demo:1:1'])
    const chatFrame = { type: 'chat-message', eventId: 'chat-message:c-1', matchId: 'demo', message: { id: 'c-1', matchId: 'demo', author: { id: 'u-1', name: 'Rae' }, text: 'Go team!', createdAt: '2026-12-29T00:00:00.000Z' } }
    sockets[0].frame(chatFrame)
    sockets[0].frame(chatFrame)
    assert.deepEqual(chatEvents, ['c-1'])
    const commentaryFrame = { type: 'ball-commentary', eventId: 'ball-commentary:demo:11', matchId: 'demo', seq: 11, commentary: { text: '1.1.5 Single.', source: 'AI', createdAt: '2026-12-29T00:00:00.000Z' } }
    sockets[0].frame(commentaryFrame)
    sockets[0].frame(commentaryFrame)
    assert.deepEqual(commentaryEvents, [11])
    sockets[0].frame(delivery(11))
    assert.deepEqual(applied, [11])
    sockets[0].disconnect()
    await waitFor(() => sockets.length === 2)
    assert.match(urls[1], /since=11$/)
    sockets[1].open()
    sockets[1].frame({ type: 'ready', matchId: 'demo', lastSequence: 11 })
    await waitFor(() => client.status === 'live')
    sockets[1].frame({ type: 'chat-message', eventId: 'chat-message:bad', matchId: 'demo', message: { id: 'bad' } })
    assert.deepEqual(chatEvents, ['c-1'])
    assert.equal(sockets[1].closeCount, 1)
    await waitFor(() => sockets.length === 3)
    sockets[2].open()
    sockets[2].frame({ type: 'ready', matchId: 'demo', lastSequence: 11 })
    await waitFor(() => client.status === 'live')
    sockets[2].frame({ type: 'unknown-event', eventId: 'bad-1', matchId: 'demo' })
    assert.deepEqual(notifications, ['open:demo:1:1'])
    assert.equal(sockets[2].closeCount, 1)
    assert.deepEqual(sockets[2].closedCodes, [4002])
    await waitFor(() => sockets.length === 4)
    sockets[3].open()
    listeners.get('offline')?.()
    assert.deepEqual(sockets[3].closedCodes, [1000])
    client.stop()
    assert.equal(listeners.size, 0)
  } finally {
    if (oldWindow === undefined) Reflect.deleteProperty(globalThis, 'window')
    else Object.defineProperty(globalThis, 'window', { configurable: true, value: oldWindow })
    if (oldDocument === undefined) Reflect.deleteProperty(globalThis, 'document')
    else Object.defineProperty(globalThis, 'document', { configurable: true, value: oldDocument })
  }
})

test('commentary recovery helpers detect missing commentary and merge without overwriting existing entries', () => {
  const existing = {
    1: { text: 'Original ball 1', source: 'AI' as const, createdAt: '2026-12-27T00:00:01.000Z' },
  }
  const balls = [
    delivery(1),
    delivery(2),
    delivery(3),
  ]
  assert.equal(findMissingCommentarySince(balls, existing), 1)
  assert.equal(findMissingCommentarySince([delivery(1)], existing), null)

  const recovered = [
    { ...delivery(1), commentary: { text: 'Should not overwrite', source: 'FALLBACK' as const, createdAt: '2026-12-27T00:00:02.000Z' } },
    { ...delivery(2), commentary: { text: 'Recovered ball 2', source: 'FALLBACK' as const, createdAt: '2026-12-27T00:00:03.000Z' } },
  ]
  const merged = mergeCommentaryFromBalls(existing, recovered)
  assert.equal(merged[1].text, 'Original ball 1')
  assert.equal(merged[2].text, 'Recovered ball 2')
  assert.equal(merged[3], undefined)
})

test('connected client handles match-reset frame, clears dedupe state, and accepts fresh seq 1', async () => {
  const oldWindow = globalThis.window
  const oldDocument = globalThis.document
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { protocol: 'http:', host: 'localhost:5173' }, addEventListener() {}, removeEventListener() {} } })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} } })
  try {
    const sockets: FakeSocket[] = []
    const delivered: number[] = []
    const chatIds: string[] = []
    const resetGenerations: Array<number | undefined> = []
    const client = new MatchStreamClient({
      matchId: 'demo',
      initialSequence: 10,
      initialGeneration: 1,
      source: { async history() { return [] }, async snapshot() { return { ...snapshot(10), generation: 1 } } },
      onDelivery: (event) => delivered.push(event.seq),
      onChatMessage: (event) => chatIds.push(event.message.id),
      onMatchReset: (generation) => resetGenerations.push(generation),
      onSnapshot() {},
      onStatus() {},
      socketFactory: () => { const socket = new FakeSocket(); sockets.push(socket); return socket },
      random: () => 0.5,
      isOnline: () => true,
      baseDelayMs: 5,
      maxDelayMs: 5,
    })
    client.start()
    sockets[0].open()
    sockets[0].frame({ type: 'ready', matchId: 'demo', lastSequence: 10, generation: 1 })
    await waitFor(() => client.status === 'live')
    sockets[0].frame({ type: 'chat-message', eventId: 'chat-message:c-1', matchId: 'demo', message: { id: 'c-1', matchId: 'demo', author: { id: 'u-1', name: 'Rae' }, text: 'Old match', createdAt: '2026-12-30T00:00:00.000Z' } })
    assert.deepEqual(chatIds, ['c-1'])

    sockets[0].frame({ type: 'match-reset', matchId: 'demo', lastSequence: 0, generation: 2 })
    assert.deepEqual(resetGenerations, [2])
    assert.equal(client.lastContiguousSequence, 0)

    sockets[0].frame(delivery(1))
    assert.deepEqual(delivered, [1])
    sockets[0].frame({ type: 'chat-message', eventId: 'chat-message:c-1', matchId: 'demo', message: { id: 'c-1', matchId: 'demo', author: { id: 'u-1', name: 'Rae' }, text: 'New match', createdAt: '2026-12-30T00:01:00.000Z' } })
    assert.deepEqual(chatIds, ['c-1', 'c-1'])
    client.stop()
  } finally {
    if (oldWindow === undefined) Reflect.deleteProperty(globalThis, 'window')
    else Object.defineProperty(globalThis, 'window', { configurable: true, value: oldWindow })
    if (oldDocument === undefined) Reflect.deleteProperty(globalThis, 'document')
    else Object.defineProperty(globalThis, 'document', { configurable: true, value: oldDocument })
  }
})

test('client reconnecting offline across a demo reset detects lower sequence / new generation and recovers', async () => {
  const oldWindow = globalThis.window
  const oldDocument = globalThis.document
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { protocol: 'http:', host: 'localhost:5173' }, addEventListener() {}, removeEventListener() {} } })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} } })
  try {
    const sockets: FakeSocket[] = []
    const urls: string[] = []
    const delivered: number[] = []
    const resetGenerations: Array<number | undefined> = []
    let currentSnapshot: ScorecardResponse = { ...snapshot(25), generation: 1 }
    const client = new MatchStreamClient({
      matchId: 'demo',
      initialSequence: 25,
      initialGeneration: 1,
      source: { async history() { return [] }, async snapshot() { return currentSnapshot } },
      onDelivery: (event) => delivered.push(event.seq),
      onMatchReset: (generation) => resetGenerations.push(generation),
      onSnapshot() {},
      onStatus() {},
      socketFactory: (url) => { urls.push(url); const socket = new FakeSocket(); sockets.push(socket); return socket },
      random: () => 0.5,
      isOnline: () => true,
      baseDelayMs: 5,
      maxDelayMs: 5,
    })
    client.start()
    sockets[0].open()
    sockets[0].frame({ type: 'ready', matchId: 'demo', lastSequence: 25, generation: 1 })
    await waitFor(() => client.status === 'live')

    // Match resets while client is disconnected; new match is on seq 2, generation 2
    sockets[0].disconnect()
    currentSnapshot = { ...snapshot(2), generation: 2 }
    await waitFor(() => sockets.length === 2)
    assert.match(urls[1], /since=25$/)

    // Server rejects stale cursor before ready frame (HTTP 400 INVALID_SEQUENCE -> early close)
    sockets[1].disconnect()
    await waitFor(() => resetGenerations.length === 1 && sockets.length === 3)
    assert.deepEqual(resetGenerations, [2])
    assert.match(urls[2], /since=2$/)
    sockets[2].open()
    sockets[2].frame({ type: 'ready', matchId: 'demo', lastSequence: 2, generation: 2 })
    await waitFor(() => client.status === 'live')
    sockets[2].frame(delivery(3))
    assert.deepEqual(delivered, [3])
    client.stop()
  } finally {
    if (oldWindow === undefined) Reflect.deleteProperty(globalThis, 'window')
    else Object.defineProperty(globalThis, 'window', { configurable: true, value: oldWindow })
    if (oldDocument === undefined) Reflect.deleteProperty(globalThis, 'document')
    else Object.defineProperty(globalThis, 'document', { configurable: true, value: oldDocument })
  }
})

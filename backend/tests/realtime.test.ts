import assert from 'node:assert/strict'
import { test } from 'node:test'
import WebSocket from 'ws'
import type { BallDelivery, BallStreamEvent, MatchSummary, ScorecardResponse } from '../../shared/match-contract.js'
import { buildApp } from '../src/app.js'
import type { AppConfig } from '../src/config.js'
import { createMatchService } from '../src/modules/matches/match.service.js'
import { RealtimeHub, type ReplaySource } from '../src/modules/realtime/realtime-hub.js'
import { createMultiInstanceBridge, type PubSubClient } from '../src/modules/realtime/pubsub-bridge.js'

const config: AppConfig = {
  NODE_ENV: 'test', DATABASE_URL: 'postgresql://test:test@localhost/test',
  JWT_SECRET: 'this-is-a-test-secret-with-more-than-thirty-two-bytes', HOST: '127.0.0.1', PORT: 3001,
  CORS_ORIGIN: 'http://127.0.0.1:5173', TRUST_PROXY: false, SIMULATOR_INTERVAL_MS: 3000, SIMULATOR_LEASE_MS: 10000, DEMO_RESET_PAUSE_MS: 15_000,
  MODERATION_PROVIDER: 'unconfigured', MODERATION_BASE_URL: 'https://api.openai.com/v1', MODERATION_MODEL: 'omni-moderation-latest', MODERATION_TIMEOUT_MS: 4_000,
  AI_PROVIDER: 'unconfigured', AI_BASE_URL: 'https://api.openai.com/v1', AI_MODEL: 'gpt-4o-mini', AI_TIMEOUT_MS: 4_000,
}
const waitFor = async (condition: () => boolean, timeout = 1_000) => {
  const started = Date.now()
  while (!condition()) { if (Date.now() - started > timeout) throw new Error('Timed out waiting for WebSocket frame.'); await new Promise((resolve) => setTimeout(resolve, 2)) }
}

function ball(matchId: string, seq: number): BallStreamEvent {
  const delivery: BallDelivery = { seq, innings: 1, over: 1, ball: seq, batterId: 'bat-1', bowlerId: 'bowl-1', batterRuns: 1, extraRuns: 0, totalRuns: 1, extras: null, wickets: null, deliveryType: 'legal', legal: true, timestamp: '2026-12-28T00:00:00.000Z', metadata: null }
  return { ...delivery, type: 'ball', matchId, currentInnings: 1, maxOvers: 5 }
}

function makeFixture(options: { initial?: BallStreamEvent[]; latest?: () => Promise<number>; page?: (after: number, through: number) => BallStreamEvent[] } = {}) {
  const matchesById = new Map<string, MatchSummary>(['demo', 'other'].map((id) => [id, { id, status: 'live', isDemo: id === 'demo', teams: [{ id: `${id}-a`, name: 'Side A' }, { id: `${id}-b`, name: 'Side B' }] }]))
  const history = options.initial ?? []
  const scorecard: ScorecardResponse = { matchId: 'demo', maxOvers: 5, currentInnings: 1, lastSequence: history.at(-1)?.seq ?? 0, innings: [] }
  const matchService = createMatchService({
    async listMatches() { return [...matchesById.values()] },
    async getMatch(id) { const match = matchesById.get(id); return match ? { ...match, title: id, currentInnings: 1, createdAt: '2026-12-28T00:00:00.000Z', updatedAt: '2026-12-28T00:00:00.000Z', deliveryCount: history.length, lastSequence: history.at(-1)?.seq ?? 0 } : null },
    async matchExists(id) { return matchesById.has(id) },
    async listBallsAfter(id, since) { return history.filter((event) => event.matchId === id && event.seq > since) },
    async listBallPage(id, since, through, limit) { return history.filter((event) => event.matchId === id && event.seq > since && event.seq <= through).slice(0, limit) },
    async getScorecard(id) { return id === 'demo' ? scorecard : { ...scorecard, matchId: id } },
  })
  const source: ReplaySource = {
    async latestSequence(id) { return options.latest ? options.latest() : Math.max(0, ...history.filter((event) => event.matchId === id).map((event) => event.seq)) },
    async listStreamAfter(id, since, through) { return options.page ? options.page(since, through) : history.filter((event) => event.matchId === id && event.seq > since && event.seq <= through) },
  }
  const hub = new RealtimeHub({ heartbeatMs: 60_000 })
  const app = buildApp(config, { matches: matchService, auth: { async signup() { throw new Error('unused') }, async login() { throw new Error('unused') }, async findById() { return null } }, checkDatabase: async () => undefined, realtime: hub, replaySource: source })
  return { app, hub, history }
}

function listen(socket: { on: (event: 'message', listener: (data: unknown) => void) => void }) {
  const frames: Array<Record<string, unknown>> = []
  const waiters: Array<() => void> = []
  socket.on('message', (data) => { frames.push(JSON.parse(String(data)) as Record<string, unknown>); for (const resolve of waiters.splice(0)) resolve() })
  return {
    frames,
    async ready() { await waitFor(() => frames.some((frame) => frame.type === 'ready')) },
    async count(size: number) { await waitFor(() => frames.filter((frame) => frame.type === 'ball').length >= size) },
  }
}

async function connect(app: ReturnType<typeof buildApp>, path: string) {
  let address = app.server.address()
  if (!address || typeof address === 'string') {
    await app.listen({ host: '127.0.0.1', port: 0 })
    address = app.server.address()
  }
  if (!address || typeof address === 'string') throw new Error('Test server did not bind a TCP port.')
  const socket = new WebSocket(`ws://127.0.0.1:${address.port}${path}`)
  const received = listen(socket)
  await new Promise<void>((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject) })
  return { socket, received }
}

test('WebSocket validates match and sequence before upgrade; valid anonymous fan is accepted', async () => {
  const { app, hub } = makeFixture()
  await app.ready()
  assert.equal((await app.inject('/ws?matchId=unknown&since=0')).statusCode, 404)
  assert.equal((await app.inject('/ws?matchId=demo&since=-1')).statusCode, 400)
  assert.equal((await app.inject('/ws?matchId=demo&since=1')).statusCode, 400)
  const { socket, received } = await connect(app, '/ws?matchId=demo&since=0')
  await received.ready()
  assert.equal(hub.connectedCount, 1)
  socket.close(1000, 'test done')
  await waitFor(() => hub.connectedCount === 0)
  hub.close()
  await app.close()
})

test('replay is strictly ascending and live fan-out reaches all match clients only', async () => {
  const initial = [ball('demo', 1), ball('demo', 2)]
  const { app, hub, history } = makeFixture({ initial })
  await app.ready()
  const { socket: firstSocket, received: first } = await connect(app, '/ws?matchId=demo&since=0')
  const { socket: secondSocket, received: second } = await connect(app, '/ws?matchId=demo&since=1')
  const { socket: otherSocket, received: other } = await connect(app, '/ws?matchId=other&since=0')
  await Promise.all([first.ready(), second.ready(), other.ready()])
  assert.deepEqual(first.frames.filter((frame) => frame.type === 'ball').map((frame) => frame.seq), [1, 2])
  assert.deepEqual(second.frames.filter((frame) => frame.type === 'ball').map((frame) => frame.seq), [2])
  history.push(ball('demo', 3))
  assert.equal(hub.publish(ball('demo', 3)), 2)
  await Promise.all([first.count(3), second.count(2)])
  assert.deepEqual(first.frames.filter((frame) => frame.type === 'ball').map((frame) => frame.seq), [1, 2, 3])
  assert.deepEqual(second.frames.filter((frame) => frame.type === 'ball').map((frame) => frame.seq), [2, 3])
  assert.equal(other.frames.filter((frame) => frame.type === 'ball').length, 0)
  firstSocket.close(); secondSocket.close(); otherSocket.close()
  await waitFor(() => hub.connectedCount === 0)
  hub.close(); await app.close()
})

test('replay/live race buffers in order and removes events duplicated by replay', async () => {
  let releaseHighWater: ((seq: number) => void) | undefined
  let enteredHighWater: (() => void) | undefined
  const highWaterStarted = new Promise<void>((resolve) => { enteredHighWater = resolve })
  const history: BallStreamEvent[] = []
  const { app, hub } = makeFixture({
    latest: () => new Promise<number>((resolve) => { releaseHighWater = resolve; enteredHighWater?.() }),
    page: (after, through) => history.filter((event) => event.seq > after && event.seq <= through),
  })
  await app.ready()
  const { socket, received } = await connect(app, '/ws?matchId=demo&since=0')
  await highWaterStarted
  history.push(ball('demo', 1), ball('demo', 2))
  hub.publish(history[0])
  hub.publish(history[1])
  releaseHighWater?.(1)
  await received.ready()
  assert.deepEqual(received.frames.filter((frame) => frame.type === 'ball').map((frame) => frame.seq), [1, 2])
  assert.equal(received.frames.at(-1)?.type, 'ready')
  socket.close(); await waitFor(() => hub.connectedCount === 0)
  hub.close(); await app.close()
})

test('a slow or out-of-order live client is disconnected so it can recover from persisted history', async () => {
  const { app, hub, history } = makeFixture()
  await app.ready()
  const { socket, received } = await connect(app, '/ws?matchId=demo&since=0')
  await received.ready()
  history.push(ball('demo', 2))
  hub.publish(history[0])
  await waitFor(() => hub.connectedCount === 0)
  assert.ok(received.frames.every((frame) => frame.type !== 'ball'))
  hub.close(); await app.close()
})

test('prediction notifications fan out without consuming ball sequence numbers', async () => {
  const { app, hub } = makeFixture()
  await app.ready()
  const { socket, received } = await connect(app, '/ws?matchId=demo&since=0')
  await received.ready()
  assert.equal(hub.publish({ type: 'prediction-window-locked', eventId: 'prediction-window-locked:demo:1:1', matchId: 'demo', innings: 1, over: 1, status: 'LOCKED' }), 1)
  assert.equal(hub.publish(ball('demo', 1)), 1)
  await waitFor(() => received.frames.filter((frame) => frame.type === 'ball').length === 1)
  assert.deepEqual(received.frames.filter((frame) => frame.type === 'ball').map((frame) => frame.seq), [1])
  assert.equal(received.frames.some((frame) => frame.type === 'prediction-window-locked'), true)
  socket.close(); await waitFor(() => hub.connectedCount === 0)
  hub.close(); await app.close()
})

test('chat messages fan out only to same-match clients without consuming ball sequence numbers', async () => {
  const { app, hub } = makeFixture()
  await app.ready()
  const { socket: demoSocket, received: demo } = await connect(app, '/ws?matchId=demo&since=0')
  const { socket: otherSocket, received: other } = await connect(app, '/ws?matchId=other&since=0')
  await Promise.all([demo.ready(), other.ready()])
  const chatEvent = {
    type: 'chat-message' as const,
    eventId: 'chat-message:msg-1',
    matchId: 'demo',
    message: { id: 'msg-1', matchId: 'demo', author: { id: 'u-1', name: 'Rae' }, text: 'Huge six!', createdAt: '2026-12-29T00:00:00.000Z' },
  }
  assert.equal(hub.publish(chatEvent), 1)
  assert.equal(hub.publish(ball('demo', 1)), 1)
  await waitFor(() => demo.frames.filter((frame) => frame.type === 'ball').length === 1)
  assert.equal(demo.frames.some((frame) => frame.type === 'chat-message' && frame.eventId === 'chat-message:msg-1'), true)
  assert.equal(other.frames.some((frame) => frame.type === 'chat-message'), false)
  assert.deepEqual(demo.frames.filter((frame) => frame.type === 'ball').map((frame) => frame.seq), [1])
  demoSocket.close(); otherSocket.close()
  await waitFor(() => hub.connectedCount === 0)
  hub.close(); await app.close()
})

test('ball commentary events fan out only to same-match clients without consuming ball sequence numbers', async () => {
  const { app, hub } = makeFixture()
  await app.ready()
  const { socket: demoSocket, received: demo } = await connect(app, '/ws?matchId=demo&since=0')
  const { socket: otherSocket, received: other } = await connect(app, '/ws?matchId=other&since=0')
  await Promise.all([demo.ready(), other.ready()])
  const commentaryEvent = {
    type: 'ball-commentary' as const,
    eventId: 'ball-commentary:demo:1',
    matchId: 'demo',
    seq: 1,
    commentary: { text: '1.1.1 Bowler to Batter, 1 run. 1/0.', source: 'FALLBACK' as const, createdAt: '2026-12-29T00:00:00.000Z' },
  }
  assert.equal(hub.publish(commentaryEvent), 1)
  assert.equal(hub.publish(ball('demo', 1)), 1)
  await waitFor(() => demo.frames.filter((frame) => frame.type === 'ball').length === 1)
  assert.equal(demo.frames.some((frame) => frame.type === 'ball-commentary' && frame.seq === 1), true)
  assert.equal(other.frames.some((frame) => frame.type === 'ball-commentary'), false)
  assert.deepEqual(demo.frames.filter((frame) => frame.type === 'ball').map((frame) => frame.seq), [1])
  demoSocket.close(); otherSocket.close()
  await waitFor(() => hub.connectedCount === 0)
  hub.close(); await app.close()
})

test('interleaved ball, prediction, chat and commentary events preserve strict ball sequence ordering', async () => {
  const { app, hub, history } = makeFixture()
  await app.ready()
  const { socket, received } = await connect(app, '/ws?matchId=demo&since=0')
  await received.ready()
  history.push(ball('demo', 1), ball('demo', 2))
  assert.equal(hub.publish({ type: 'prediction-window-open', eventId: 'open:demo:1:1', matchId: 'demo', innings: 1, over: 1, status: 'OPEN' }), 1)
  assert.equal(hub.publish(history[0]), 1)
  assert.equal(hub.publish({ type: 'chat-message', eventId: 'chat-message:m1', matchId: 'demo', message: { id: 'm1', matchId: 'demo', author: { id: 'u1', name: 'Rae' }, text: 'Go!', createdAt: '2026-12-27T00:00:00.000Z' } }), 1)
  assert.equal(hub.publish({ type: 'ball-commentary', eventId: 'ball-commentary:demo:1', matchId: 'demo', seq: 1, commentary: { text: 'Single.', source: 'FALLBACK', createdAt: '2026-12-27T00:00:00.000Z' } }), 1)
  assert.equal(hub.publish(history[1]), 1)
  await waitFor(() => received.frames.filter((frame) => frame.type === 'ball').length === 2)
  assert.deepEqual(received.frames.filter((frame) => frame.type === 'ball').map((frame) => frame.seq), [1, 2])
  assert.equal(received.frames.filter((frame) => frame.type !== 'ball' && frame.type !== 'ready').length, 3)
  socket.close()
  await waitFor(() => hub.connectedCount === 0)
  hub.close(); await app.close()
})

test('publishReset broadcasts only to same-match clients, resets sequence cursor, and accepts fresh ball seq 1', async () => {
  const { app, hub, history } = makeFixture({ initial: [ball('demo', 1), ball('demo', 2)] })
  await app.ready()
  const { socket: demoSocket, received: demo } = await connect(app, '/ws?matchId=demo&since=0')
  const { socket: otherSocket, received: other } = await connect(app, '/ws?matchId=other&since=0')
  await Promise.all([demo.ready(), other.ready()])
  assert.deepEqual(demo.frames.filter((frame) => frame.type === 'ball').map((frame) => frame.seq), [1, 2])
  assert.equal(hub.publishReset('demo', 2), 1)
  await waitFor(() => demo.frames.some((frame) => frame.type === 'match-reset'))
  const resetFrame = demo.frames.find((frame) => frame.type === 'match-reset')
  assert.deepEqual(resetFrame, { type: 'match-reset', matchId: 'demo', lastSequence: 0, generation: 2 })
  assert.equal(other.frames.some((frame) => frame.type === 'match-reset'), false)
  history.length = 0
  history.push(ball('demo', 1))
  assert.equal(hub.publish(history[0]), 1)
  await waitFor(() => demo.frames.filter((frame) => frame.type === 'ball').length === 3)
  assert.deepEqual(demo.frames.filter((frame) => frame.type === 'ball').map((frame) => frame.seq), [1, 2, 1])
  assert.equal(hub.connectedCount, 2)
  demoSocket.close(); otherSocket.close()
  await waitFor(() => hub.connectedCount === 0)
  hub.close(); await app.close()
})

test('multi-instance pubsub bridge fans out events and resets across nodes without self-echo', async () => {
  const listeners = new Map<string, Set<(msg: string) => void>>()
  const makeBusClient = (): PubSubClient => ({
    async publish(channel, message) {
      for (const listener of listeners.get(channel) ?? []) listener(message)
    },
    async subscribe(channel, listener) {
      const set = listeners.get(channel) ?? new Set()
      set.add(listener)
      listeners.set(channel, set)
    },
    async unsubscribe(channel) { listeners.delete(channel) },
  })

  const receivedA: string[] = []
  const receivedB: string[] = []
  const resetsB: Array<{ matchId: string; generation: number }> = []
  const bridgeA = createMultiInstanceBridge(
    { publish(event) { receivedA.push(event.type === 'ball' ? `ball:${event.seq}` : event.eventId); return 1 }, publishReset() { return 1 } },
    makeBusClient(),
    { instanceId: 'node-a' },
  )
  const bridgeB = createMultiInstanceBridge(
    { publish(event) { receivedB.push(event.type === 'ball' ? `ball:${event.seq}` : event.eventId); return 1 }, publishReset(matchId, generation) { resetsB.push({ matchId, generation }); return 1 } },
    makeBusClient(),
    { instanceId: 'node-b' },
  )
  await bridgeA.start()
  await bridgeB.start()

  assert.equal(bridgeA.publish(ball('demo', 1)), 1)
  bridgeA.publishReset('demo', 2)
  assert.deepEqual(receivedA, ['ball:1'])
  assert.deepEqual(receivedB, ['ball:1'])
  assert.deepEqual(resetsB, [{ matchId: 'demo', generation: 2 }])

  await bridgeA.stop()
  await bridgeB.stop()
})

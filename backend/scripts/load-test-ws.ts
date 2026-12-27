import { performance } from 'node:perf_hooks'
import WebSocket from 'ws'
import type { BallDelivery, BallStreamEvent, MatchSummary, ScorecardResponse } from '../../shared/match-contract.js'
import { buildApp } from '../src/app.js'
import type { AppConfig } from '../src/config.js'
import { createMatchService } from '../src/modules/matches/match.service.js'
import { RealtimeHub, type ReplaySource } from '../src/modules/realtime/realtime-hub.js'

function parseArg(name: string, fallback: number): number {
  const index = process.argv.indexOf(`--${name}`)
  if (index === -1 || index + 1 >= process.argv.length) return fallback
  const value = Number(process.argv[index + 1])
  if (!Number.isFinite(value) || value < 0) throw new Error(`Invalid value for --${name}: ${process.argv[index + 1]}`)
  return Math.floor(value)
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return Number(sorted[idx].toFixed(2))
}

function makeBall(matchId: string, seq: number): BallStreamEvent {
  const delivery: BallDelivery = {
    seq, innings: 1, over: Math.floor((seq - 1) / 6) + 1, ball: ((seq - 1) % 6) + 1,
    batterId: 'demo-a-01', bowlerId: 'demo-b-01', batterRuns: seq % 4, extraRuns: 0, totalRuns: seq % 4,
    extras: null, wickets: null, deliveryType: 'legal', legal: true, timestamp: new Date().toISOString(), metadata: null,
  }
  return { ...delivery, type: 'ball', matchId, currentInnings: 1, maxOvers: 20 }
}

async function run() {
  const clientsCount = parseArg('clients', 50)
  const ballsCount = parseArg('balls', 10)
  const disconnectPct = Math.min(50, parseArg('disconnect-pct', 20))
  const batchSize = Math.max(1, parseArg('batch', 50))
  const matchId = 'demo'

  const history: BallStreamEvent[] = [makeBall(matchId, 1)]
  const demo: MatchSummary = {
    id: matchId, status: 'live', isDemo: true, statusText: 'LIVE',
    teams: [{ id: 'a', name: 'Northshore XI' }, { id: 'b', name: 'Riverside XI' }],
  }
  const scorecard: ScorecardResponse = { matchId, maxOvers: 20, currentInnings: 1, lastSequence: 1, innings: [] }
  const matches = createMatchService({
    async listMatches() { return [demo] },
    async getMatch(id) { return id === matchId ? { ...demo, title: 'Load test demo', currentInnings: 1, createdAt: '2026-12-27T00:00:00.000Z', updatedAt: '2026-12-27T00:00:00.000Z', deliveryCount: history.length, lastSequence: history.at(-1)?.seq ?? 0 } : null },
    async matchExists(id) { return id === matchId },
    async listBallsAfter(id, since) { return id === matchId ? history.filter((item) => item.seq > since) : [] },
    async listBallPage(id, since, through, limit) { return id === matchId ? history.filter((item) => item.seq > since && item.seq <= through).slice(0, limit) : [] },
    async getScorecard(id) { return id === matchId ? scorecard : null },
  })
  const replaySource: ReplaySource = {
    async latestSequence(id) { return id === matchId ? (history.at(-1)?.seq ?? 0) : 0 },
    async listStreamAfter(id, since, through, limit) { return id === matchId ? history.filter((item) => item.seq > since && item.seq <= through).slice(0, limit) : [] },
  }
  const config: AppConfig = {
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://test:test@127.0.0.1:5432/test',
    JWT_SECRET: 'load-test-secret-that-is-at-least-thirty-two-characters',
    HOST: '127.0.0.1',
    PORT: 0,
    CORS_ORIGIN: 'http://127.0.0.1:5173',
    TRUST_PROXY: false,
    SIMULATOR_INTERVAL_MS: 3_000,
    SIMULATOR_LEASE_MS: 10_000,
    DEMO_RESET_PAUSE_MS: 15_000,
    MODERATION_PROVIDER: 'unconfigured',
    MODERATION_BASE_URL: 'https://api.openai.com/v1',
    MODERATION_MODEL: 'omni-moderation-latest',
    MODERATION_TIMEOUT_MS: 4_000,
    AI_PROVIDER: 'unconfigured',
    AI_BASE_URL: 'https://api.openai.com/v1',
    AI_MODEL: 'gpt-4o-mini',
    AI_TIMEOUT_MS: 4_000,
  }
  const hub = new RealtimeHub({
    maxConnections: Math.max(5_000, clientsCount + 100),
    maxConnectionsPerMatch: Math.max(2_000, clientsCount + 100),
    heartbeatMs: 60_000,
  })
  const app = buildApp(config, {
    matches,
    auth: { async signup() { throw new Error('unused') }, async login() { throw new Error('unused') }, async findById() { return null } },
    checkDatabase: async () => undefined,
    realtime: hub,
    replaySource,
  })

  await app.listen({ host: '127.0.0.1', port: 0 })
  const address = app.server.address()
  if (!address || typeof address === 'string') throw new Error('Failed to bind ephemeral port.')
  const wsBase = `ws://127.0.0.1:${address.port}/ws?matchId=${matchId}`

  interface FanState {
    id: number
    socket: WebSocket
    lastSeq: number
    seen: Set<number>
    duplicates: number
    gaps: number
    errors: number
    reconnected: boolean
    readyResolve?: () => void
  }

  const sentAtBySeq = new Map<number, number>()
  const latenciesMs: number[] = []
  let totalFramesReceived = 0
  const fans: FanState[] = []

  const openFan = (fan: FanState, since: number) => new Promise<void>((resolve, reject) => {
    const socket = new WebSocket(`${wsBase}&since=${since}`)
    fan.socket = socket
    fan.readyResolve = resolve
    socket.on('message', (data) => {
      const frame = JSON.parse(String(data)) as { type: string; seq?: number }
      if (frame.type === 'ball' && typeof frame.seq === 'number') {
        totalFramesReceived += 1
        const sentAt = sentAtBySeq.get(frame.seq)
        if (sentAt !== undefined) latenciesMs.push(performance.now() - sentAt)
        if (fan.seen.has(frame.seq)) {
          fan.duplicates += 1
          return
        }
        if (frame.seq !== fan.lastSeq + 1) fan.gaps += 1
        fan.seen.add(frame.seq)
        fan.lastSeq = Math.max(fan.lastSeq, frame.seq)
      } else if (frame.type === 'ready') {
        const done = fan.readyResolve
        fan.readyResolve = undefined
        done?.()
      }
    })
    socket.on('error', (error) => { fan.errors += 1; reject(new Error(`Fan ${fan.id} socket error: ${error.message}`)) })
  })

  const cpuStart = process.cpuUsage()
  const connectStarted = performance.now()
  let connectFailures = 0
  for (let offset = 0; offset < clientsCount; offset += batchSize) {
    const sliceCount = Math.min(batchSize, clientsCount - offset)
    const results = await Promise.allSettled(Array.from({ length: sliceCount }, async (_, localIndex) => {
      const fan: FanState = { id: offset + localIndex, socket: undefined as unknown as WebSocket, lastSeq: 0, seen: new Set(), duplicates: 0, gaps: 0, errors: 0, reconnected: false }
      fans.push(fan)
      await openFan(fan, 0)
    }))
    connectFailures += results.filter((result) => result.status === 'rejected').length
  }
  const connectDurationMs = performance.now() - connectStarted

  const disconnectCount = Math.floor((clientsCount * disconnectPct) / 100)
  const disconnectAtBall = Math.max(2, Math.floor(ballsCount / 2))
  const broadcastStarted = performance.now()
  for (let i = 0; i < ballsCount; i += 1) {
    const seq = history.length + 1
    const event = makeBall(matchId, seq)
    history.push(event)
    sentAtBySeq.set(seq, performance.now())
    hub.publish(event)
    await new Promise((resolve) => setTimeout(resolve, 25))
    if (seq === disconnectAtBall && disconnectCount > 0) {
      for (let idx = 0; idx < disconnectCount; idx += 1) {
        fans[idx].socket.close(1001, 'simulated drop')
        fans[idx].reconnected = true
      }
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }

  // Reconnect dropped fans from their last contiguous sequence
  const reconnectStarted = performance.now()
  await Promise.all(fans.filter((fan) => fan.reconnected).map((fan) => openFan(fan, fan.lastSeq)))
  const reconnectDurationMs = performance.now() - reconnectStarted

  const targetSeq = history.length
  const waitDeadline = Date.now() + 5_000
  while (fans.some((fan) => fan.lastSeq < targetSeq) && Date.now() < waitDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  const totalBroadcastMs = performance.now() - broadcastStarted
  const cpuDiff = process.cpuUsage(cpuStart)
  const memory = process.memoryUsage()

  latenciesMs.sort((a, b) => a - b)
  const totalDuplicates = fans.reduce((sum, fan) => sum + fan.duplicates, 0)
  const totalGaps = fans.reduce((sum, fan) => sum + fan.gaps, 0)
  const totalErrors = fans.reduce((sum, fan) => sum + fan.errors, 0)
  const incompleteClients = fans.filter((fan) => fan.lastSeq !== targetSeq).length

  const report = {
    clients: clientsCount,
    batchSize,
    connectFailures,
    ballsPublished: ballsCount,
    reconnectedClients: disconnectCount,
    connectDurationMs: Number(connectDurationMs.toFixed(1)),
    reconnectDurationMs: Number(reconnectDurationMs.toFixed(1)),
    totalFramesReceived,
    throughputFramesPerSec: Number(((totalFramesReceived / Math.max(1, totalBroadcastMs)) * 1000).toFixed(1)),
    latencyMs: {
      p50: percentile(latenciesMs, 50),
      p95: percentile(latenciesMs, 95),
      p99: percentile(latenciesMs, 99),
      max: Number((latenciesMs.at(-1) ?? 0).toFixed(2)),
    },
    integrity: {
      incompleteClients,
      totalGaps,
      totalDuplicates,
      totalErrors,
    },
    resources: {
      cpuUserMs: Number((cpuDiff.user / 1000).toFixed(1)),
      cpuSystemMs: Number((cpuDiff.system / 1000).toFixed(1)),
      rssMb: Number((memory.rss / (1024 * 1024)).toFixed(1)),
      heapUsedMb: Number((memory.heapUsed / (1024 * 1024)).toFixed(1)),
    },
  }

  for (const fan of fans) fan.socket?.close(1000, 'done')
  hub.close()
  await app.close()
  console.log(JSON.stringify(report, null, 2))
  if (connectFailures > 0 || incompleteClients > 0 || totalGaps > 0 || totalErrors > 0) {
    process.exitCode = 1
  }
}

await run()

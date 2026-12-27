import type WebSocket from 'ws'
import type { BallCommentaryEvent, BallStreamEvent, ChatRealtimeEvent, MatchResetEvent, PredictionRealtimeEvent, StreamReadyEvent } from '../../../../shared/match-contract.js'

export interface ReplaySource {
  latestSequence(matchId: string): Promise<number>
  listStreamAfter(matchId: string, since: number, through: number, limit: number): Promise<BallStreamEvent[]>
}

interface Client {
  socket: WebSocket
  matchId: string
  replaying: boolean
  lastQueuedSequence: number
  pendingLive: Map<number, BallStreamEvent>
  sendQueue: string[]
  sending: boolean
  alive: boolean
  closed: boolean
  drainWaiters: Array<() => void>
}

export interface RealtimeHubOptions {
  maxConnections: number
  maxConnectionsPerMatch: number
  maxBufferedEvents: number
  maxMessageBytes: number
  heartbeatMs: number
  onReplay?: (details: { matchId: string; since: number; through: number; eventCount: number; durationMs: number }) => void
  onGap?: (details: { matchId: string; expected: number; received: number }) => void
  onClose?: (details: { matchId: string; code: number }) => void
}

const defaults: RealtimeHubOptions = { maxConnections: 5_000, maxConnectionsPerMatch: 2_000, maxBufferedEvents: 128, maxMessageBytes: 64 * 1024, heartbeatMs: 30_000 }

export class RealtimeHub {
  private readonly clientsByMatch = new Map<string, Set<Client>>()
  private readonly options: RealtimeHubOptions
  private readonly heartbeat: ReturnType<typeof setInterval>
  private connectionCount = 0

  constructor(options: Partial<RealtimeHubOptions> = {}) {
    this.options = { ...defaults, ...options }
    this.heartbeat = setInterval(() => this.checkConnections(), this.options.heartbeatMs)
    this.heartbeat.unref?.()
  }

  get connectedCount() { return this.connectionCount }

  async subscribe(socket: WebSocket, matchId: string, since: number, source: ReplaySource): Promise<void> {
    const matchClients = this.clientsByMatch.get(matchId)
    if (this.connectionCount >= this.options.maxConnections || (matchClients?.size ?? 0) >= this.options.maxConnectionsPerMatch) {
      socket.close(1013, 'Match has reached its connection limit.')
      return
    }
    const client: Client = { socket, matchId, replaying: true, lastQueuedSequence: since, pendingLive: new Map(), sendQueue: [], sending: false, alive: true, closed: false, drainWaiters: [] }
    const clients = matchClients ?? new Set<Client>()
    clients.add(client)
    this.clientsByMatch.set(matchId, clients)
    this.connectionCount += 1
    socket.on('pong', () => { client.alive = true })
    socket.on('close', (code) => { this.remove(client, code) })
    socket.on('error', () => { this.remove(client, 1011) })
    socket.on('message', () => { if (!client.closed) socket.close(1008, 'This stream is read-only.') })

    const replayStartedAt = Date.now()
    try {
      const highWater = await source.latestSequence(matchId)
      if (since > highWater) {
        socket.close(1008, 'since is beyond the latest match sequence.')
        this.remove(client, 1008)
        return
      }
      let replayCursor = since
      let eventCount = 0
      while (replayCursor < highWater && !client.closed) {
        const page = await source.listStreamAfter(matchId, replayCursor, highWater, 100)
        if (page.length === 0) throw new Error(`Persisted replay gap after sequence ${replayCursor}.`)
        for (const event of page) {
          if (event.seq <= replayCursor) continue
          if (event.seq !== replayCursor + 1) throw new Error(`Persisted replay gap: expected ${replayCursor + 1}, received ${event.seq}.`)
          if (!this.enqueue(client, event)) return
          replayCursor = event.seq
          eventCount += 1
        }
        await this.waitForDrain(client)
      }
      if (client.closed) return
      if (replayCursor !== highWater) throw new Error(`Replay ended at ${replayCursor}, expected ${highWater}.`)

      while (client.pendingLive.size > 0 && !client.closed) {
        const pending = [...client.pendingLive.values()].sort((a, b) => a.seq - b.seq)
        client.pendingLive.clear()
        for (const event of pending) {
          if (event.seq <= client.lastQueuedSequence) continue
          if (event.seq !== client.lastQueuedSequence + 1) {
            this.options.onGap?.({ matchId, expected: client.lastQueuedSequence + 1, received: event.seq })
            socket.close(1013, 'A live event gap was detected; reconnect to replay.')
            this.remove(client, 1013)
            return
          }
          if (!this.enqueue(client, event)) return
          eventCount += 1
        }
        await this.waitForDrain(client)
      }
      if (client.closed) return
      this.enqueueControl(client, { type: 'ready', matchId, lastSequence: client.lastQueuedSequence })
      client.replaying = false
      this.options.onReplay?.({ matchId, since, through: client.lastQueuedSequence, eventCount, durationMs: Date.now() - replayStartedAt })
    } catch {
      socket.close(1011, 'Persisted match replay failed; reconnect to retry.')
      this.remove(client, 1011)
    }
  }

  publish(event: BallStreamEvent | PredictionRealtimeEvent | ChatRealtimeEvent | BallCommentaryEvent): number {
    if (event.type !== 'ball') return this.publishNotification(event)
    const clients = this.clientsByMatch.get(event.matchId)
    if (!clients?.size) return 0
    const serialized = JSON.stringify(event)
    const byteLength = Buffer.byteLength(serialized, 'utf8')
    let queued = 0
    for (const client of [...clients]) {
      if (client.closed || event.seq <= client.lastQueuedSequence) continue
      if (client.replaying) {
        if (!client.pendingLive.has(event.seq) && client.pendingLive.size >= this.options.maxBufferedEvents) {
          client.socket.close(1013, 'Replay fell behind the live stream; reconnect to resume.')
          this.remove(client, 1013)
        } else client.pendingLive.set(event.seq, event)
        queued += 1
        continue
      }
      if (event.seq !== client.lastQueuedSequence + 1) {
        this.options.onGap?.({ matchId: event.matchId, expected: client.lastQueuedSequence + 1, received: event.seq })
        client.socket.close(1013, 'A live event gap was detected; reconnect to replay.')
        this.remove(client, 1013)
        continue
      }
      if (this.enqueueSerialized(client, serialized, event.seq, byteLength)) queued += 1
    }
    return queued
  }

  private publishNotification(event: PredictionRealtimeEvent | ChatRealtimeEvent | BallCommentaryEvent): number {
    const clients = this.clientsByMatch.get(event.matchId)
    if (!clients?.size) return 0
    const serialized = JSON.stringify(event)
    const byteLength = Buffer.byteLength(serialized, 'utf8')
    let queued = 0
    for (const client of [...clients]) {
      if (!client.closed && this.enqueueSerialized(client, serialized, undefined, byteLength)) queued += 1
    }
    return queued
  }

  publishReset(matchId: string, generation: number): number {
    const clients = this.clientsByMatch.get(matchId)
    if (!clients?.size) return 0
    const frame: MatchResetEvent = { type: 'match-reset', matchId, lastSequence: 0, generation }
    const serialized = JSON.stringify(frame)
    const byteLength = Buffer.byteLength(serialized, 'utf8')
    let queued = 0
    for (const client of [...clients]) {
      if (client.closed) continue
      client.lastQueuedSequence = 0
      client.pendingLive.clear()
      if (this.enqueueSerialized(client, serialized, undefined, byteLength)) queued += 1
    }
    return queued
  }

  close(): void {
    clearInterval(this.heartbeat)
    for (const clients of [...this.clientsByMatch.values()]) for (const client of [...clients]) {
      client.socket.close(1001, 'Server is shutting down.')
      this.remove(client, 1001)
    }
  }

  private enqueue(client: Client, event: BallStreamEvent): boolean {
    if (client.closed || event.seq <= client.lastQueuedSequence) return !client.closed
    if (event.seq !== client.lastQueuedSequence + 1) {
      this.options.onGap?.({ matchId: event.matchId, expected: client.lastQueuedSequence + 1, received: event.seq })
      client.socket.close(1013, 'A sequence gap was detected; reconnect to replay.')
      this.remove(client, 1013)
      return false
    }
    return this.enqueueSerialized(client, JSON.stringify(event), event.seq)
  }

  private enqueueControl(client: Client, frame: StreamReadyEvent): boolean {
    return this.enqueueSerialized(client, JSON.stringify(frame))
  }

  private enqueueSerialized(client: Client, serialized: string, sequence?: number, byteLength = Buffer.byteLength(serialized, 'utf8')): boolean {
    if (byteLength > this.options.maxMessageBytes || client.sendQueue.length >= this.options.maxBufferedEvents) {
      client.socket.close(1013, 'Client cannot keep up with the match stream.')
      this.remove(client, 1013)
      return false
    }
    if (sequence !== undefined) client.lastQueuedSequence = sequence
    client.sendQueue.push(serialized)
    this.pump(client)
    return true
  }

  private pump(client: Client): void {
    if (client.closed || client.sending) return
    const message = client.sendQueue.shift()
    if (message === undefined) {
      for (const resolve of client.drainWaiters.splice(0)) resolve()
      return
    }
    if (client.socket.readyState !== 1 || client.socket.bufferedAmount > this.options.maxMessageBytes * 2) {
      client.socket.close(1013, 'Client send buffer exceeded its limit.')
      this.remove(client, 1013)
      return
    }
    client.sending = true
    client.socket.send(message, (error) => {
      client.sending = false
      if (error) {
        client.socket.terminate()
        this.remove(client, 1011)
        return
      }
      this.pump(client)
    })
  }

  private waitForDrain(client: Client): Promise<void> {
    if (client.closed || (!client.sending && client.sendQueue.length === 0)) return Promise.resolve()
    return new Promise((resolve) => client.drainWaiters.push(resolve))
  }

  private remove(client: Client, code: number): void {
    if (client.closed) return
    client.closed = true
    client.sendQueue.length = 0
    client.pendingLive.clear()
    for (const resolve of client.drainWaiters.splice(0)) resolve()
    const clients = this.clientsByMatch.get(client.matchId)
    clients?.delete(client)
    if (clients?.size === 0) this.clientsByMatch.delete(client.matchId)
    this.connectionCount = Math.max(0, this.connectionCount - 1)
    this.options.onClose?.({ matchId: client.matchId, code })
  }

  private checkConnections(): void {
    for (const clients of this.clientsByMatch.values()) for (const client of clients) {
      if (!client.alive) {
        client.socket.terminate()
        this.remove(client, 1006)
      } else if (client.socket.readyState === 1) {
        client.alive = false
        client.socket.ping()
      }
    }
  }
}

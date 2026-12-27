import type { BallCommentaryEvent, BallStreamEvent, ChatRealtimeEvent, MatchResetEvent, MatchStreamFrame, PredictionRealtimeEvent, ScorecardResponse } from '../../../../shared/match-contract'
import { MatchEventProcessor, type SequenceRecoverySource } from './event-processor'

export type MatchConnectionStatus = 'connecting' | 'live' | 'reconnecting' | 'recovering' | 'offline' | 'error'

export interface StreamSocket {
  readonly readyState: number
  onopen: ((event: Event) => void) | null
  onmessage: ((event: MessageEvent) => void) | null
  onclose: ((event: CloseEvent) => void) | null
  onerror: ((event: Event) => void) | null
  close(code?: number, reason?: string): void
}

export type StreamSocketFactory = (url: string) => StreamSocket

export interface MatchStreamClientOptions {
  matchId: string
  initialSequence: number
  initialGeneration?: number
  source: SequenceRecoverySource
  onDelivery: (event: BallStreamEvent) => void
  onSnapshot: (snapshot: ScorecardResponse) => void
  onStatus: (status: MatchConnectionStatus) => void
  onPredictionEvent?: (event: PredictionRealtimeEvent) => void
  onChatMessage?: (event: ChatRealtimeEvent) => void
  onCommentary?: (event: BallCommentaryEvent) => void
  onMatchReset?: (generation?: number) => void
  onReady?: () => void
  socketFactory?: StreamSocketFactory
  random?: () => number
  isOnline?: () => boolean
  baseDelayMs?: number
  maxDelayMs?: number
}

const predictionEventTypes = new Set<PredictionRealtimeEvent['type']>([
  'prediction-window-open',
  'prediction-window-locked',
  'prediction-window-abandoned',
  'over-completed',
  'prediction-results',
  'leaderboard-updated',
])

function isChatRealtimeEvent(frame: unknown, matchId: string): frame is ChatRealtimeEvent {
  if (!frame || typeof frame !== 'object') return false
  const candidate = frame as Partial<ChatRealtimeEvent>
  const message = candidate.message
  return (
    candidate.type === 'chat-message' &&
    typeof candidate.eventId === 'string' &&
    candidate.eventId.length > 0 &&
    candidate.matchId === matchId &&
    Boolean(message) &&
    typeof message?.id === 'string' &&
    message.matchId === matchId &&
    typeof message.text === 'string' &&
    typeof message.createdAt === 'string' &&
    Boolean(message.author) &&
    typeof message.author.id === 'string' &&
    typeof message.author.name === 'string'
  )
}

function isBallCommentaryEvent(frame: unknown, matchId: string): frame is BallCommentaryEvent {
  if (!frame || typeof frame !== 'object') return false
  const candidate = frame as Partial<BallCommentaryEvent>
  const commentary = candidate.commentary
  return (
    candidate.type === 'ball-commentary' &&
    typeof candidate.eventId === 'string' &&
    candidate.eventId.length > 0 &&
    candidate.matchId === matchId &&
    typeof candidate.seq === 'number' &&
    Number.isSafeInteger(candidate.seq) &&
    candidate.seq >= 1 &&
    Boolean(commentary) &&
    typeof commentary?.text === 'string' &&
    (commentary.source === 'AI' || commentary.source === 'FALLBACK') &&
    typeof commentary.createdAt === 'string'
  )
}

function nativeSocket(url: string): StreamSocket { return new WebSocket(url) }

export class MatchStreamClient {
  private readonly processor: MatchEventProcessor
  private readonly socketFactory: StreamSocketFactory
  private readonly random: () => number
  private readonly isOnline: () => boolean
  private readonly baseDelayMs: number
  private readonly maxDelayMs: number
  private socket: StreamSocket | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined
  private reconnectAttempts = 0
  private running = false
  private currentStatus: MatchConnectionStatus = 'connecting'
  private streamReady = false
  private readonly seenPredictionEvents = new Set<string>()
  private readonly seenChatEvents = new Set<string>()
  private readonly seenCommentaryEvents = new Set<string>()
  private currentGeneration: number | undefined
  private readonly onOnline = () => this.connect()
  private readonly onOffline = () => { this.setStatus('offline'); this.closeSocket(1000, 'Browser offline.') }
  private readonly onVisibility = () => { if (document.visibilityState === 'visible' && (!this.socket || this.socket.readyState > 1)) this.connect() }

  constructor(private readonly options: MatchStreamClientOptions) {
    this.socketFactory = options.socketFactory ?? nativeSocket
    this.random = options.random ?? Math.random
    this.isOnline = options.isOnline ?? (() => navigator.onLine)
    this.baseDelayMs = options.baseDelayMs ?? 500
    this.maxDelayMs = options.maxDelayMs ?? 30_000
    this.currentGeneration = options.initialGeneration
    this.processor = new MatchEventProcessor(options.matchId, options.initialSequence, options.source, {
      onDelivery: options.onDelivery,
      onSnapshot: options.onSnapshot,
      onRecovering: (recovering) => { if (recovering) this.setStatus('recovering'); else if (this.streamReady && this.socket?.readyState === 1) this.setStatus('live') },
      onError: () => this.setStatus('error'),
      onOverflow: () => this.closeSocket(4013, 'Recovering persisted match history.'),
    })
  }

  get lastContiguousSequence() { return this.processor.lastContiguousSequence }
  get status() { return this.currentStatus }

  start(): void {
    if (this.running) return
    this.running = true
    window.addEventListener('online', this.onOnline)
    window.addEventListener('offline', this.onOffline)
    document.addEventListener('visibilitychange', this.onVisibility)
    this.connect()
  }

  stop(): void {
    if (!this.running) return
    this.running = false
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = undefined
    window.removeEventListener('online', this.onOnline)
    window.removeEventListener('offline', this.onOffline)
    document.removeEventListener('visibilitychange', this.onVisibility)
    this.closeSocket(1000, 'Match view closed.')
  }

  private connect(): void {
    if (!this.running || !this.isOnline() || (this.socket && this.socket.readyState < 2)) {
      if (this.running && !this.isOnline()) this.setStatus('offline')
      return
    }
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = undefined
    this.setStatus(this.reconnectAttempts === 0 ? 'connecting' : 'reconnecting')
    const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const url = `${scheme}//${window.location.host}/ws?matchId=${encodeURIComponent(this.options.matchId)}&since=${this.processor.lastContiguousSequence}`
    const socket = this.socketFactory(url)
    this.socket = socket
    this.streamReady = false
    socket.onopen = () => {
      if (this.socket !== socket) return
      this.setStatus('recovering')
    }
    socket.onmessage = (message) => {
      if (this.socket !== socket) return
      let frame: MatchStreamFrame
      try { frame = JSON.parse(String(message.data)) as MatchStreamFrame } catch { this.setStatus('error'); this.closeSocket(4002, 'Malformed stream frame.'); return }
      if (frame?.type === 'ball' && Number.isSafeInteger(frame.seq)) this.processor.receive(frame)
      else if (frame?.type === 'match-reset' && frame.matchId === this.options.matchId) {
        this.handleMatchReset((frame as MatchResetEvent).generation, 0)
      } else if (frame?.type === 'ready' && frame.matchId === this.options.matchId) {
        void this.options.source.snapshot().then((snapshot) => {
          if (this.socket !== socket || socket.readyState !== 1) return
          if (this.shouldResetForSnapshot(snapshot)) {
            this.handleMatchReset(snapshot.generation, snapshot.lastSequence, snapshot)
          } else {
            if (snapshot.generation !== undefined) this.currentGeneration = snapshot.generation
            this.options.onSnapshot(snapshot)
          }
          this.streamReady = true
          this.reconnectAttempts = 0
          this.setStatus(this.processor.isRecovering ? 'recovering' : 'live')
          this.options.onReady?.()
        }).catch(() => { this.setStatus('error'); this.closeSocket(4013, 'Could not reconcile match snapshot.') })
      } else if (frame && typeof frame.type === 'string' && predictionEventTypes.has(frame.type as PredictionRealtimeEvent['type']) && 'eventId' in frame && typeof frame.eventId === 'string' && frame.matchId === this.options.matchId) {
        if (!this.seenPredictionEvents.has(frame.eventId)) {
          this.seenPredictionEvents.add(frame.eventId)
          if (this.seenPredictionEvents.size > 1024) this.seenPredictionEvents.delete(this.seenPredictionEvents.values().next().value!)
          this.options.onPredictionEvent?.(frame as PredictionRealtimeEvent)
        }
      } else if (isChatRealtimeEvent(frame, this.options.matchId)) {
        if (!this.seenChatEvents.has(frame.eventId)) {
          this.seenChatEvents.add(frame.eventId)
          if (this.seenChatEvents.size > 1024) this.seenChatEvents.delete(this.seenChatEvents.values().next().value!)
          this.options.onChatMessage?.(frame)
        }
      } else if (isBallCommentaryEvent(frame, this.options.matchId)) {
        if (!this.seenCommentaryEvents.has(frame.eventId)) {
          this.seenCommentaryEvents.add(frame.eventId)
          if (this.seenCommentaryEvents.size > 1024) this.seenCommentaryEvents.delete(this.seenCommentaryEvents.values().next().value!)
          this.options.onCommentary?.(frame)
        }
      } else { this.setStatus('error'); this.closeSocket(4002, 'Unknown stream frame.') }
    }
    socket.onerror = () => { if (this.socket === socket) this.setStatus('error') }
    socket.onclose = () => {
      if (this.socket !== socket) return
      const wasReady = this.streamReady
      this.socket = null
      if (!this.running) return
      if (!this.isOnline()) { this.setStatus('offline'); return }
      if (!wasReady && this.processor.lastContiguousSequence > 0) {
        void this.options.source.snapshot().then((snapshot) => {
          if (this.shouldResetForSnapshot(snapshot)) {
            this.handleMatchReset(snapshot.generation, snapshot.lastSequence, snapshot)
          }
        }).catch(() => undefined).finally(() => {
          if (this.running && this.isOnline()) this.scheduleReconnect()
        })
        return
      }
      this.scheduleReconnect()
    }
  }

  private shouldResetForSnapshot(snapshot: ScorecardResponse): boolean {
    if (snapshot.generation !== undefined && this.currentGeneration !== undefined && snapshot.generation !== this.currentGeneration) {
      return true
    }
    return snapshot.lastSequence < this.processor.lastContiguousSequence
  }

  private handleMatchReset(generation: number | undefined, nextSequence: number, snapshot?: ScorecardResponse): void {
    this.currentGeneration = generation
    this.seenPredictionEvents.clear()
    this.seenChatEvents.clear()
    this.seenCommentaryEvents.clear()
    this.processor.reset(nextSequence)
    if (snapshot) this.options.onSnapshot(snapshot)
    this.options.onMatchReset?.(generation)
  }

  private scheduleReconnect(): void {
    if (!this.running || this.reconnectTimer) return
    this.reconnectAttempts += 1
    const exponential = Math.min(this.maxDelayMs, this.baseDelayMs * (2 ** Math.min(10, this.reconnectAttempts - 1)))
    const delay = Math.round(exponential * (0.8 + this.random() * 0.4))
    this.setStatus('reconnecting')
    this.reconnectTimer = setTimeout(() => { this.reconnectTimer = undefined; this.connect() }, delay)
  }

  private closeSocket(code: number, reason: string): void {
    const socket = this.socket
    if (!socket) return
    this.socket = null
    socket.onopen = null; socket.onmessage = null; socket.onclose = null; socket.onerror = null
    if (socket.readyState === 0 || socket.readyState === 1) {
      socket.close(code, reason)
    }
    if (this.running && this.isOnline()) this.scheduleReconnect()
  }

  private setStatus(status: MatchConnectionStatus): void {
    if (this.currentStatus === status) return
    this.currentStatus = status
    this.options.onStatus(status)
  }
}

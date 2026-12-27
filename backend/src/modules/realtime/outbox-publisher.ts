import type { BallCommentaryEvent, BallStreamEvent, ChatRealtimeEvent, PredictionRealtimeEvent } from '../../../../shared/match-contract.js'

export type PublishableMatchEvent = BallStreamEvent | PredictionRealtimeEvent | ChatRealtimeEvent | BallCommentaryEvent

export interface PendingOutboxEvent {
  id: string
  event: PublishableMatchEvent
  createdAt: Date
  attempts: number
}

export interface OutboxRepository {
  listPending(limit: number): Promise<PendingOutboxEvent[]>
  markPublished(id: string, publishedAt: Date): Promise<void>
  recordFailure(id: string, message: string): Promise<void>
}

export interface EventFanout {
  publish(event: PublishableMatchEvent): number
}

export interface OutboxPublisher {
  start(): void
  stop(): Promise<void>
  status(): { running: boolean; lastError: string | null }
}

export interface PublishedMetric {
  matchId: string
  eventType: string
  eventId: string
  sequence?: number
  fanCount: number
  outboxAgeMs: number
  fanoutEnqueueMs: number
}

export function createOutboxPublisher(repository: OutboxRepository, fanout: EventFanout, options: {
  intervalMs?: number
  batchSize?: number
  continueOnError?: boolean
  onPublished?: (details: PublishedMetric) => void
  onError?: (error: unknown) => void
} = {}): OutboxPublisher {
  const intervalMs = options.intervalMs ?? 100
  const batchSize = options.batchSize ?? 100
  const continueOnError = options.continueOnError ?? false
  let timer: ReturnType<typeof setInterval> | undefined
  let work: Promise<void> | undefined
  let lastError: string | null = null

  const poll = () => {
    if (work) return
    work = (async () => {
      try {
        const pending = await repository.listPending(batchSize)
        let hadFailure = false
        for (const record of pending) {
          try {
            const fanoutStartedAt = Date.now()
            const fanCount = fanout.publish(record.event)
            const fanoutEnqueueMs = Date.now() - fanoutStartedAt
            const publishedAt = new Date()
            await repository.markPublished(record.id, publishedAt)
            options.onPublished?.({ matchId: record.event.matchId, eventType: record.event.type, eventId: record.event.type === 'ball' ? `ball:${record.event.seq}` : record.event.eventId, ...(record.event.type === 'ball' ? { sequence: record.event.seq } : {}), fanCount, outboxAgeMs: Math.max(0, publishedAt.getTime() - record.createdAt.getTime()), fanoutEnqueueMs })
          } catch (error) {
            hadFailure = true
            await repository.recordFailure(record.id, error instanceof Error ? error.message : 'Unknown outbox publication failure').catch(() => undefined)
            lastError = error instanceof Error ? error.message : 'Outbox publisher failed.'
            options.onError?.(error)
            if (!continueOnError) throw error
          }
        }
        if (!hadFailure) lastError = null
      } catch (error) {
        lastError = error instanceof Error ? error.message : 'Outbox publisher failed.'
        options.onError?.(error)
      } finally {
        work = undefined
      }
    })()
  }

  return {
    start() {
      if (timer) return
      poll()
      timer = setInterval(poll, intervalMs)
      timer.unref?.()
    },
    async stop() {
      if (timer) clearInterval(timer)
      timer = undefined
      if (work) await work
    },
    status: () => ({ running: Boolean(timer), lastError }),
  }
}

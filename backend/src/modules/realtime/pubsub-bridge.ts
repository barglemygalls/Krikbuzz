import { randomUUID } from 'node:crypto'
import type { MatchResetEvent } from '../../../../shared/match-contract.js'
import type { EventFanout, PublishableMatchEvent } from './outbox-publisher.js'

export interface PubSubClient {
  publish(channel: string, message: string): Promise<number | void>
  subscribe(channel: string, listener: (message: string) => void): Promise<void>
  unsubscribe(channel: string): Promise<void>
  quit?(): Promise<void>
}

export interface LocalRealtimeTarget extends EventFanout {
  publishReset(matchId: string, generation: number): number
}

type BridgeEnvelope =
  | { kind: 'event'; originId: string; event: PublishableMatchEvent }
  | { kind: 'reset'; originId: string; matchId: string; generation: number }

export interface MultiInstanceBridge {
  start(): Promise<void>
  stop(): Promise<void>
  publish(event: PublishableMatchEvent): number
  publishReset(matchId: string, generation: number): number
  readonly instanceId: string
  readonly channel: string
}

/**
 * Coordinates cross-instance live fan-out via a Redis-compatible Pub/Sub client.
 * Local clients always receive events immediately without self-echo duplication.
 * PostgreSQL remains the durable replay source if a node restarts or drops a frame.
 */
export function createMultiInstanceBridge(
  local: LocalRealtimeTarget,
  client: PubSubClient,
  options: {
    channel?: string
    instanceId?: string
    onError?: (error: unknown) => void
  } = {},
): MultiInstanceBridge {
  const channel = options.channel ?? 'krikbuzz:realtime:v1'
  const instanceId = options.instanceId ?? randomUUID()
  let started = false

  const handleIncoming = (raw: string) => {
    try {
      const envelope = JSON.parse(raw) as Partial<BridgeEnvelope>
      if (!envelope || typeof envelope !== 'object' || envelope.originId === instanceId) return
      if (envelope.kind === 'event' && envelope.event && typeof envelope.event === 'object') {
        local.publish(envelope.event)
      } else if (
        envelope.kind === 'reset' &&
        typeof envelope.matchId === 'string' &&
        typeof envelope.generation === 'number' &&
        Number.isSafeInteger(envelope.generation)
      ) {
        const _check: Pick<MatchResetEvent, 'matchId' | 'generation'> = {
          matchId: envelope.matchId,
          generation: envelope.generation,
        }
        local.publishReset(_check.matchId, _check.generation)
      }
    } catch (error) {
      options.onError?.(error)
    }
  }

  return {
    instanceId,
    channel,
    async start() {
      if (started) return
      started = true
      await client.subscribe(channel, handleIncoming)
    },
    async stop() {
      if (!started) return
      started = false
      await client.unsubscribe(channel).catch((error) => options.onError?.(error))
      if (client.quit) await client.quit().catch((error) => options.onError?.(error))
    },
    publish(event: PublishableMatchEvent): number {
      const localCount = local.publish(event)
      const envelope: BridgeEnvelope = { kind: 'event', originId: instanceId, event }
      void client.publish(channel, JSON.stringify(envelope)).catch((error) => options.onError?.(error))
      return localCount
    },
    publishReset(matchId: string, generation: number): number {
      const localCount = local.publishReset(matchId, generation)
      const envelope: BridgeEnvelope = { kind: 'reset', originId: instanceId, matchId, generation }
      void client.publish(channel, JSON.stringify(envelope)).catch((error) => options.onError?.(error))
      return localCount
    },
  }
}

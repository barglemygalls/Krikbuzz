import { buildFallbackCommentary, validateCommentaryText, type AiProvider, type DeliveryCommentaryContext } from './ai-provider.js'

export interface PendingCommentaryDelivery {
  deliveryId: string
  context: DeliveryCommentaryContext
}

export interface SaveCommentaryInput {
  deliveryId: string
  matchId: string
  sequence: number
  text: string
  source: 'AI' | 'FALLBACK'
  provider: string
  createdAt: Date
}

export interface CommentaryRepository {
  listPendingDeliveries(limit: number): Promise<PendingCommentaryDelivery[]>
  saveCommentaryAndEvent(input: SaveCommentaryInput): Promise<boolean>
}

export interface CommentaryWorker {
  start(): void
  stop(): Promise<void>
  processOnce(): Promise<number>
  status(): { running: boolean; lastError: string | null }
}

export function createCommentaryWorker(
  repository: CommentaryRepository,
  provider: AiProvider,
  options: {
    intervalMs?: number
    batchSize?: number
    now?: () => Date
    onGenerated?: (details: { matchId: string; seq: number; source: 'AI' | 'FALLBACK'; provider: string }) => void
    onError?: (error: unknown) => void
  } = {},
): CommentaryWorker {
  const intervalMs = options.intervalMs ?? 500
  const batchSize = options.batchSize ?? 10
  const now = options.now ?? (() => new Date())
  let timer: ReturnType<typeof setInterval> | undefined
  let work: Promise<number> | undefined
  let lastError: string | null = null

  async function runBatch(): Promise<number> {
    const pending = await repository.listPendingDeliveries(batchSize)
    let savedCount = 0
    for (const item of pending) {
      let text: string
      let source: 'AI' | 'FALLBACK' = 'FALLBACK'
      let usedProvider = 'fallback'
      if (provider.configured) {
        try {
          const raw = await provider.generateCommentary(item.context)
          text = validateCommentaryText(raw, item.context)
          source = 'AI'
          usedProvider = provider.name
        } catch {
          text = buildFallbackCommentary(item.context)
          source = 'FALLBACK'
          usedProvider = 'fallback'
        }
      } else {
        text = buildFallbackCommentary(item.context)
      }

      const saved = await repository.saveCommentaryAndEvent({
        deliveryId: item.deliveryId,
        matchId: item.context.matchId,
        sequence: item.context.seq,
        text,
        source,
        provider: usedProvider,
        createdAt: now(),
      })
      if (saved) {
        savedCount += 1
        options.onGenerated?.({ matchId: item.context.matchId, seq: item.context.seq, source, provider: usedProvider })
      }
    }
    return savedCount
  }

  const poll = () => {
    if (work) return
    work = runBatch()
      .then((count) => { lastError = null; return count })
      .catch((error) => {
        lastError = error instanceof Error ? error.message : 'Commentary worker failed.'
        options.onError?.(error)
        return 0
      })
      .finally(() => { work = undefined })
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
    async processOnce() {
      if (work) return work
      work = runBatch().finally(() => { work = undefined })
      return work
    },
    status: () => ({ running: Boolean(timer), lastError }),
  }
}

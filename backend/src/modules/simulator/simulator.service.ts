import { randomUUID } from 'node:crypto'

export interface SimulatorRepository {
  claimLease(ownerId: string, leaseMs: number): Promise<boolean>
  releaseLease(ownerId: string): Promise<void>
  generateAndPersistNext(ownerId: string): Promise<boolean>
}

export interface SimulatorService {
  start(): void
  stop(): Promise<void>
  status(): { running: boolean; ownerId: string; lastError: string | null }
}

export function createSimulatorService(repository: SimulatorRepository, options: {
  intervalMs?: number
  leaseMs?: number
  ownerId?: string
  onError?: (error: unknown) => void
} = {}): SimulatorService {
  const intervalMs = options.intervalMs ?? 3_000
  const leaseMs = options.leaseMs ?? 10_000
  const ownerId = options.ownerId ?? randomUUID()
  let timer: ReturnType<typeof setInterval> | undefined
  let activeTick: Promise<void> | undefined
  let lastError: string | null = null

  const tick = () => {
    if (activeTick) return
    activeTick = (async () => {
      try {
        if (await repository.claimLease(ownerId, leaseMs)) {
          await repository.generateAndPersistNext(ownerId)
          lastError = null
        }
      } catch (error) {
        lastError = error instanceof Error ? error.message : 'Simulator tick failed.'
        options.onError?.(error)
      } finally {
        activeTick = undefined
      }
    })()
  }

  return {
    start() {
      if (timer) return
      lastError = null
      tick()
      timer = setInterval(tick, intervalMs)
      timer.unref?.()
    },
    async stop() {
      if (timer) clearInterval(timer)
      timer = undefined
      if (activeTick) await activeTick
      await repository.releaseLease(ownerId).catch((error: unknown) => options.onError?.(error))
    },
    status: () => ({ running: Boolean(timer), ownerId, lastError }),
  }
}

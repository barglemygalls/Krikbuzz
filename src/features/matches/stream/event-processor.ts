import type { BallCommentaryRecord, BallDelivery, BallStreamEvent, ScorecardResponse } from '../../../../shared/match-contract'

export function findMissingCommentarySince(
  balls: BallDelivery[],
  commentaryBySeq: Record<number, BallCommentaryRecord>,
): number | null {
  let oldestMissing: number | undefined
  for (const ball of balls) {
    if (!commentaryBySeq[ball.seq] && !ball.commentary) {
      if (oldestMissing === undefined || ball.seq < oldestMissing) oldestMissing = ball.seq
    }
  }
  return oldestMissing === undefined ? null : Math.max(0, oldestMissing - 1)
}

export function mergeCommentaryFromBalls(
  existing: Record<number, BallCommentaryRecord>,
  balls: BallDelivery[],
): Record<number, BallCommentaryRecord> {
  let next: Record<number, BallCommentaryRecord> | undefined
  for (const ball of balls) {
    if (ball.commentary && !existing[ball.seq]) {
      next ??= { ...existing }
      next[ball.seq] = ball.commentary
    }
  }
  return next ?? existing
}

export interface SequenceRecoverySource {
  history(since: number, limit: number): Promise<BallDelivery[]>
  snapshot(): Promise<ScorecardResponse>
}

export interface EventProcessorCallbacks {
  onDelivery: (event: BallStreamEvent) => void
  onSnapshot: (snapshot: ScorecardResponse) => void
  onRecovering: (recovering: boolean) => void
  onGap?: (expected: number, received: number) => void
  onError?: (error: Error) => void
  onOverflow?: () => void
}

export class MatchEventProcessor {
  private cursor: number
  private scoreSequence: number
  private readonly pending = new Map<number, BallStreamEvent>()
  private recovery: Promise<void> | undefined
  private recovering = false
  private readonly maxPending = 512

  constructor(private readonly matchId: string, startSequence: number, private readonly source: SequenceRecoverySource, private readonly callbacks: EventProcessorCallbacks) {
    this.cursor = startSequence
    this.scoreSequence = startSequence
  }

  get lastContiguousSequence() { return this.cursor }
  get isRecovering() { return this.recovering }

  reset(startSequence = 0): void {
    this.cursor = startSequence
    this.scoreSequence = startSequence
    this.pending.clear()
    if (this.recovering) {
      this.recovering = false
      this.callbacks.onRecovering(false)
    }
  }

  receive(event: BallStreamEvent): void {
    if (!Number.isSafeInteger(event.seq) || event.seq < 1 || event.type !== 'ball') {
      this.callbacks.onError?.(new Error('The match stream sent an invalid delivery event.'))
      return
    }
    if (event.seq <= this.cursor || this.pending.has(event.seq)) return
    if (event.seq !== this.cursor + 1) {
      this.callbacks.onGap?.(this.cursor + 1, event.seq)
      if (this.pending.size >= this.maxPending) {
        this.callbacks.onOverflow?.()
        return
      }
      this.pending.set(event.seq, event)
      void this.recoverGap()
      return
    }
    this.apply(event)
    this.drainPending()
  }

  async reconcile(): Promise<void> {
    const snapshot = await this.source.snapshot()
    if (snapshot.lastSequence >= this.scoreSequence) {
      this.scoreSequence = snapshot.lastSequence
      this.callbacks.onSnapshot(snapshot)
    }
  }

  private apply(event: BallStreamEvent): void {
    this.cursor = event.seq
    this.callbacks.onDelivery(event)
    if (event.score && event.seq > this.scoreSequence) {
      this.scoreSequence = event.seq
      const innings = [event.score, ...(event.nextInnings ? [event.nextInnings] : [])]
      this.callbacks.onSnapshot({ matchId: event.matchId, maxOvers: event.maxOvers, currentInnings: event.currentInnings, lastSequence: event.seq, innings })
    }
  }

  private drainPending(): void {
    while (this.pending.has(this.cursor + 1)) {
      const next = this.pending.get(this.cursor + 1)!
      this.pending.delete(next.seq)
      this.apply(next)
    }
    if (this.pending.size === 0 && this.recovering) {
      this.recovering = false
      this.callbacks.onRecovering(false)
    }
  }

  private async recoverGap(): Promise<void> {
    if (this.recovery) return this.recovery
    this.recovering = true
    this.callbacks.onRecovering(true)
    this.recovery = (async () => {
      try {
        while (this.pending.size > 0) {
          this.drainPending()
          if (this.pending.size === 0) break
          const before = this.cursor
          const history = await this.source.history(this.cursor, 200)
          if (history.length === 0) throw new Error(`History recovery returned no delivery after sequence ${this.cursor}.`)
          for (const ball of history) {
            if (ball.seq <= this.cursor) continue
            if (ball.seq !== this.cursor + 1) throw new Error(`History recovery expected sequence ${this.cursor + 1}, received ${ball.seq}.`)
            this.pending.delete(ball.seq)
            this.apply({ ...ball, type: 'ball', matchId: this.matchId, currentInnings: ball.innings, maxOvers: 0 })
          }
          if (this.cursor === before) throw new Error('History recovery made no sequence progress.')
        }
        await this.reconcile()
      } catch (error) {
        this.callbacks.onError?.(error instanceof Error ? error : new Error('Delivery recovery failed.'))
        this.callbacks.onOverflow?.()
      } finally {
        this.recovery = undefined
        if (this.pending.size === 0 && this.recovering) {
          this.recovering = false
          this.callbacks.onRecovering(false)
        }
      }
    })()
    return this.recovery
  }
}

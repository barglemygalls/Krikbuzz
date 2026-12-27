import type { BallCommentaryRecord, BallDelivery, ScorecardResponse } from '../../../shared/match-contract'
import type { MatchDetailResponse } from './matchCentreApi'

export interface CachedMatchSnapshot {
  match: MatchDetailResponse
  scorecard: ScorecardResponse
  balls: BallDelivery[]
  commentaryBySeq: Record<number, BallCommentaryRecord>
  savedAt: string
}

const KEY_PREFIX = 'krikbuzz-cache:v1:'

function defaultStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    return null
  }
}

export function saveMatchCache(matchId: string, snapshot: Omit<CachedMatchSnapshot, 'savedAt'>, storage: Storage | null = defaultStorage()): boolean {
  if (!storage) return false
  try {
    const payload: CachedMatchSnapshot = {
      match: snapshot.match,
      scorecard: snapshot.scorecard,
      balls: snapshot.balls.slice(-24),
      commentaryBySeq: snapshot.commentaryBySeq,
      savedAt: new Date().toISOString(),
    }
    storage.setItem(`${KEY_PREFIX}${matchId}`, JSON.stringify(payload))
    return true
  } catch {
    return false
  }
}

export function loadMatchCache(matchId: string, storage: Storage | null = defaultStorage()): CachedMatchSnapshot | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(`${KEY_PREFIX}${matchId}`)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CachedMatchSnapshot>
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !parsed.match ||
      parsed.match.id !== matchId ||
      !parsed.scorecard ||
      parsed.scorecard.matchId !== matchId ||
      !Array.isArray(parsed.scorecard.innings) ||
      !Array.isArray(parsed.balls) ||
      typeof parsed.savedAt !== 'string' ||
      Number.isNaN(Date.parse(parsed.savedAt))
    ) {
      return null
    }
    return {
      match: parsed.match,
      scorecard: parsed.scorecard,
      balls: parsed.balls,
      commentaryBySeq: parsed.commentaryBySeq && typeof parsed.commentaryBySeq === 'object' ? parsed.commentaryBySeq : {},
      savedAt: parsed.savedAt,
    }
  } catch {
    return null
  }
}

export function clearMatchCache(matchId: string, storage: Storage | null = defaultStorage()): void {
  if (!storage) return
  try {
    storage.removeItem(`${KEY_PREFIX}${matchId}`)
  } catch {
    // ignore storage failures
  }
}

export function formatCachedTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return 'earlier'
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

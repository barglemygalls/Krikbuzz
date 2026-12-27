import type { MatchCollection, MatchStatus, MatchSummary } from './model'

const STATUSES: MatchStatus[] = ['live', 'upcoming', 'completed']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isOptionalString(value: unknown) {
  return value === undefined || typeof value === 'string'
}

function isTeam(value: unknown): boolean {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string') return false
  if (!isOptionalString(value.shortName)) return false
  if (value.score === undefined) return true
  return isRecord(value.score)
    && typeof value.score.runs === 'number'
    && (value.score.wickets === undefined || typeof value.score.wickets === 'number')
    && (value.score.overs === undefined || typeof value.score.overs === 'string')
}

function isMatch(value: unknown): value is MatchSummary {
  return isRecord(value)
    && typeof value.id === 'string'
    && STATUSES.includes(value.status as MatchStatus)
    && isOptionalString(value.seriesName)
    && isOptionalString(value.format)
    && isOptionalString(value.startTime)
    && isOptionalString(value.statusText)
    && isOptionalString(value.inningsLabel)
    && isOptionalString(value.situation)
    && isOptionalString(value.resultText)
    && Array.isArray(value.teams)
    && value.teams.length === 2
    && isTeam(value.teams[0])
    && isTeam(value.teams[1])
}

function readMatches(payload: unknown): MatchCollection {
  const matches = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.matches)
      ? payload.matches
      : null

  if (!matches || !matches.every(isMatch)) {
    throw new Error('Match data is not in the expected format.')
  }
  return { matches }
}

export async function fetchMatches(signal?: AbortSignal): Promise<MatchSummary[]> {
  const response = await fetch('/api/matches', {
    headers: { Accept: 'application/json' },
    signal,
  })
  if (!response.ok) throw new Error('The match service is unavailable.')
  return readMatches(await response.json()).matches
}

export function getMatchErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message === 'Match data is not in the expected format.') {
    return 'The match listing came back in an unexpected format. Please try again later.'
  }
  return 'Match listings could not load. Check your connection and try again.'
}


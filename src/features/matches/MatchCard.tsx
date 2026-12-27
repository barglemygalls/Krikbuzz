import { IconArrowUpRight } from '../../ui/icons'
import type { MatchSummary } from './model'

interface MatchCardProps {
  match: MatchSummary
  onOpen: (path: string) => void
}

function initials(teamName: string) {
  return teamName.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase()
}

function formatStart(value?: string) {
  if (!value) return undefined
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return undefined
  return new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(date)
}

function TeamLine({ team, status, index }: { team: MatchSummary['teams'][number]; status: MatchSummary['status']; index: number }) {
  const score = team.score
  return (
    <div className="fixture-team">
      <span className={`team-badge${index === 1 ? ' is-alt' : ''}`} aria-hidden="true">{initials(team.shortName || team.name)}</span>
      <span className="fixture-team-name" title={team.name}>{team.name}</span>
      {score && status !== 'upcoming' ? (
        <span className="fixture-team-score">
          <strong>{score.runs}{score.wickets !== undefined && <em>/{score.wickets}</em>}</strong>
          {score.overs ? <small>{score.overs} ov</small> : null}
        </span>
      ) : null}
    </div>
  )
}

function statusLabel(match: MatchSummary) {
  if (match.statusText) return match.statusText
  if (match.status === 'live') return 'LIVE'
  if (match.status === 'completed') return 'COMPLETED'
  return formatStart(match.startTime) ?? 'UPCOMING'
}

export function MatchCard({ match, onOpen }: MatchCardProps) {
  const href = `/matches/${encodeURIComponent(match.id)}`
  return (
    <a
      className={`fixture-row fixture-row--${match.status}`}
      href={href}
      onClick={(event) => { event.preventDefault(); onOpen(href) }}
    >
      <div className="fixture-meta">
        <span className={`status-pill status-pill--${match.status}`}>
          <i aria-hidden="true" />
          {statusLabel(match)}
        </span>
        <span className="fixture-series" title={match.seriesName ?? 'Match centre'}>
          {match.seriesName ?? 'Match centre'}{match.format ? ` · ${match.format}` : ''}
        </span>
      </div>
      <div className="fixture-teams">
        <TeamLine team={match.teams[0]} status={match.status} index={0} />
        <TeamLine team={match.teams[1]} status={match.status} index={1} />
      </div>
      <div className="fixture-foot">
        <span className="fixture-context">
          {match.resultText || match.situation || match.inningsLabel || (match.status === 'upcoming' ? formatStart(match.startTime) : match.status === 'live' ? 'Match in progress' : 'Final score recorded')}
        </span>
        <span className="fixture-action" aria-hidden="true">
          Open <IconArrowUpRight size={14} />
        </span>
      </div>
    </a>
  )
}

export function MatchCardSkeleton() {
  return (
    <div className="fixture-row fixture-row--skeleton" aria-hidden="true">
      <span className="sk-line sk-sm" />
      <span className="sk-line sk-lg" />
      <span className="sk-line sk-md" />
    </div>
  )
}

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

function TeamRow({ team, status }: { team: MatchSummary['teams'][number]; status: MatchSummary['status'] }) {
  const score = team.score
  return <div className="discovery-team">
    <span className="discovery-team-mark" aria-hidden="true">{initials(team.shortName || team.name)}</span>
    <span className="discovery-team-name" title={team.name}>{team.name}</span>
    {score && status !== 'upcoming' ? <span className="discovery-score"><strong>{score.runs}{score.wickets !== undefined && <i>/{score.wickets}</i>}</strong>{score.overs && <small>{score.overs} ov</small>}</span> : null}
  </div>
}

function statusText(match: MatchSummary) {
  if (match.statusText) return match.statusText
  if (match.status === 'live') return 'LIVE'
  if (match.status === 'completed') return 'FULL TIME'
  return formatStart(match.startTime) ?? 'UPCOMING'
}

export function MatchCard({ match, onOpen }: MatchCardProps) {
  const isLive = match.status === 'live'
  return <a className={`discovery-card discovery-card--${match.status}`} href={`/matches/${encodeURIComponent(match.id)}`} onClick={(event) => { event.preventDefault(); onOpen(`/matches/${encodeURIComponent(match.id)}`) }}>
    <span className="discovery-card-top">
      <span className={`match-status match-status--${match.status}`}><i aria-hidden="true" />{statusText(match)}</span>
      <span className="discovery-card-meta" title={match.seriesName ?? 'Match centre'}>{match.seriesName ?? 'MATCH CENTRE'}{match.format ? <><span aria-hidden="true"> · </span>{match.format}</> : null}</span>
    </span>
    <span className="discovery-card-teams"><TeamRow team={match.teams[0]} status={match.status} /><span className="discovery-vs">VS</span><TeamRow team={match.teams[1]} status={match.status} /></span>
    <span className="discovery-card-bottom">
      <span className="match-context">{match.situation || match.inningsLabel || match.resultText || (match.status === 'upcoming' ? formatStart(match.startTime) : isLive ? 'Live match' : 'Completed match')}{match.status === 'completed' && match.resultText ? <span className="result-context">RESULT</span> : null}</span>
      <span className="card-open" aria-hidden="true">VIEW MATCH <b>↗</b></span>
    </span>
  </a>
}

export function MatchCardSkeleton() {
  return <div className="discovery-card discovery-card-skeleton" aria-hidden="true"><span /><span /><span /></div>
}


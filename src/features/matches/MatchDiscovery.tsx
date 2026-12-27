import { useEffect, useMemo, useState } from 'react'
import { IconAlert, IconArrowRight, IconArrowUpRight, IconChat, IconLeaderboard, IconPredict, IconRefresh, IconScorecard, IconSearch, IconX } from '../../ui/icons'
import { fetchMatches, getMatchErrorMessage } from './api'
import { MatchCard, MatchCardSkeleton } from './MatchCard'
import { demoEntry } from './demoEntry'
import type { MatchFilter, MatchLoadState, MatchStatus, MatchSummary } from './model'

interface MatchDiscoveryProps {
  onOpen: (path: string) => void
}

const filters: { id: MatchFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'live', label: 'Live' },
  { id: 'upcoming', label: 'Upcoming' },
  { id: 'completed', label: 'Completed' },
]

const sectionCopy: Record<MatchStatus, { title: string; kicker: string }> = {
  live: { title: 'Live fixtures', kicker: 'IN PLAY' },
  upcoming: { title: 'Upcoming fixtures', kicker: 'SCHEDULE' },
  completed: { title: 'Completed fixtures', kicker: 'RESULTS' },
}

function teamInitials(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase()
}

function orderMatches(matches: MatchSummary[], status: MatchStatus) {
  return [...matches].filter((match) => match.status === status).sort((a, b) => {
    const aTime = a.startTime ? new Date(a.startTime).getTime() : 0
    const bTime = b.startTime ? new Date(b.startTime).getTime() : 0
    return status === 'completed' ? bTime - aTime : aTime - bTime
  })
}

function FeaturedDemoHero({ match, loading, onOpen }: { match?: MatchSummary; loading: boolean; onOpen: (path: string) => void }) {
  const isCompleted = match?.status === 'completed'
  const teams = match?.teams
  return (
    <section className="hero-match" aria-labelledby="featured-demo-title">
      <div className="hero-match-pitch" aria-hidden="true" />
      <div className="hero-match-top">
        <div className="hero-match-tags">
          <span className="demo-pill">
            <i aria-hidden="true" />
            {demoEntry.label}
          </span>
          {match && (
            <span className={`status-pill status-pill--${match.status}`}>
              <i aria-hidden="true" />
              {isCompleted ? 'COMPLETED' : match.statusText || 'LIVE'}
            </span>
          )}
          <span className="hero-series">{match?.seriesName ?? 'Krikbuzz Demo Cup'}{match?.format ? ` · ${match.format}` : ''}</span>
        </div>
        <a
          className="hero-open-link"
          href={demoEntry.href}
          onClick={(event) => { event.preventDefault(); onOpen(demoEntry.href) }}
        >
          Open Match Centre <IconArrowUpRight size={15} />
        </a>
      </div>

      <div className="hero-match-body">
        <div className="hero-match-copy">
          <h2 id="featured-demo-title">
            {teams ? `${teams[0].name} vs ${teams[1].name}` : demoEntry.title}
          </h2>
          <p>
            {match?.resultText
              ? match.resultText
              : match?.situation
                ? `${match.inningsLabel ? `${match.inningsLabel} · ` : ''}${match.situation}`
                : loading
                  ? 'Loading recorded demo match state…'
                  : demoEntry.description}
          </p>
        </div>

        <div className="hero-scoreboard" aria-label="Featured demo match scoreboard">
          {teams ? teams.map((team, idx) => (
            <div className={`hero-team${idx === 1 ? ' is-alt' : ''}`} key={team.id}>
              <div className="hero-team-id">
                <span className={`team-badge team-badge--lg${idx === 1 ? ' is-alt' : ''}`} aria-hidden="true">
                  {teamInitials(team.shortName || team.name)}
                </span>
                <div>
                  <strong>{team.name}</strong>
                  <small>{team.score?.overs ? `${team.score.overs} overs${team.score.runRate !== undefined ? ` · RR ${team.score.runRate.toFixed(2)}` : ''}` : isCompleted ? 'Innings complete' : 'Yet to bat'}</small>
                </div>
              </div>
              <div className="hero-team-score">
                {team.score ? (
                  <>
                    <span>{team.score.runs}</span>
                    <em>/{team.score.wickets ?? 0}</em>
                  </>
                ) : (
                  <span className="is-empty">—</span>
                )}
              </div>
            </div>
          )) : (
            <div className="hero-scoreboard-empty">
              <span>{loading ? 'Loading live demo…' : 'Simulated match ready to follow delivery by delivery.'}</span>
            </div>
          )}
        </div>
      </div>

      <div className="hero-quick-links" role="navigation" aria-label="Demo match quick links">
        <button type="button" className="hero-cta-primary" onClick={() => onOpen('/matches/demo')}>
          Follow live <IconArrowRight size={15} />
        </button>
        <button type="button" className="hero-cta-ghost" onClick={() => onOpen('/matches/demo/scorecard')}>
          <IconScorecard size={15} /> Scorecard
        </button>
        <button type="button" className="hero-cta-ghost" onClick={() => onOpen('/matches/demo/predictions')}>
          <IconPredict size={15} /> Predict
        </button>
        <button type="button" className="hero-cta-ghost" onClick={() => onOpen('/matches/demo/leaderboard')}>
          <IconLeaderboard size={15} /> Leaderboard
        </button>
        <button type="button" className="hero-cta-ghost" onClick={() => onOpen('/matches/demo/chat')}>
          <IconChat size={15} /> Fan chat
        </button>
      </div>
    </section>
  )
}

function MatchSection({ status, matches, onOpen }: { status: MatchStatus; matches: MatchSummary[]; onOpen: (path: string) => void }) {
  const copy = sectionCopy[status]
  const items = orderMatches(matches, status)
  if (items.length === 0) return null
  return (
    <section className={`discovery-section discovery-section--${status}`} aria-labelledby={`section-${status}`}>
      <div className="discovery-section-head">
        <div>
          <span className="eyebrow">{copy.kicker}</span>
          <h2 id={`section-${status}`}>{copy.title}</h2>
        </div>
        <span className="section-count">{String(items.length).padStart(2, '0')}</span>
      </div>
      <div className="fixture-list">
        {items.map((match) => <MatchCard key={match.id} match={match} onOpen={onOpen} />)}
      </div>
    </section>
  )
}

export function MatchDiscovery({ onOpen }: MatchDiscoveryProps) {
  const [loadState, setLoadState] = useState<MatchLoadState>({ status: 'loading' })
  const [filter, setFilter] = useState<MatchFilter>('all')
  const [query, setQuery] = useState('')
  const [retryKey, setRetryKey] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setLoadState({ status: 'loading' })
    fetchMatches(controller.signal).then((matches) => setLoadState({ status: 'ready', matches })).catch((error: unknown) => {
      if (!controller.signal.aborted) setLoadState({ status: 'error', message: getMatchErrorMessage(error) })
    })
    return () => controller.abort()
  }, [retryKey])

  const listedMatches = loadState.status === 'ready' ? loadState.matches : []
  const demoMatch = listedMatches.find((match) => match.id === 'demo')
  const officialMatches = listedMatches.filter((match) => match.id !== 'demo')
  const filteredMatches = useMemo(() => {
    const search = query.trim().toLocaleLowerCase()
    return officialMatches.filter((match) =>
      (filter === 'all' || match.status === filter) &&
      (!search || [match.seriesName, match.format, ...match.teams.map((team) => team.name)].some((value) => value?.toLocaleLowerCase().includes(search))),
    )
  }, [officialMatches, filter, query])

  const counts = loadState.status === 'ready' ? {
    all: officialMatches.length,
    live: officialMatches.filter((match) => match.status === 'live').length,
    upcoming: officialMatches.filter((match) => match.status === 'upcoming').length,
    completed: officialMatches.filter((match) => match.status === 'completed').length,
  } : undefined

  const visibleStatuses: MatchStatus[] = filter === 'all' ? ['live', 'upcoming', 'completed'] : [filter]
  const searchHasNoResults = loadState.status === 'ready' && query.trim().length > 0 && filteredMatches.length === 0
  const noOfficialMatches = loadState.status === 'ready' && officialMatches.length === 0 && !query.trim()

  return (
    <main id="main-content" className="page discovery-page">
      <div className="discovery-header">
        <div>
          <span className="eyebrow">KRIKBUZZ LIVE · MATCH CENTRE</span>
          <h1>Matches</h1>
        </div>
        <p className="discovery-subtitle">Real-time scores, ball-by-ball commentary, over predictions, and grounded match analysis.</p>
      </div>

      <FeaturedDemoHero match={demoMatch} loading={loadState.status === 'loading'} onOpen={onOpen} />

      <div className="discovery-toolbar">
        <div className="filter-group" role="group" aria-label="Filter official fixtures">
          {filters.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`filter-pill${filter === item.id ? ' is-active' : ''}`}
              aria-pressed={filter === item.id}
              onClick={() => setFilter(item.id)}
            >
              {item.label}
              {counts && <span className="filter-count">{counts[item.id]}</span>}
            </button>
          ))}
        </div>
        <label className="search-box">
          <IconSearch size={16} />
          <span className="sr-only">Search teams or series</span>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search teams or series"
          />
          {query && (
            <button type="button" className="search-clear" aria-label="Clear search" onClick={() => setQuery('')}>
              <IconX size={14} />
            </button>
          )}
        </label>
      </div>

      {loadState.status === 'error' && (
        <div className="notice-banner notice-banner--error" role="alert">
          <IconAlert size={18} />
          <div>
            <strong>Match listings could not be loaded.</strong>
            <span>{loadState.message}</span>
          </div>
          <button type="button" className="notice-action" onClick={() => setRetryKey((value) => value + 1)}>
            <IconRefresh size={14} /> Retry
          </button>
        </div>
      )}

      {loadState.status === 'loading' && (
        <div className="fixture-list" aria-label="Loading fixtures" aria-busy="true">
          <MatchCardSkeleton />
          <MatchCardSkeleton />
        </div>
      )}

      {searchHasNoResults && (
        <div className="empty-strip">
          <div>
            <h2>No fixtures match “{query.trim()}”</h2>
            <p>Try a different team or series name, or follow the live demo match above.</p>
          </div>
          <button type="button" className="button-secondary" onClick={() => setQuery('')}>Clear search</button>
        </div>
      )}

      {!searchHasNoResults && loadState.status === 'ready' && !noOfficialMatches && (
        <div className="discovery-sections">
          {visibleStatuses.map((status) => (
            <MatchSection key={status} status={status} matches={filteredMatches} onOpen={onOpen} />
          ))}
        </div>
      )}

      {noOfficialMatches && (
        <section className="empty-strip" aria-label="Official fixtures status">
          <div>
            <span className="eyebrow">OFFICIAL FIXTURES</span>
            <h2>No official fixtures listed right now</h2>
            <p>Only explicitly verified fixtures appear here. Follow the live simulated match above for real-time ball delivery, predictions, chat, and AI commentary.</p>
          </div>
          <button type="button" className="button-secondary" onClick={() => onOpen('/matches/demo')}>
            Open demo match <IconArrowRight size={14} />
          </button>
        </section>
      )}

      <section className="capabilities-strip" aria-label="Match centre capabilities">
        <div>
          <span className="cap-index">01</span>
          <h3>Sequenced ball delivery</h3>
          <p>Every delivery is persisted in PostgreSQL with strict sequence numbers and lossless WebSocket replay.</p>
        </div>
        <div>
          <span className="cap-index">02</span>
          <h3>Server-locked predictions</h3>
          <p>Predict runs per over before the first ball. Locking, scoring, and leaderboard ranks are strictly authoritative.</p>
        </div>
        <div>
          <span className="cap-index">03</span>
          <h3>Grounded AI & moderation</h3>
          <p>Async commentary, 3-point innings summaries, factual Ask Match answers, and fail-closed chat moderation.</p>
        </div>
      </section>

      <footer className="site-footer">
        <span>KRIKBUZZ LIVE</span>
        <span>Persistent real-time cricket match centre · Demo data clearly labeled</span>
      </footer>
    </main>
  )
}

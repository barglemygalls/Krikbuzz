import { useEffect, useMemo, useState } from 'react'
import { fetchMatches, getMatchErrorMessage } from './api'
import { MatchCard, MatchCardSkeleton } from './MatchCard'
import { demoEntry } from './demoEntry'
import type { MatchFilter, MatchLoadState, MatchStatus, MatchSummary } from './model'

interface MatchDiscoveryProps {
  onOpen: (path: string) => void
}

const filters: { id: MatchFilter; label: string }[] = [
  { id: 'all', label: 'All matches' },
  { id: 'live', label: 'Live' },
  { id: 'upcoming', label: 'Upcoming' },
  { id: 'completed', label: 'Completed' },
]

const sectionCopy: Record<MatchStatus, { title: string; kicker: string; emptyTitle: string; emptyBody: string }> = {
  live: { title: 'Live now', kicker: 'IN PLAY', emptyTitle: 'Nothing live right now', emptyBody: 'Official live fixtures will appear here when match data is available.' },
  upcoming: { title: 'Coming up', kicker: 'NEXT ON THE FIELD', emptyTitle: 'No upcoming fixtures', emptyBody: 'There are no scheduled matches in the available listing yet.' },
  completed: { title: 'Recently completed', kicker: 'FINAL SCORES', emptyTitle: 'No completed matches', emptyBody: 'Completed results will appear here after they are recorded.' },
}

function orderMatches(matches: MatchSummary[], status: MatchStatus) {
  return [...matches].filter((match) => match.status === status).sort((a, b) => {
    const aTime = a.startTime ? new Date(a.startTime).getTime() : 0
    const bTime = b.startTime ? new Date(b.startTime).getTime() : 0
    return status === 'completed' ? bTime - aTime : aTime - bTime
  })
}

function MatchSection({ status, matches, state, onOpen }: { status: MatchStatus; matches: MatchSummary[]; state: MatchLoadState['status']; onOpen: (path: string) => void }) {
  const copy = sectionCopy[status]
  const items = orderMatches(matches, status)
  return <section className={`discovery-section discovery-section--${status}`} aria-labelledby={`section-${status}`}>
    <div className="discovery-section-heading"><div><span className="eyebrow">{copy.kicker}</span><h2 id={`section-${status}`}>{copy.title}</h2></div><span className="section-count">{state === 'ready' ? String(items.length).padStart(2, '0') : '—'}</span></div>
    {state === 'loading' ? <div className="discovery-cards" aria-label={`Loading ${copy.title.toLowerCase()}`} aria-busy="true"><MatchCardSkeleton /><MatchCardSkeleton /></div>
        : state === 'error' ? <div className="discovery-empty discovery-empty--unavailable"><span className="empty-index">—</span><div><h3>Matches unavailable</h3><p>{copy.title} matches are unavailable right now.</p></div></div>
        : items.length ? <div className="discovery-cards">{items.map((match) => <MatchCard key={match.id} match={match} onOpen={onOpen} />)}</div>
          : <div className="discovery-empty"><span className="empty-index">—</span><div><h3>{copy.emptyTitle}</h3><p>{copy.emptyBody}</p></div></div>}
  </section>
}

function DemoMatch({ match, onOpen }: { match?: MatchSummary; onOpen: (path: string) => void }) {
  const scoreData = match?.teams.some((team) => team.score)
  return <aside className="demo-feature" aria-labelledby="demo-title">
    <div className="demo-feature-copy"><span className="demo-tag"><span className="tag-dot" /> {demoEntry.label}</span><h2 id="demo-title">{demoEntry.title}</h2><p>{demoEntry.description}</p><a className="demo-cta" href={demoEntry.href} onClick={(event) => { event.preventDefault(); onOpen(demoEntry.href) }}>OPEN DEMO CENTRE <span aria-hidden="true">↗</span></a></div>
    {scoreData ? <div className="demo-live-score" aria-label="Recorded demo match score">{match?.teams.map((team) => <div key={team.id}><span>{team.name}</span><strong>{team.score ? `${team.score.runs}${team.score.wickets === undefined ? '' : `/${team.score.wickets}`}` : '—'}</strong></div>)}<small>{match?.inningsLabel || match?.statusText || 'RECORDED DEMO SCORE'}</small></div> : <div className="demo-score-graphic" aria-hidden="true"><span className="demo-graphic-label">SIMULATED FEED</span><div><i /><i /><i /><b /><i /><i /><i /></div><span className="demo-graphic-baseline">DELIVERY BY DELIVERY</span></div>}
  </aside>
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
  const allMatches = listedMatches.filter((match) => match.id !== 'demo')
  const filteredMatches = useMemo(() => {
    const search = query.trim().toLocaleLowerCase()
    return allMatches.filter((match) => (filter === 'all' || match.status === filter) && (!search || [match.seriesName, match.format, ...match.teams.map((team) => team.name)].some((value) => value?.toLocaleLowerCase().includes(search))))
  }, [allMatches, filter, query])
  const activeState = loadState.status
  const visibleStatuses: MatchStatus[] = filter === 'all' ? ['live', 'upcoming', 'completed'] : [filter]
  const searchHasNoResults = loadState.status === 'ready' && query.trim().length > 0 && filteredMatches.length === 0
  const counts = loadState.status === 'ready' ? {
    all: allMatches.length,
    live: allMatches.filter((match) => match.status === 'live').length,
    upcoming: allMatches.filter((match) => match.status === 'upcoming').length,
    completed: allMatches.filter((match) => match.status === 'completed').length,
  } : undefined

  return <main className="page discovery-page">
    <section className="discovery-intro" aria-labelledby="discovery-title"><div><span className="eyebrow">KRIKBUZZ LIVE <span className="intro-slash">/</span> MATCH CENTRE</span><h1 id="discovery-title">Matches</h1><p>Find the game. Follow every delivery.</p></div><div className="intro-mark" aria-hidden="true"><span>KB</span><i /><small>CRICKET<br />IN PLAY</small></div></section>
    <div className="discovery-tools"><div className="filter-list" role="group" aria-label="Filter matches">{filters.map((item) => <button key={item.id} className={`filter-button${filter === item.id ? ' is-selected' : ''}`} aria-pressed={filter === item.id} onClick={() => setFilter(item.id)}>{item.label}{counts && <span>{counts[item.id]}</span>}</button>)}</div><label className="match-search"><span aria-hidden="true">⌕</span><span className="sr-only">Search teams or series</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search teams or series" />{query && <button type="button" aria-label="Clear search" onClick={() => setQuery('')}>×</button>}</label></div>
    {activeState === 'error' && <div className="match-load-error" role="alert"><span className="error-mark" aria-hidden="true">!</span><p><strong>Match listings didn’t load.</strong><span>{loadState.message}</span></p><button onClick={() => setRetryKey((value) => value + 1)}>Try again <span aria-hidden="true">↻</span></button></div>}
    <div className="discovery-layout"><div className="discovery-primary">{searchHasNoResults ? <div className="search-empty"><span className="empty-index">?</span><div><h2>No matches found</h2><p>No {filter === 'all' ? '' : `${filter} `}matches match “{query.trim()}”.</p><button onClick={() => setQuery('')}>Clear search</button></div></div> : visibleStatuses.map((status) => <MatchSection key={status} status={status} matches={filteredMatches} state={activeState} onOpen={onOpen} />)}</div><div className="discovery-secondary"><DemoMatch match={demoMatch} onOpen={onOpen} /><div className="discovery-note"><span className="eyebrow">A BETTER VIEW OF THE GAME</span><p>Match facts stay match facts. Follow the score, then go deeper when you want to.</p><span className="note-rule" /></div></div></div>
    <footer className="home-footer"><span>KRIKBUZZ LIVE</span><span>THE MATCH, IN FULL VIEW.</span></footer>
  </main>
}


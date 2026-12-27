import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import type { AskMatchResponse, BallCommentaryRecord, BallDelivery, ChatMessageRecord, InningsScorecard, PredictionBucket, PredictionWindowResponse, ScorecardResponse } from '../../shared/match-contract'
import { MatchDiscovery } from '../features/matches/MatchDiscovery'
import { ApiError, askMatch, authenticate, getBallPage, getChatHistory, getCurrentUser, getDemoMatch, getLeaderboard, getPredictionWindow, getScorecard, postChatMessage, submitPrediction, type MatchDetailResponse } from '../features/matches/matchCentreApi'
import { MatchStreamClient, type MatchConnectionStatus } from '../features/matches/stream/match-stream-client'
import { findMissingCommentarySince, mergeCommentaryFromBalls } from '../features/matches/stream/event-processor'

type Route = { path: string; label: string; icon: string }

const primary: Route[] = [
  { path: '/', label: 'Matches', icon: '◫' },
  { path: '/matches/demo', label: 'Match centre', icon: '◎' },
]
const matchSections: Route[] = [
  { path: '/matches/demo', label: 'Match', icon: '◉' },
  { path: '/matches/demo/scorecard', label: 'Scorecard', icon: '▤' },
  { path: '/matches/demo/predictions', label: 'Predict', icon: '⌁' },
  { path: '/matches/demo/leaderboard', label: 'Leaderboard', icon: '≡' },
  { path: '/matches/demo/chat', label: 'Fan chat', icon: '◌' },
]

function currentPath() {
  return window.location.pathname.replace(/\/$/, '') || '/'
}

function navigate(path: string, setPath: (path: string) => void) {
  window.history.pushState({}, '', path)
  setPath(currentPath())
  window.scrollTo({ top: 0, behavior: 'smooth' })
}

function Mark() {
  return <span className="brand-mark" aria-hidden="true"><span /></span>
}

function AppLink({ route, active, onClick }: { route: Route; active: boolean; onClick: () => void }) {
  return <a className={`nav-link${active ? ' is-active' : ''}`} href={route.path} aria-current={active ? 'page' : undefined} onClick={(event) => { event.preventDefault(); onClick() }}>
    <span className="nav-icon" aria-hidden="true">{route.icon}</span><span>{route.label}</span>
  </a>
}

type StoredUser = { id: string; name: string; email: string; role: 'fan' | 'admin' }

function readStoredUser(): StoredUser | null {
  if (typeof localStorage === 'undefined') return null
  const raw = localStorage.getItem('krikbuzz-user')
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<StoredUser>
    return typeof parsed.id === 'string' && typeof parsed.name === 'string' ? { id: parsed.id, name: parsed.name, email: typeof parsed.email === 'string' ? parsed.email : '', role: parsed.role === 'admin' ? 'admin' : 'fan' } : null
  } catch { return null }
}

function userInitial(user: StoredUser | null): string | null {
  const ch = user?.name.trim().charAt(0).toUpperCase()
  return ch ? ch : null
}

function Header({ path, go, user }: { path: string; go: (path: string) => void; user: StoredUser | null }) {
  const initial = userInitial(user)
  const inMatch = path === '/matches/demo' || path.startsWith('/matches/demo/')
  return <>
    <a className="skip-link" href="#main-content">Skip to main content</a>
    <header className="topbar">
      <a className="brand" href="/" onClick={(event) => { event.preventDefault(); go('/') }} aria-label="Krikbuzz Live home"><Mark /><span>KRIK<span className="brand-light">BUZZ</span><small>LIVE</small></span></a>
      <nav className="desktop-nav" aria-label="Main navigation">
        <AppLink route={primary[0]} active={path === '/'} onClick={() => go('/')} />
        <AppLink route={primary[1]} active={inMatch} onClick={() => go('/matches/demo')} />
      </nav>
      <div className="topbar-end">
        <span className="edition">THE MATCH CENTRE</span>
        <button className={`avatar-button${initial ? ' is-signed-in' : ''}`} type="button" aria-label={user ? `Open profile for ${user.name}` : 'Sign in or open profile'} title={user ? user.name : 'Sign in'} onClick={() => go(user ? '/profile' : '/login')}>
          {initial ?? <span className="avatar-guest" aria-hidden="true">○</span>}
        </button>
      </div>
    </header>
    <div className="mobile-topline">
      <span className="edition">CRICKET, IN PLAY</span>
    </div>
  </>
}

function SectionTitle({ kicker, title, detail }: { kicker?: string; title: string; detail?: string }) {
  return <div className="section-title"><div>{kicker && <span className="eyebrow">{kicker}</span>}<h2>{title}</h2></div>{detail && <span className="section-detail">{detail}</span>}</div>
}

interface DemoData { match: MatchDetailResponse; scorecard: ScorecardResponse; balls: BallDelivery[]; commentaryBySeq: Record<number, BallCommentaryRecord> }

function mergeScorecard(previous: ScorecardResponse, incoming: ScorecardResponse): ScorecardResponse {
  if (incoming.generation !== undefined && previous.generation !== undefined && incoming.generation !== previous.generation) {
    return { ...incoming, innings: [...incoming.innings].sort((a, b) => a.inningsNumber - b.inningsNumber) }
  }
  const innings = new Map(previous.innings.map((item) => [item.inningsNumber, item]))
  for (const item of incoming.innings) innings.set(item.inningsNumber, item)
  const generation = incoming.generation ?? previous.generation
  return { ...incoming, ...(generation !== undefined ? { generation } : {}), lastSequence: Math.max(previous.lastSequence, incoming.lastSequence), innings: [...innings.values()].sort((a, b) => a.inningsNumber - b.inningsNumber) }
}

function matchFromScorecard(match: MatchDetailResponse, scorecard: ScorecardResponse): MatchDetailResponse {
  const isReset = scorecard.generation !== undefined && scorecard.lastSequence < (match.lastSequence ?? 0)
  const newest = new Map<string, InningsScorecard>()
  for (const innings of [...scorecard.innings].sort((a, b) => a.inningsNumber - b.inningsNumber)) newest.set(innings.battingTeamId, innings)
  const status = scorecard.status ?? match.status
  return {
    ...match,
    status,
    statusText: status === 'live' ? 'LIVE' : status === 'upcoming' ? 'SCHEDULED' : 'COMPLETED',
    ...(scorecard.resultText ? { resultText: scorecard.resultText } : status === 'live' ? { resultText: undefined } : {}),
    currentInnings: scorecard.currentInnings,
    lastSequence: isReset ? scorecard.lastSequence : Math.max(match.lastSequence ?? 0, scorecard.lastSequence),
    inningsLabel: `Innings ${scorecard.currentInnings}`,
    teams: match.teams.map((team) => {
      const innings = newest.get(team.id)
      return innings ? { ...team, score: { runs: innings.runs, wickets: innings.wickets, overs: innings.overs, runRate: innings.runRate } } : { ...team, score: undefined }
    }) as MatchDetailResponse['teams'],
  }
}

function useDemoData() {
  const [data, setData] = useState<DemoData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [connection, setConnection] = useState<MatchConnectionStatus>('connecting')
  const [predictionRevision, setPredictionRevision] = useState(0)
  const [chatReadyRevision, setChatReadyRevision] = useState(0)
  const [resetRevision, setResetRevision] = useState(0)
  const [liveChatMessages, setLiveChatMessages] = useState<ChatMessageRecord[]>([])
  const dataRef = useRef<DemoData | null>(null)
  useEffect(() => { dataRef.current = data }, [data])
  useEffect(() => {
    const controller = new AbortController()
    let active = true
    let stream: MatchStreamClient | undefined
    const initialize = async () => {
      try {
        const [match, scorecard] = await Promise.all([getDemoMatch(controller.signal), getScorecard(controller.signal)])
        const history = await getBallPage(Math.max(0, scorecard.lastSequence - 24), 200, controller.signal)
        if (!active) return
        const initialCommentary: Record<number, BallCommentaryRecord> = {}
        for (const item of history.balls) {
          if (item.commentary) initialCommentary[item.seq] = item.commentary
        }
        setData({ match: matchFromScorecard(match, scorecard), scorecard, balls: history.balls.slice(-24), commentaryBySeq: initialCommentary })
        setError(null)

        stream = new MatchStreamClient({
          matchId: 'demo', initialSequence: scorecard.lastSequence, initialGeneration: scorecard.generation,
          source: {
            history: async (since, limit) => (await getBallPage(since, Math.min(limit, 200), controller.signal)).balls,
            snapshot: () => getScorecard(controller.signal),
          },
          onDelivery: (event) => {
            if (!active) return
            setData((previous) => {
              if (!previous) return previous
              const bySequence = new Map([...previous.balls, event].map((ball) => [ball.seq, ball]))
              const commentaryBySeq = event.commentary ? { ...previous.commentaryBySeq, [event.seq]: event.commentary } : previous.commentaryBySeq
              const scorecardNext = event.score ? mergeScorecard(previous.scorecard, { matchId: 'demo', maxOvers: event.maxOvers, currentInnings: event.currentInnings, lastSequence: event.seq, generation: previous.scorecard.generation, status: 'live', innings: [event.score, ...(event.nextInnings ? [event.nextInnings] : [])] }) : previous.scorecard
              return { match: matchFromScorecard(previous.match, scorecardNext), scorecard: scorecardNext, balls: [...bySequence.values()].sort((a, b) => a.seq - b.seq).slice(-24), commentaryBySeq }
            })
            if (event.score?.status === 'complete' && event.currentInnings >= 2 && !event.nextInnings) {
              void getScorecard(controller.signal).then((completedScorecard) => {
                if (!active) return
                setData((previous) => {
                  if (!previous) return previous
                  const scorecardNext = mergeScorecard(previous.scorecard, completedScorecard)
                  return { ...previous, scorecard: scorecardNext, match: matchFromScorecard(previous.match, scorecardNext) }
                })
              }).catch(() => undefined)
            }
          },
          onSnapshot: (snapshot) => {
            if (!active) return
            setData((previous) => previous ? (() => {
              const scorecardNext = mergeScorecard(previous.scorecard, snapshot)
              return { ...previous, scorecard: scorecardNext, match: matchFromScorecard(previous.match, scorecardNext) }
            })() : previous)
          },
          onStatus: setConnection,
          onPredictionEvent: () => setPredictionRevision((revision) => revision + 1),
          onChatMessage: (event) => {
            if (!active) return
            setLiveChatMessages((previous) => mergeChatMessages(previous, [event.message]).slice(-200))
          },
          onCommentary: (event) => {
            if (!active) return
            setData((previous) => previous ? { ...previous, commentaryBySeq: { ...previous.commentaryBySeq, [event.seq]: event.commentary } } : previous)
          },
          onMatchReset: (nextGeneration) => {
            if (!active) return
            setLiveChatMessages([])
            setResetRevision((revision) => revision + 1)
            setPredictionRevision((revision) => revision + 1)
            setChatReadyRevision((revision) => revision + 1)
            setData((previous) => {
              if (!previous) return previous
              const clearedScorecard: ScorecardResponse = {
                matchId: previous.scorecard.matchId,
                maxOvers: previous.scorecard.maxOvers,
                currentInnings: 1,
                lastSequence: 0,
                status: 'live',
                ...(nextGeneration !== undefined ? { generation: nextGeneration } : previous.scorecard.generation !== undefined ? { generation: previous.scorecard.generation + 1 } : {}),
                innings: [],
              }
              return {
                match: matchFromScorecard({ ...previous.match, status: 'live', resultText: undefined, lastSequence: 0 }, clearedScorecard),
                scorecard: clearedScorecard,
                balls: [],
                commentaryBySeq: {},
              }
            })
            void Promise.all([getDemoMatch(controller.signal), getScorecard(controller.signal)]).then(async ([freshMatch, freshScorecard]) => {
              const freshBalls = await getBallPage(0, 200, controller.signal)
              if (!active) return
              setData((previous) => {
                const bySeq = new Map(freshBalls.balls.map((item) => [item.seq, item]))
                if (previous && previous.scorecard.generation === freshScorecard.generation) {
                  for (const item of previous.balls) {
                    if (!bySeq.has(item.seq)) bySeq.set(item.seq, item)
                  }
                }
                const nextCommentary: Record<number, BallCommentaryRecord> = previous && previous.scorecard.generation === freshScorecard.generation ? { ...previous.commentaryBySeq } : {}
                for (const item of freshBalls.balls) {
                  if (item.commentary) nextCommentary[item.seq] = item.commentary
                }
                const scorecardNext = previous && previous.scorecard.generation === freshScorecard.generation
                  ? mergeScorecard(freshScorecard, previous.scorecard)
                  : freshScorecard
                return {
                  match: matchFromScorecard(freshMatch, scorecardNext),
                  scorecard: scorecardNext,
                  balls: [...bySeq.values()].sort((a, b) => a.seq - b.seq).slice(-24),
                  commentaryBySeq: nextCommentary,
                }
              })
            }).catch(() => undefined)
          },
          onReady: () => {
            setPredictionRevision((revision) => revision + 1)
            setChatReadyRevision((revision) => revision + 1)
            const snapshot = dataRef.current
            const missingSince = snapshot ? findMissingCommentarySince(snapshot.balls, snapshot.commentaryBySeq) : null
            if (missingSince !== null) {
              void getBallPage(missingSince, 200, controller.signal).then((recovered) => {
                if (!active) return
                setData((previous) => {
                  if (!previous) return previous
                  const commentaryBySeq = mergeCommentaryFromBalls(previous.commentaryBySeq, recovered.balls)
                  return commentaryBySeq === previous.commentaryBySeq ? previous : { ...previous, commentaryBySeq }
                })
              }).catch(() => undefined)
            }
          },
        })
        stream.start()
      } catch (cause) {
        if (active && !controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Match data is unavailable.')
      } finally {
        if (active) setLoading(false)
      }
    }
    void initialize()
    return () => { active = false; stream?.stop(); controller.abort() }
  }, [])
  return { data, error, loading, connection, predictionRevision, liveChatMessages, chatReadyRevision, resetRevision }
}

function mergeChatMessages(existing: ChatMessageRecord[], incoming: ChatMessageRecord[]): ChatMessageRecord[] {
  if (incoming.length === 0) return existing
  const byId = new Map(existing.map((message) => [message.id, message]))
  for (const message of incoming) byId.set(message.id, message)
  return [...byId.values()].sort((a, b) => {
    const timeDiff = Date.parse(a.createdAt) - Date.parse(b.createdAt)
    if (timeDiff !== 0) return timeDiff
    return a.id.localeCompare(b.id)
  })
}

function formatChatTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function openAuthWithReturn(go: (path: string) => void, returnTo: string) {
  if (typeof sessionStorage !== 'undefined') sessionStorage.setItem('krikbuzz-return-to', returnTo)
  go('/login')
}

function displayBall(ball: BallDelivery) {
  const wicket = ball.wickets?.[0] as { kind?: string } | undefined
  if (wicket) return `WICKET · ${wicket.kind ?? 'dismissal'}`
  if (ball.deliveryType === 'wide') return `WIDE +${ball.extraRuns}`
  if (ball.deliveryType === 'noBall') return `NO BALL +${ball.totalRuns}`
  if (ball.deliveryType === 'bye') return `BYE +${ball.extraRuns}`
  if (ball.deliveryType === 'legBye') return `LEG-BYE +${ball.extraRuns}`
  if (ball.batterRuns === 0) return 'DOT BALL'
  return ball.batterRuns === 1 ? 'SINGLE' : ball.batterRuns === 2 ? 'TWO RUNS' : ball.batterRuns === 3 ? 'THREE RUNS' : `${ball.batterRuns} RUNS`
}

function activeInnings(scorecard?: ScorecardResponse): InningsScorecard | undefined {
  if (!scorecard) return undefined
  return scorecard.innings.find((innings) => innings.inningsNumber === scorecard.currentInnings)
}

function MatchLayout({ path, go, currentUser }: { path: string; go: (path: string) => void; currentUser: StoredUser | null }) {
  const { data, error, loading, connection, predictionRevision, liveChatMessages, chatReadyRevision, resetRevision } = useDemoData()
  const active = matchSections.find((item) => item.path === path)
  const subpage = path !== '/matches/demo'
  const current = activeInnings(data?.scorecard)
  const isCompleted = data?.scorecard.status === 'completed' || data?.match.status === 'completed'
  const resultText = data?.scorecard.resultText ?? data?.match.resultText
  const isStale = connection === 'offline' || connection === 'reconnecting' || connection === 'error'
  const latestBall = data?.balls.at(-1)
  const announcement = latestBall?.wickets?.length ? `Wicket on ${latestBall.innings}.${latestBall.over}.${latestBall.ball}. Score ${current ? `${current.runs} for ${current.wickets}` : ''}.` : ''
  const labels: Record<string, string> = {
    '/matches/demo/scorecard': 'Scorecard', '/matches/demo/predictions': 'Predictions', '/matches/demo/leaderboard': 'Leaderboard', '/matches/demo/chat': 'Fan chat',
  }
  return <main id="main-content" className="page match-page">
    <div className="sr-only" role="status" aria-live="polite">{announcement}</div>
    <div className="breadcrumb"><button type="button" onClick={() => go('/')}>MATCHES</button><span aria-hidden="true">/</span><span>DEMO MATCH</span></div>
    <section className="score-hero" aria-labelledby="match-title">
      <div className="match-meta"><span className="demo-tag"><span className="tag-dot" aria-hidden="true" /> PERSISTENT DEMO · T{data?.scorecard.maxOvers ?? 5}</span><span className="meta-divider" aria-hidden="true" /><span className={`connection-state connection-state--${connection}`}><span className="connection-dot" aria-hidden="true" /> {connectionLabel(connection, error, loading)}</span></div>
      {isCompleted && resultText && <div className="result-banner" role="status"><strong>{resultText}</strong><span>A fresh demo match will begin shortly.</span></div>}
      {isStale && !error && <div className="stale-banner" role="status"><span aria-hidden="true">!</span><span>{connection === 'offline' ? 'You are offline. Showing the last recorded score.' : connection === 'reconnecting' ? 'Connection interrupted. Reconnecting to catch up on missed deliveries.' : 'Stream error. Retrying automatically.'}</span></div>}
      <div className="score-layout">
        <div className="score-identity"><span className="eyebrow">MATCH CENTRE <span className="slash">/</span> DEMO</span><h1 id="match-title">{data?.match.title ?? 'The game, delivery by delivery.'}</h1><p className="score-note">{error ? `Match data unavailable: ${error}` : data ? (isCompleted && resultText ? resultText : current?.target ? `Target ${current.target} · ${current.runRate.toFixed(2)} run rate` : `${data.match.venue ?? 'Krikbuzz Demo Cup'} · ${current?.runRate.toFixed(2) ?? '0.00'} run rate`) : loading ? 'Loading persisted match state…' : 'No match state is available.'}</p></div>
        <div className="score-placeholder"><span className="score-label">{current ? `INNINGS ${current.inningsNumber}` : 'SCORE'}</span><strong className={current ? '' : 'is-empty'}>{current ? <>{current.runs}<em>/</em>{current.wickets}</> : '—'}</strong><span className="overs-placeholder">OVERS <b>{current?.overs ?? '—'}</b></span></div>
      </div>
      <div className="team-strip">{data?.match.teams.map((team, index) => <div className="team-name" key={team.id}><span className={`team-monogram${index ? ' alt' : ''}`} aria-hidden="true">{team.shortName?.slice(0, 1) ?? team.name.slice(0, 1)}</span><span title={team.name}>{team.name}<small>{team.score ? `${team.score.runs}/${team.score.wickets ?? 0} · ${team.score.overs} OVERS` : 'WAITING TO BAT'}</small></span></div>) ?? <div className="team-name"><span className="team-monogram" aria-hidden="true">—</span><span>Match teams<small>{error ? 'DATA UNAVAILABLE' : 'LOADING'}</small></span></div>}</div>
    </section>
    <nav className="match-tabs" aria-label="Match sections">{matchSections.map((item) => <AppLink key={item.path} route={item} active={active?.path === item.path} onClick={() => go(item.path)} />)}<button type="button" className={`ask-link${path.endsWith('/ask') ? ' is-active' : ''}`} aria-current={path.endsWith('/ask') ? 'page' : undefined} aria-label="Ask the Match" onClick={() => go('/matches/demo/ask')}><span aria-hidden="true">✳</span><span className="ask-link-label">Ask the Match</span></button></nav>
    {path.endsWith('/ask') ? <AskMatchView /> : path.endsWith('/scorecard') ? <ScorecardView scorecard={data?.scorecard} error={error} /> : path.endsWith('/predictions') ? <PredictionsView revision={predictionRevision} legalBalls={current?.legalBalls ?? 0} go={go} /> : path.endsWith('/leaderboard') ? <LeaderboardView revision={predictionRevision} currentUserId={currentUser?.id ?? null} /> : path.endsWith('/chat') ? <ChatView connection={connection} liveMessages={liveChatMessages} readyRevision={chatReadyRevision} resetRevision={resetRevision} go={go} /> : subpage ? <section className="route-foundation"><span className="eyebrow">DEMO MATCH <span className="slash">/</span> {labels[path]?.toUpperCase() ?? 'ASK THE MATCH'}</span><h2>{labels[path] ?? 'Ask the Match'}</h2><p>This section is ready for its later phase. No predictions, chat, or AI output is generated here.</p><button className="text-action" onClick={() => go('/matches/demo')}>← Return to match overview</button></section> : <MatchOverview data={data} error={error} loading={loading} go={go} />}
  </main>
}

function connectionLabel(status: MatchConnectionStatus, error: string | null, loading: boolean) {
  if (error && !loading) return 'ERROR'
  return { connecting: 'CONNECTING', live: 'LIVE', reconnecting: 'RECONNECTING', recovering: 'RECOVERING MISSED BALLS', offline: 'OFFLINE', error: 'CONNECTION ERROR' }[status]
}

function MatchOverview({ data, error, loading, go }: { data: DemoData | null; error: string | null; loading: boolean; go: (path: string) => void }) {
  const innings = activeInnings(data?.scorecard)
  const striker = innings?.batters.find((batter) => batter.playerId === innings.strikerId)
  const nonStriker = innings?.batters.find((batter) => batter.playerId === innings.nonStrikerId)
  const overIndex = innings ? Math.floor(innings.legalBalls / 6) : 0
  const currentBowler = innings?.bowlers[overIndex % Math.max(1, innings.bowlers.length)]
  return <div className="overview-grid"><section className="feed-panel"><SectionTitle kicker="PERSISTED DELIVERY HISTORY" title="Ball-by-ball" detail={data?.match.lastSequence ? `SEQ ${data.match.lastSequence}` : loading ? 'LOADING' : 'NO DELIVERIES'}/>{error ? <div className="feed-empty"><span className="feed-icon" aria-hidden="true">!</span><p>Saved deliveries could not be loaded. The page will retry after reconnecting.</p></div> : data?.balls.length ? <ol className="delivery-list">{[...data.balls].reverse().map((ball, index) => {
    const commentary = data.commentaryBySeq[ball.seq] ?? ball.commentary
    const isWicket = Boolean(ball.wickets?.length)
    const isBoundary = !isWicket && (ball.batterRuns === 4 || ball.batterRuns === 6)
    return <li key={ball.seq} className={`delivery-item${index === 0 ? ' is-latest' : ''}${isWicket ? ' is-wicket' : ''}${isBoundary ? ' is-boundary' : ''}`}>
      <div className="delivery-row"><span className="delivery-over">{ball.innings}.{ball.over}.{ball.ball}</span><strong>{displayBall(ball)}</strong><span className="delivery-score">{isWicket ? 'W' : `+${ball.totalRuns}`}</span></div>
      <div className="delivery-commentary">
        {commentary ? <>
          <span className={`commentary-tag${commentary.source === 'AI' ? ' is-ai' : ''}`}>{commentary.source === 'AI' ? 'AI' : 'FACTUAL'}</span>
          <p>{commentary.text}</p>
        </> : <p className="commentary-pending">Generating commentary…</p>}
      </div>
    </li>
  })}</ol> : <div className="feed-empty"><span className="feed-icon" aria-hidden="true">↳</span><p>{loading ? 'Loading saved ball history…' : 'No persisted deliveries have been recorded yet.'}</p></div>}</section><aside className="side-panel"><SectionTitle kicker="MATCH CONTEXT" title="At a glance"/><div className="match-context"><div><span>STRIKER</span><strong title={striker?.name}>{striker?.name ?? '—'}</strong><small>{striker ? `${striker.runs} (${striker.ballsFaced})` : 'No batter data'}</small></div><div><span>NON-STRIKER</span><strong title={nonStriker?.name}>{nonStriker?.name ?? '—'}</strong><small>{nonStriker ? `${nonStriker.runs} (${nonStriker.ballsFaced})` : 'No batter data'}</small></div><div><span>BOWLER</span><strong title={currentBowler?.name}>{currentBowler?.name ?? '—'}</strong><small>{currentBowler ? `${currentBowler.wickets}/${currentBowler.runsConceded} · ${currentBowler.overs}` : 'No bowler data'}</small></div><div><span>RUN RATE</span><strong>{innings?.runRate.toFixed(2) ?? '—'}</strong><small>{innings ? `${innings.legalBalls} legal balls` : 'No innings data'}</small></div></div><div className="panel-divider"/><button className="side-action" type="button" onClick={() => go('/matches/demo/predictions')}>Predictions <span>Open →</span></button><button className="side-action" type="button" onClick={() => go('/matches/demo/leaderboard')}>Leaderboard <span>View →</span></button><button className="side-action" type="button" onClick={() => go('/matches/demo/chat')}>Fan chat <span>Open →</span></button><button className="side-action" type="button" onClick={() => go('/matches/demo/ask')}>Ask the Match <span>Ask →</span></button></aside></div>
}

function predictionOutcomeLabel(points: number | undefined): string {
  if (points === 10) return 'Exact bucket'
  if (points === 3) return 'Adjacent bucket'
  return 'Incorrect bucket'
}

function predictionStatusBadge(status: PredictionWindowResponse['status']): string {
  return {
    OPEN: 'PREDICTIONS OPEN',
    LOCKED: 'WINDOW LOCKED',
    COMPLETED: 'OVER COMPLETED',
    SCORED: 'RESULT SCORED',
    ABANDONED: 'OVER ABANDONED',
  }[status]
}

function predictionConfirmationText(status: PredictionWindowResponse['status']): string {
  if (status === 'OPEN') return 'Saved. You cannot modify or replace this prediction.'
  if (status === 'SCORED') return 'Scored from the persisted over total.'
  if (status === 'ABANDONED') return 'Over abandoned; no points awarded.'
  return 'Locked when the over began. Scoring awaits the final result.'
}

function PredictionsView({ revision, legalBalls, go }: { revision: number; legalBalls: number; go: (path: string) => void }) {
  const [windowState, setWindowState] = useState<PredictionWindowResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [token, setToken] = useState<string | null>(() => (typeof localStorage === 'undefined' ? null : localStorage.getItem('krikbuzz-token')))
  const clearSession = () => {
    if (typeof localStorage !== 'undefined') localStorage.removeItem('krikbuzz-token')
    setToken(null)
  }
  const loadWindow = async (signal?: AbortSignal, allowAuth = Boolean(token)) => {
    try {
      const value = await getPredictionWindow(undefined, undefined, signal, { auth: allowAuth })
      if (!signal?.aborted) { setWindowState(value); setError(null) }
    } catch (cause) {
      if (signal?.aborted) return
      if (cause instanceof ApiError && cause.status === 401 && allowAuth) {
        clearSession()
        try {
          const publicValue = await getPredictionWindow(undefined, undefined, signal, { auth: false })
          if (!signal?.aborted) { setWindowState(publicValue); setError('Your session expired. Sign in again to submit a prediction.') }
          return
        } catch (retryCause) {
          if (!signal?.aborted) setError(retryCause instanceof Error ? retryCause.message : 'Prediction state is unavailable.')
          return
        }
      }
      setError(cause instanceof Error ? cause.message : 'Prediction state is unavailable.')
    } finally {
      if (!signal?.aborted) setLoading(false)
    }
  }
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    void loadWindow(controller.signal, Boolean(token))
    return () => controller.abort()
  }, [revision, token])
  const submit = async (bucket: PredictionBucket) => {
    if (!windowState || !token) { openAuthWithReturn(go, '/matches/demo/predictions'); return }
    setSubmitting(true); setError(null)
    try { setWindowState(await submitPrediction(windowState.innings, windowState.over, bucket, token)) }
    catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) {
        clearSession()
        setError('Your session expired. Sign in again to submit a prediction.')
        void loadWindow(undefined, false)
      } else {
        setError(cause instanceof Error ? cause.message : 'Prediction could not be submitted.')
        void loadWindow(undefined, true)
      }
    }
    finally { setSubmitting(false) }
  }
  if (loading && !windowState) return <section className="route-foundation"><span className="eyebrow">OVER PREDICTION</span><h2>Loading prediction window…</h2></section>
  if (error && !windowState) return <section className="route-foundation"><span className="eyebrow">OVER PREDICTION</span><h2>Prediction state unavailable</h2><p>{error}</p><button type="button" className="text-action" onClick={() => { setLoading(true); void loadWindow(undefined, Boolean(token)) }}>Retry →</button></section>
  if (!windowState) return <section className="route-foundation"><h2>No prediction window is available.</h2></section>
  const prediction = windowState.ownPrediction
  const locked = windowState.status !== 'OPEN'
  const recentPrediction = windowState.recentResult?.ownPrediction
  const overBalls = legalBalls % 6
  return <section className="prediction-page">
    <div className="prediction-heading"><div><span className="eyebrow">PREDICT THE NEXT OVER</span><h2>Innings {windowState.innings} · Over {windowState.over}</h2></div><span className={`prediction-status ${locked ? 'is-locked' : 'is-open'}`}>{predictionStatusBadge(windowState.status)}</span></div>
    <p className="prediction-intro">Choose the batting team's total runs in this over, including extras. One prediction per over; submission closes at the first delivery.</p>
    {!token && !prediction && !locked && <p className="prediction-auth-note">Sign in to submit a prediction. <button className="text-action" onClick={() => openAuthWithReturn(go, '/matches/demo/predictions')}>Sign in →</button></p>}
    <div className="prediction-buckets">{(['0-5', '6-10', '11+'] as const).map((bucket) => <button key={bucket} type="button" className={`prediction-bucket${prediction?.bucket === bucket ? ' is-selected' : ''}`} disabled={!token || locked || Boolean(prediction) || submitting} onClick={() => void submit(bucket)}><span>{bucket}</span><small>{bucket === '0-5' ? 'LOW SCORING OVER' : bucket === '6-10' ? 'STEADY OVER' : 'HIGH SCORING OVER'}</small></button>)}</div>
    {submitting && <p className="prediction-feedback">Submitting your prediction…</p>}
    {error && <p className="prediction-error" role="alert">{error}</p>}
    {prediction && <div className="prediction-confirmation"><span className="eyebrow">YOUR PREDICTION</span><strong>{prediction.bucket}</strong><p>{predictionConfirmationText(windowState.status)}</p></div>}
    {!prediction && locked && <div className="prediction-confirmation"><span className="eyebrow">WINDOW CLOSED</span><strong>No prediction submitted</strong><p>Predictions close at the first delivery. Current over progress: {overBalls} / 6 legal balls.</p></div>}
    {windowState.status === 'ABANDONED' && <div className="prediction-pending"><span>OVER ABANDONED</span><strong>No points awarded</strong><p>The innings ended before this over produced a completed result.</p></div>}
    {locked && windowState.status !== 'SCORED' && windowState.status !== 'ABANDONED' && <div className="prediction-pending"><span>OVER IN PROGRESS</span><strong>{overBalls} / 6 legal balls</strong><p>Scoring is pending until the over completes. Wides and no-balls add runs without advancing the legal-ball count.</p></div>}
    {windowState.status === 'SCORED' && <div className="prediction-result"><span className="eyebrow">OVER RESULT</span><strong>{windowState.actualRuns} runs · {windowState.actualBucket}</strong>{prediction ? <p>{predictionOutcomeLabel(prediction.points)} · {prediction.points ?? 0} points</p> : <p>Your account did not submit a prediction for this over.</p>}<button className="text-action" onClick={() => go('/matches/demo/leaderboard')}>View leaderboard →</button></div>}
    {windowState.recentResult && !(windowState.status === 'SCORED' && windowState.recentResult.innings === windowState.innings && windowState.recentResult.over === windowState.over) && <div className="prediction-result"><span className="eyebrow">LAST COMPLETED · INNINGS {windowState.recentResult.innings} · OVER {windowState.recentResult.over}</span><strong>{windowState.recentResult.actualRuns} runs · {windowState.recentResult.actualBucket}</strong><p>{recentPrediction ? `${predictionOutcomeLabel(recentPrediction.points)} · ${recentPrediction.points ?? 0} points for your ${recentPrediction.bucket} prediction.` : 'No prediction was submitted from this account for that over.'}</p><button className="text-action" onClick={() => go('/matches/demo/leaderboard')}>View leaderboard →</button></div>}
    <p className="prediction-participants">{windowState.participationCount} {windowState.participationCount === 1 ? 'prediction' : 'predictions'} submitted</p>
  </section>
}

function LeaderboardView({ revision, currentUserId }: { revision: number; currentUserId: string | null }) {
  const [entries, setEntries] = useState<Awaited<ReturnType<typeof getLeaderboard>>['entries']>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [retryKey, setRetryKey] = useState(0)
  useEffect(() => {
    const controller = new AbortController(); setLoading(true)
    void getLeaderboard(controller.signal).then((result) => { setEntries(result.entries); setError(null) }).catch((cause) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Leaderboard is unavailable.') }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [revision, retryKey])
  return <section className="leaderboard-page"><span className="eyebrow">MATCH LEADERBOARD</span><h2>Prediction points</h2><p>Points update after completed overs are scored.</p>{loading && entries.length === 0 ? <div className="route-foundation"><h3>Loading leaderboard…</h3></div> : error && entries.length === 0 ? <div className="route-foundation"><h3>Leaderboard unavailable</h3><p>{error}</p><button type="button" className="text-action" onClick={() => setRetryKey((value) => value + 1)}>Retry →</button></div> : entries.length === 0 ? <div className="route-foundation"><h3>No scored predictions yet.</h3><p>The board will populate after a predicted over is completed.</p></div> : <div className="leaderboard-table-wrap" role="region" aria-label="Prediction leaderboard" tabIndex={0}><table className="leaderboard-table"><thead><tr><th>Rank</th><th>Fan</th><th>Points</th><th>Exact</th><th>Scored</th></tr></thead><tbody>{entries.map((entry) => {
    const isSelf = currentUserId !== null && entry.userId === currentUserId
    return <tr key={entry.userId} className={isSelf ? 'is-self' : ''}><td>#{entry.rank}</td><td title={entry.displayName}>{entry.displayName}{isSelf && <span className="chat-own-tag">YOU</span>}</td><td>{entry.points}</td><td>{entry.correctPredictions}</td><td>{entry.completedPredictions}</td></tr>
  })}</tbody></table></div>}{error && entries.length > 0 && <p className="prediction-error" role="alert">Leaderboard refresh failed: {error}</p>}</section>
}

function ScorecardView({ scorecard, error }: { scorecard?: ScorecardResponse; error: string | null }) {
  if (!scorecard) return <section className="route-foundation"><span className="eyebrow">PERSISTED SCORECARD</span><h2>{error ? 'Scorecard unavailable' : 'Loading scorecard…'}</h2><p>{error ?? 'Scorecard data is loading from the match service.'}</p></section>
  return <section className="scorecard-page"><span className="eyebrow">{scorecard.maxOvers}-OVER INNINGS · LIVE DELIVERY STREAM</span>{scorecard.innings.length === 0 ? <div className="route-foundation"><h3>No innings recorded yet.</h3><p>Batting and bowling figures appear once match play begins.</p></div> : scorecard.innings.map((innings) => {
    const visibleBatters = innings.batters.filter((batter) => batter.status !== 'yetToBat' || batter.playerId === innings.strikerId || batter.playerId === innings.nonStrikerId)
    return <section className="scorecard-innings" key={innings.inningsNumber}><SectionTitle kicker={`INNINGS ${innings.inningsNumber}${innings.target ? ` · TARGET ${innings.target}` : ''}`} title={`${innings.runs}/${innings.wickets}`} detail={`${innings.overs} OV · RR ${innings.runRate.toFixed(2)} · ${innings.status.toUpperCase()}`}/><h3>Batting</h3><div className="scorecard-table-wrap" role="region" aria-label={`Innings ${innings.inningsNumber} batting scorecard`} tabIndex={0}>{visibleBatters.length === 0 ? <p className="scorecard-empty">No batting figures recorded yet.</p> : <table className="scorecard-table"><thead><tr><th>Batter</th><th>Dismissal</th><th>R</th><th>B</th><th>4s</th><th>6s</th><th>SR</th></tr></thead><tbody>{visibleBatters.map((batter) => <tr key={batter.playerId} className={batter.playerId === innings.strikerId || batter.playerId === innings.nonStrikerId ? 'is-at-crease' : ''}><td title={batter.name}>{batter.name}{batter.playerId === innings.strikerId ? ' *' : ''}</td><td>{batter.dismissal?.description ?? (batter.status === 'out' ? 'out' : 'not out')}</td><td>{batter.runs}</td><td>{batter.ballsFaced}</td><td>{batter.fours}</td><td>{batter.sixes}</td><td>{batter.strikeRate.toFixed(2)}</td></tr>)}</tbody></table>}</div><h3>Bowling</h3><div className="scorecard-table-wrap" role="region" aria-label={`Innings ${innings.inningsNumber} bowling scorecard`} tabIndex={0}><table className="scorecard-table"><thead><tr><th>Bowler</th><th>O</th><th>M</th><th>R</th><th>W</th><th>Wd</th><th>Nb</th><th>Econ</th></tr></thead><tbody>{innings.bowlers.map((bowler) => <tr key={bowler.playerId}><td title={bowler.name}>{bowler.name}</td><td>{bowler.overs}</td><td>{bowler.maidens}</td><td>{bowler.runsConceded}</td><td>{bowler.wickets}</td><td>{bowler.wides}</td><td>{bowler.noBalls}</td><td>{bowler.economy.toFixed(2)}</td></tr>)}</tbody></table></div><p className="table-scroll-note" aria-hidden="true">Swipe horizontally on narrow screens to view all columns.</p></section>
  })}</section>
}

const askSuggestions = [
  'What is the current score?',
  'Who is the top scorer?',
  'Who has the best bowling figures?',
  'How many extras have been bowled?',
  'What happened on the last ball?',
]

function AskMatchView() {
  const [question, setQuestion] = useState('')
  const [submittedQuestion, setSubmittedQuestion] = useState<string | null>(null)
  const [result, setResult] = useState<AskMatchResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const runAsk = async (text: string) => {
    const trimmed = text.trim()
    if (trimmed.length < 2) {
      setError('Enter a question of at least 2 characters.')
      return
    }
    setLoading(true)
    setError(null)
    setSubmittedQuestion(trimmed)
    try {
      const response = await askMatch(trimmed)
      setResult(response)
    } catch (cause) {
      setResult(null)
      setError(cause instanceof Error ? cause.message : 'Unable to answer right now. Please try again.')
    } finally {
      setLoading(false)
    }
  }

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    void runAsk(question)
  }

  return <section className="ask-page" aria-labelledby="ask-heading">
    <div className="ask-panel">
      <div className="ask-header">
        <span className="eyebrow">GROUNDED IN PERSISTED MATCH DATA</span>
        <h2 id="ask-heading">Ask the Match</h2>
        <p>Ask factual questions about scores, wickets, overs, top scorers, bowling figures, extras, or recent deliveries. Unrecorded details are reported as unavailable.</p>
      </div>

      <div className="ask-suggestions" aria-label="Suggested questions">
        {askSuggestions.map((item) => <button key={item} type="button" className="ask-chip" disabled={loading} onClick={() => { setQuestion(item); void runAsk(item) }}>{item}</button>)}
      </div>

      <form className="ask-field" onSubmit={handleSubmit}>
        <label htmlFor="ask-question-input" className="sr-only">Your match question</label>
        <input
          id="ask-question-input"
          value={question}
          maxLength={300}
          disabled={loading}
          onChange={(event) => { setQuestion(event.target.value); if (error) setError(null) }}
          placeholder="Ask about score, top scorer, bowling figures…"
        />
        <button type="submit" disabled={loading || question.trim().length < 2} aria-label={loading ? 'Asking match assistant' : 'Send question'}>
          {loading ? '…' : '↑'}
        </button>
      </form>

      {loading && <div className="ask-response ask-response--loading" role="status" aria-live="polite">
        <span className="eyebrow">CHECKING RECORDED FACTS</span>
        {submittedQuestion && <p className="ask-question">“{submittedQuestion}”</p>}
        <p>Computing answer from persisted match data…</p>
      </div>}

      {!loading && error && <div className="ask-response ask-response--error" role="alert">
        <span className="eyebrow">REQUEST FAILED</span>
        <p>{error}</p>
        {submittedQuestion && <button type="button" className="text-action" onClick={() => void runAsk(submittedQuestion)}>Retry →</button>}
      </div>}

      {!loading && !error && result && <div className={`ask-response${!result.dataAvailable ? ' ask-response--unavailable' : ''}`}>
        <div className="ask-response-meta">
          <span className={`commentary-tag${result.source === 'ai' ? ' is-ai' : ''}`}>
            {result.source === 'ai' ? 'AI · GROUNDED' : result.source === 'unavailable' ? 'DATA UNAVAILABLE' : 'MATCH FACTS'}
          </span>
        </div>
        {submittedQuestion && <p className="ask-question">“{submittedQuestion}”</p>}
        <p className="ask-answer">{result.answer}</p>
      </div>}

      {!loading && !error && !result && <div className="ask-empty">
        <p>Pick a suggestion above or ask a question about the recorded match state.</p>
      </div>}
    </div>
  </section>
}

function ChatView({ connection, liveMessages, readyRevision, resetRevision, go }: { connection: MatchConnectionStatus; liveMessages: ChatMessageRecord[]; readyRevision: number; resetRevision: number; go: (path: string) => void }) {
  const [messages, setMessages] = useState<ChatMessageRecord[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [submitError, setSubmitError] = useState<{ kind: 'moderation' | 'rate_limit' | 'auth' | 'unavailable'; message: string; retryable: boolean } | null>(null)
  const [cooldownSeconds, setCooldownSeconds] = useState(0)
  const [token, setToken] = useState<string | null>(() => (typeof localStorage === 'undefined' ? null : localStorage.getItem('krikbuzz-token')))
  const [currentUserId, setCurrentUserId] = useState<string | null>(() => {
    if (typeof localStorage === 'undefined') return null
    const raw = localStorage.getItem('krikbuzz-user')
    if (!raw) return null
    try { return (JSON.parse(raw) as { id?: string }).id ?? null } catch { return null }
  })
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const shouldStickToBottom = useRef(true)
  const latestMessageIdRef = useRef<string | undefined>(undefined)

  useEffect(() => {
    latestMessageIdRef.current = messages.at(-1)?.id
  }, [messages])

  const clearSession = () => {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('krikbuzz-token')
      localStorage.removeItem('krikbuzz-user')
    }
    setToken(null)
    setCurrentUserId(null)
  }

  useEffect(() => {
    if (!token || currentUserId) return
    const controller = new AbortController()
    void getCurrentUser(token, controller.signal).then((user) => {
      if (controller.signal.aborted) return
      setCurrentUserId(user.id)
      if (typeof localStorage !== 'undefined') localStorage.setItem('krikbuzz-user', JSON.stringify(user))
    }).catch((cause) => {
      if (!controller.signal.aborted && cause instanceof ApiError && cause.status === 401) clearSession()
    })
    return () => controller.abort()
  }, [token, currentUserId])

  const fetchInitial = async (signal?: AbortSignal) => {
    setLoading(true)
    setLoadError(null)
    try {
      const history = await getChatHistory({ limit: 50, signal })
      if (signal?.aborted) return
      setMessages((previous) => mergeChatMessages(previous, history.messages))
      setHasMore(history.hasMore)
    } catch (cause) {
      if (!signal?.aborted) setLoadError(cause instanceof Error ? cause.message : 'Chat history could not be loaded.')
    } finally {
      if (!signal?.aborted) setLoading(false)
    }
  }

  useEffect(() => {
    if (resetRevision === 0) return
    setMessages([])
    setHasMore(false)
    latestMessageIdRef.current = undefined
    const controller = new AbortController()
    void fetchInitial(controller.signal)
    return () => controller.abort()
  }, [resetRevision])

  useEffect(() => {
    const controller = new AbortController()
    void fetchInitial(controller.signal)
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (liveMessages.length === 0) return
    setMessages((previous) => mergeChatMessages(previous, liveMessages))
  }, [liveMessages])

  useEffect(() => {
    if (readyRevision === 0) return
    const controller = new AbortController()
    const after = latestMessageIdRef.current
    void getChatHistory({ limit: 50, ...(after ? { after } : {}), signal: controller.signal }).then((history) => {
      if (controller.signal.aborted) return
      setMessages((previous) => mergeChatMessages(previous, history.messages))
      if (!after) setHasMore(history.hasMore)
    }).catch(() => undefined)
    return () => controller.abort()
  }, [readyRevision])

  useEffect(() => {
    if (cooldownSeconds <= 0) return
    const timer = window.setTimeout(() => setCooldownSeconds((value) => Math.max(0, value - 1)), 1_000)
    return () => window.clearTimeout(timer)
  }, [cooldownSeconds])

  useEffect(() => {
    const viewport = viewportRef.current
    if (viewport && shouldStickToBottom.current) {
      viewport.scrollTop = viewport.scrollHeight
    }
  }, [messages.length])

  const handleViewportScroll = () => {
    const viewport = viewportRef.current
    if (!viewport) return
    shouldStickToBottom.current = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 64
  }

  const loadOlder = async () => {
    const oldest = messages[0]
    if (!oldest || loadingOlder) return
    setLoadingOlder(true)
    setLoadError(null)
    const viewport = viewportRef.current
    const previousScrollHeight = viewport?.scrollHeight ?? 0
    try {
      const history = await getChatHistory({ limit: 50, before: oldest.id })
      shouldStickToBottom.current = false
      setMessages((previous) => mergeChatMessages(history.messages, previous))
      setHasMore(history.hasMore)
      requestAnimationFrame(() => {
        if (viewport) viewport.scrollTop = viewport.scrollHeight - previousScrollHeight
      })
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : 'Older messages could not be loaded.')
    } finally {
      setLoadingOlder(false)
    }
  }

  const sendDraft = async () => {
    const text = draft.trim()
    if (!token) { openAuthWithReturn(go, '/matches/demo/chat'); return }
    if (!text || sending || cooldownSeconds > 0) return
    setSending(true)
    setSubmitError(null)
    try {
      const created = await postChatMessage(text, token)
      shouldStickToBottom.current = true
      setMessages((previous) => mergeChatMessages(previous, [created]))
      setDraft('')
      inputRef.current?.focus()
    } catch (cause) {
      if (cause instanceof ApiError) {
        if (cause.status === 401) {
          clearSession()
          setSubmitError({ kind: 'auth', message: 'Your session expired. Sign in again to post this message.', retryable: false })
        } else if (cause.status === 422) {
          setSubmitError({ kind: 'moderation', message: cause.message, retryable: false })
        } else if (cause.status === 429) {
          const seconds = Math.max(1, Math.ceil((cause.retryAfterMs ?? 10_000) / 1_000))
          setCooldownSeconds(seconds)
          setSubmitError({ kind: 'rate_limit', message: cause.message, retryable: false })
        } else {
          setSubmitError({ kind: 'unavailable', message: cause.message, retryable: true })
        }
      } else {
        setSubmitError({ kind: 'unavailable', message: 'Network error. Your message was not sent.', retryable: true })
      }
      inputRef.current?.focus()
    } finally {
      setSending(false)
    }
  }

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    void sendDraft()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      void sendDraft()
    }
  }

  const remainingChars = 500 - draft.length
  return <section className="chat-page" aria-labelledby="chat-heading">
    <div className="chat-panel">
      <header className="chat-header">
        <div>
          <span className="eyebrow">MODERATED MATCH ROOM</span>
          <h2 id="chat-heading">Fan chat</h2>
        </div>
        <span className={`connection-state connection-state--${connection}`}>
          <span className="connection-dot" />
          {connectionLabel(connection, null, false)}
        </span>
      </header>

      <div className="chat-viewport" ref={viewportRef} onScroll={handleViewportScroll} role="log" aria-live="polite" aria-label="Match chat messages">
        {hasMore && messages.length > 0 && <div className="chat-older">
          <button type="button" className="text-action" disabled={loadingOlder} onClick={() => void loadOlder()}>
            {loadingOlder ? 'Loading older messages…' : 'Load older messages'}
          </button>
        </div>}

        {loading && messages.length === 0 ? <div className="chat-state">
          <p>Loading chat history…</p>
        </div> : loadError && messages.length === 0 ? <div className="chat-state chat-state--error" role="alert">
          <p>{loadError}</p>
          <button type="button" className="text-action" onClick={() => void fetchInitial()}>Retry →</button>
        </div> : messages.length === 0 ? <div className="chat-state">
          <strong>No messages yet.</strong>
          <p>Messages appear here once checked by moderation and saved for this match.</p>
        </div> : <ol className="chat-list">
          {messages.map((message) => {
            const own = currentUserId !== null && message.author.id === currentUserId
            return <li key={message.id} className={`chat-message${own ? ' is-own' : ''}`}>
              <div className="chat-message-meta">
                <strong>{message.author.name}{own && <span className="chat-own-tag">YOU</span>}</strong>
                <time dateTime={message.createdAt}>{formatChatTime(message.createdAt)}</time>
              </div>
              <p>{message.text}</p>
            </li>
          })}
        </ol>}
        {loadError && messages.length > 0 && <div className="chat-inline-error" role="alert">
          <span>{loadError}</span>
          <button type="button" className="text-action" onClick={() => void (hasMore ? loadOlder() : fetchInitial())}>Retry</button>
        </div>}
      </div>

      {token ? <form className="chat-composer" onSubmit={handleSubmit}>
        <label htmlFor="chat-input" className="sr-only">Send a message to match chat</label>
        <div className="chat-composer-row">
          <textarea
            id="chat-input"
            ref={inputRef}
            rows={2}
            maxLength={500}
            value={draft}
            disabled={sending}
            placeholder="Share a thought on the match…"
            onChange={(event) => {
              setDraft(event.target.value)
              if (submitError?.kind === 'moderation') setSubmitError(null)
            }}
            onKeyDown={handleKeyDown}
            aria-describedby={submitError ? 'chat-error-note' : 'chat-helper-note'}
          />
          <button
            className="button-primary chat-send"
            type="submit"
            disabled={sending || cooldownSeconds > 0 || !draft.trim()}
            aria-label={sending ? 'Sending message' : 'Send message'}
          >
            {sending ? 'Sending…' : cooldownSeconds > 0 ? `${cooldownSeconds}s` : 'Send'}
          </button>
        </div>
        <div className="chat-composer-meta">
          {submitError ? <p id="chat-error-note" className={`chat-feedback chat-feedback--${submitError.kind}`} role="alert">
            <span>{submitError.message}{submitError.kind === 'rate_limit' && cooldownSeconds > 0 ? ` Retry in ${cooldownSeconds}s.` : ''}</span>
            {submitError.retryable && <button type="button" className="text-action" onClick={() => void sendDraft()}>Retry</button>}
          </p> : <p id="chat-helper-note" className="chat-helper">Checked by moderation before posting · 5 messages / 10s</p>}
          <span className={`chat-count${remainingChars <= 50 ? ' is-low' : ''}`}>{draft.length}/500</span>
        </div>
      </form> : <div className="chat-signin">
        <div>
          <strong>Sign in to join the conversation</strong>
          <p>{submitError?.kind === 'auth' ? submitError.message : 'Messages are moderated before appearing to other fans.'}</p>
        </div>
        <button type="button" className="button-primary" onClick={() => openAuthWithReturn(go, '/matches/demo/chat')}>Sign in</button>
      </div>}
    </div>
  </section>
}

function AuthPage({ signup, go, onAuthenticated }: { signup: boolean; go: (path: string) => void; onAuthenticated: (user: StoredUser) => void }) {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setError(null)
    try {
      const result = await authenticate({ name, email, password, signup })
      localStorage.setItem('krikbuzz-token', result.token)
      localStorage.setItem('krikbuzz-user', JSON.stringify(result.user))
      onAuthenticated(result.user)
      const returnTo = typeof sessionStorage === 'undefined' ? null : sessionStorage.getItem('krikbuzz-return-to')
      if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem('krikbuzz-return-to')
      go(returnTo && returnTo.startsWith('/') ? returnTo : '/matches/demo/predictions')
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Account request failed.') }
    finally { setBusy(false) }
  }
  return <main id="main-content" className="page auth-page"><div className="auth-panel"><span className="eyebrow">KRIKBUZZ LIVE</span><h1>{signup ? 'Join the match.' : 'Welcome back.'}</h1><p>Sign in to make predictions and join moderated match chat.</p><form onSubmit={(event) => void submit(event)} aria-describedby={error ? 'auth-error' : undefined}>{signup && <label>Name<input autoComplete="name" placeholder="Your name" maxLength={80} required value={name} onChange={(event) => setName(event.target.value)} /></label>}<label>Email address<input type="email" autoComplete="email" placeholder="you@example.com" required value={email} onChange={(event) => setEmail(event.target.value)} /></label><label>Password<input type="password" autoComplete={signup ? 'new-password' : 'current-password'} placeholder="••••••••" minLength={8} required value={password} onChange={(event) => setPassword(event.target.value)} /></label>{error && <p id="auth-error" className="prediction-error" role="alert">{error}</p>}<button className="button-primary" type="submit" disabled={busy}>{busy ? 'Please wait…' : signup ? 'Create account' : 'Log in'}</button></form><p className="auth-switch">{signup ? 'Already a member?' : 'New to the match?'} <button type="button" onClick={() => go(signup ? '/login' : '/signup')}>{signup ? 'Log in' : 'Sign up'}</button></p></div></main>
}

function ProfilePage({ user, go, onSignOut }: { user: StoredUser | null; go: (path: string) => void; onSignOut: () => void }) {
  const [verifiedUser, setVerifiedUser] = useState<StoredUser | null>(user)
  const [checking, setChecking] = useState(false)
  useEffect(() => {
    const token = typeof localStorage === 'undefined' ? null : localStorage.getItem('krikbuzz-token')
    if (!token) { setVerifiedUser(null); return }
    const controller = new AbortController()
    setChecking(true)
    void getCurrentUser(token, controller.signal).then((fresh) => {
      if (controller.signal.aborted) return
      setVerifiedUser(fresh)
      localStorage.setItem('krikbuzz-user', JSON.stringify(fresh))
    }).catch((cause) => {
      if (!controller.signal.aborted && cause instanceof ApiError && cause.status === 401) {
        onSignOut()
        setVerifiedUser(null)
      }
    }).finally(() => { if (!controller.signal.aborted) setChecking(false) })
    return () => controller.abort()
  }, [user?.id])

  if (!verifiedUser) {
    return <main id="main-content" className="page route-foundation"><span className="eyebrow">YOUR KRIKBUZZ</span><h2>Profile</h2><p>{checking ? 'Checking your session…' : 'Sign in to submit over predictions, appear on the leaderboard, and join moderated fan chat.'}</p><div className="profile-actions"><button type="button" className="button-primary" onClick={() => go('/login')}>Log in</button><button type="button" className="button-secondary" onClick={() => go('/signup')}>Create account</button></div></main>
  }
  return <main id="main-content" className="page profile-page"><section className="profile-panel" aria-labelledby="profile-heading"><span className="eyebrow">SIGNED IN</span><h1 id="profile-heading">{verifiedUser.name}</h1><dl className="profile-details"><div><dt>Email</dt><dd>{verifiedUser.email || '—'}</dd></div><div><dt>Role</dt><dd>{verifiedUser.role === 'admin' ? 'Admin' : 'Fan'}</dd></div></dl><div className="profile-links"><button type="button" className="side-action" onClick={() => go('/matches/demo/predictions')}>Over predictions <span>Open →</span></button><button type="button" className="side-action" onClick={() => go('/matches/demo/leaderboard')}>Leaderboard <span>View →</span></button><button type="button" className="side-action" onClick={() => go('/matches/demo/chat')}>Fan chat <span>Open →</span></button></div><div className="profile-actions"><button type="button" className="button-secondary" onClick={() => { onSignOut(); go('/') }}>Sign out</button></div></section></main>
}

export function App() {
  const [path, setPath] = useState(currentPath)
  const [user, setUser] = useState<StoredUser | null>(() => readStoredUser())
  useEffect(() => { const pop = () => setPath(currentPath()); window.addEventListener('popstate', pop); return () => window.removeEventListener('popstate', pop) }, [])
  const go = (next: string) => navigate(next, setPath)
  const signOut = () => {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('krikbuzz-token')
      localStorage.removeItem('krikbuzz-user')
    }
    setUser(null)
  }
  const title = path === '/' ? 'Matches'
    : path === '/login' ? 'Log in'
      : path === '/signup' ? 'Sign up'
        : path === '/profile' ? 'Profile'
          : path.endsWith('/scorecard') ? 'Scorecard'
            : path.endsWith('/predictions') ? 'Predictions'
              : path.endsWith('/leaderboard') ? 'Leaderboard'
                : path.endsWith('/chat') ? 'Fan chat'
                  : path.endsWith('/ask') ? 'Ask the Match'
                    : 'Match centre'
  useEffect(() => { document.title = `${title} — Krikbuzz Live` }, [title])
  return <div className="app-shell"><Header path={path} go={go} user={user} />
    {path === '/' ? <MatchDiscovery onOpen={go} /> : path === '/matches/demo' || path.startsWith('/matches/demo/') ? <MatchLayout path={path} go={go} currentUser={user} /> : path.startsWith('/matches/') ? <main id="main-content" className="page route-foundation"><span className="eyebrow">MATCH NOT AVAILABLE</span><h2>This match is not available.</h2><p>Live match-centre data is only available for the simulated demo match right now. Return to live matches to follow active play.</p><div className="profile-actions"><button type="button" className="button-primary" onClick={() => go('/')}>← Back to live matches</button><button type="button" className="button-secondary" onClick={() => go('/matches/demo')}>Open demo match →</button></div></main> : path === '/login' || path === '/signup' ? <AuthPage signup={path === '/signup'} go={go} onAuthenticated={setUser} /> : path === '/profile' ? <ProfilePage user={user} go={go} onSignOut={signOut} /> : <main id="main-content" className="page route-foundation"><span className="eyebrow">PAGE NOT FOUND</span><h2>This over is empty.</h2><button className="text-action" onClick={() => go('/')}>← Back to matches</button></main>}
    <nav className="mobile-nav" aria-label="Mobile navigation"><AppLink route={primary[0]} active={path === '/'} onClick={() => go('/')} /><AppLink route={primary[1]} active={path === '/matches/demo' || path.startsWith('/matches/demo/')} onClick={() => go('/matches/demo')} /><button type="button" className={`mobile-profile${path === '/profile' ? ' is-active' : ''}`} aria-current={path === '/profile' ? 'page' : undefined} onClick={() => go('/profile')}><span aria-hidden="true">◉</span><span>Profile</span></button></nav>
  </div>
}

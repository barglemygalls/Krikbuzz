import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import type {
  AskMatchResponse,
  BallCommentaryRecord,
  BallDelivery,
  ChatMessageRecord,
  InningsScorecard,
  InningsSummaryResponse,
  LeaderboardEntry,
  PredictionBucket,
  PredictionWindowResponse,
  ScorecardResponse,
} from '../../shared/match-contract'
import { MatchDiscovery } from '../features/matches/MatchDiscovery'
import {
  ApiError,
  askMatch,
  authenticate,
  getBallPage,
  getChatHistory,
  getCurrentUser,
  getDemoMatch,
  getInningsSummary,
  getLeaderboard,
  getPredictionWindow,
  getScorecard,
  postChatMessage,
  submitPrediction,
  type MatchDetailResponse,
} from '../features/matches/matchCentreApi'
import {
  WicketNotifier,
  getWicketAlertsEnabled,
  getWicketNotificationPermission,
  requestWicketNotificationPermission,
  setWicketAlertsEnabled,
  type WicketNotificationPermission,
} from '../features/matches/notifications'
import { clearMatchCache, formatCachedTime, loadMatchCache, saveMatchCache } from '../features/matches/offlineCache'
import { findMissingCommentarySince, mergeCommentaryFromBalls } from '../features/matches/stream/event-processor'
import { MatchStreamClient, type MatchConnectionStatus } from '../features/matches/stream/match-stream-client'
import {
  IconAlert,
  IconArrowLeft,
  IconArrowRight,
  IconAsk,
  IconBell,
  IconBellOff,
  IconChat,
  IconCheck,
  IconDatabase,
  IconEye,
  IconEyeOff,
  IconLeaderboard,
  IconLive,
  IconLock,
  IconMatches,
  IconPredict,
  IconRefresh,
  IconScorecard,
  IconSend,
  IconShield,
  IconUser,
  IconWifiOff,
  IconX,
} from './icons'

interface RouteItem { path: string; label: string; icon: ReactNode }
interface StoredUser { id: string; name: string; email?: string; role: 'fan' | 'admin' }
interface WicketToast { id: string; title: string; body: string }

const primaryRoutes: RouteItem[] = [
  { path: '/', label: 'Matches', icon: <IconMatches size={16} /> },
  { path: '/matches/demo', label: 'Match centre', icon: <IconLive size={16} /> },
]

const matchSections: RouteItem[] = [
  { path: '/matches/demo', label: 'Overview', icon: <IconLive size={15} /> },
  { path: '/matches/demo/scorecard', label: 'Scorecard', icon: <IconScorecard size={15} /> },
  { path: '/matches/demo/predictions', label: 'Predict', icon: <IconPredict size={15} /> },
  { path: '/matches/demo/leaderboard', label: 'Leaderboard', icon: <IconLeaderboard size={15} /> },
  { path: '/matches/demo/chat', label: 'Fan chat', icon: <IconChat size={15} /> },
]

function readStoredUser(): StoredUser | null {
  if (typeof localStorage === 'undefined') return null
  const raw = localStorage.getItem('krikbuzz-user')
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<StoredUser>
    return parsed?.id && parsed?.name && parsed?.role ? { id: parsed.id, name: parsed.name, email: parsed.email, role: parsed.role } : null
  } catch {
    return null
  }
}

function currentPath() { return window.location.pathname || '/' }

function navigate(path: string, setPath: (value: string) => void) {
  if (window.location.pathname !== path) window.history.pushState({}, '', path)
  setPath(path)
  window.scrollTo({ top: 0, behavior: 'auto' })
}

function teamInitials(name: string): string {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase()
}

function NavButton({ route, active, onClick }: { route: RouteItem; active: boolean; onClick: () => void }) {
  return (
    <button type="button" className={`nav-link${active ? ' is-active' : ''}`} aria-current={active ? 'page' : undefined} onClick={onClick}>
      <span className="nav-icon" aria-hidden="true">{route.icon}</span>
      <span>{route.label}</span>
    </button>
  )
}

function BrandMark() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <i className="b1" />
      <i className="b2" />
      <i className="b3" />
    </span>
  )
}

function Header({ path, go, user }: { path: string; go: (path: string) => void; user: StoredUser | null }) {
  const initial = user?.name.trim()[0]?.toUpperCase()
  const onMatchCentre = path === '/matches/demo' || path.startsWith('/matches/demo/')
  return (
    <header className="topbar">
      <a className="skip-link" href="#main-content">Skip to main content</a>
      <button type="button" className="brand" onClick={() => go('/')} aria-label="Krikbuzz Live home">
        <BrandMark />
        <span className="brand-word">KRIK<span className="brand-light">BUZZ</span></span>
        <span className="brand-live">LIVE</span>
      </button>
      <nav className="desktop-nav" aria-label="Primary">
        <NavButton route={primaryRoutes[0]} active={path === '/'} onClick={() => go('/')} />
        <NavButton route={primaryRoutes[1]} active={onMatchCentre} onClick={() => go('/matches/demo')} />
      </nav>
      <div className="topbar-end">
        {user ? (
          <button
            type="button"
            className="avatar-pill is-signed-in"
            aria-label={`Profile: ${user.name}`}
            onClick={() => go('/profile')}
          >
            <span className="avatar-circle" aria-hidden="true">{initial}</span>
            <span className="avatar-label">{user.name.split(' ')[0]}</span>
          </button>
        ) : (
          <div className="topbar-auth">
            <button type="button" className="topbar-text-btn" onClick={() => go('/login')}>Log in</button>
            <button type="button" className="topbar-cta-btn" onClick={() => go('/signup')}>Sign up</button>
          </div>
        )}
      </div>
    </header>
  )
}

function SectionTitle({ kicker, title, detail }: { kicker?: string; title: string; detail?: string }) {
  return (
    <div className="section-head">
      <div>
        {kicker && <span className="eyebrow">{kicker}</span>}
        <h2>{title}</h2>
      </div>
      {detail && <span className="section-detail">{detail}</span>}
    </div>
  )
}

interface DemoData {
  match: MatchDetailResponse
  scorecard: ScorecardResponse
  balls: BallDelivery[]
  commentaryBySeq: Record<number, BallCommentaryRecord>
}

function mergeScorecard(previous: ScorecardResponse, incoming: ScorecardResponse): ScorecardResponse {
  if (incoming.generation !== undefined && previous.generation !== undefined && incoming.generation !== previous.generation) {
    return { ...incoming, innings: [...incoming.innings].sort((a, b) => a.inningsNumber - b.inningsNumber) }
  }
  const innings = new Map(previous.innings.map((item) => [item.inningsNumber, item]))
  for (const item of incoming.innings) innings.set(item.inningsNumber, item)
  const generation = incoming.generation ?? previous.generation
  return {
    ...incoming,
    ...(generation !== undefined ? { generation } : {}),
    lastSequence: Math.max(previous.lastSequence, incoming.lastSequence),
    innings: [...innings.values()].sort((a, b) => a.inningsNumber - b.inningsNumber),
  }
}

function matchFromScorecard(match: MatchDetailResponse, scorecard: ScorecardResponse): MatchDetailResponse {
  const isReset = scorecard.generation !== undefined && scorecard.lastSequence < (match.lastSequence ?? 0)
  const newest = new Map<string, InningsScorecard>()
  for (const innings of [...scorecard.innings].sort((a, b) => a.inningsNumber - b.inningsNumber)) {
    newest.set(innings.battingTeamId, innings)
  }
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
      return innings
        ? { ...team, score: { runs: innings.runs, wickets: innings.wickets, overs: innings.overs, runRate: innings.runRate } }
        : { ...team, score: undefined }
    }) as MatchDetailResponse['teams'],
  }
}

function useDemoData(onWicket?: (toast: WicketToast) => void) {
  const [data, setData] = useState<DemoData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [connection, setConnection] = useState<MatchConnectionStatus>('connecting')
  const [isCached, setIsCached] = useState(false)
  const [cachedAt, setCachedAt] = useState<string | null>(null)
  const [predictionRevision, setPredictionRevision] = useState(0)
  const [chatReadyRevision, setChatReadyRevision] = useState(0)
  const [resetRevision, setResetRevision] = useState(0)
  const [retryToken, setRetryToken] = useState(0)
  const [liveChatMessages, setLiveChatMessages] = useState<ChatMessageRecord[]>([])
  const dataRef = useRef<DemoData | null>(null)
  const notifierRef = useRef<WicketNotifier>(new WicketNotifier())
  const onWicketRef = useRef(onWicket)
  useEffect(() => { onWicketRef.current = onWicket }, [onWicket])
  useEffect(() => { dataRef.current = data }, [data])

  // Persist latest live snapshot for offline scorecard access
  useEffect(() => {
    if (!data || isCached) return
    saveMatchCache('demo', data)
  }, [data, isCached])

  useEffect(() => {
    let active = true
    let stream: MatchStreamClient | undefined
    const controller = new AbortController()
    const initialize = async () => {
      setLoading(true)
      try {
        const [match, scorecard] = await Promise.all([getDemoMatch(controller.signal), getScorecard(controller.signal)])
        const history = await getBallPage(Math.max(0, scorecard.lastSequence - 24), 24, controller.signal)
        if (!active) return
        const initialCommentary: Record<number, BallCommentaryRecord> = {}
        for (const item of history.balls) {
          if (item.commentary) initialCommentary[item.seq] = item.commentary
        }
        const initialData: DemoData = { match: matchFromScorecard(match, scorecard), scorecard, balls: history.balls.slice(-24), commentaryBySeq: initialCommentary }
        setData(initialData)
        setIsCached(false)
        setCachedAt(null)
        setError(null)
        saveMatchCache('demo', initialData)

        stream = new MatchStreamClient({
          matchId: 'demo',
          initialSequence: scorecard.lastSequence,
          initialGeneration: scorecard.generation,
          source: {
            history: async (since, limit) => (await getBallPage(since, Math.min(limit, 200), controller.signal)).balls,
            snapshot: () => getScorecard(controller.signal),
          },
          onDelivery: (event) => {
            if (!active) return
            setIsCached(false)
            setCachedAt(null)
            const generation = dataRef.current?.scorecard.generation ?? 1
            if (event.wickets && event.wickets.length > 0) {
              const wicket = event.wickets[0] as { kind?: string; dismissedBatterId?: string } | undefined
              const batter = event.score?.batters.find((b) => b.playerId === (wicket?.dismissedBatterId ?? event.batterId))?.name ?? 'Batter'
              const bowler = event.score?.bowlers.find((b) => b.playerId === event.bowlerId)?.name ?? 'Bowler'
              const scoreText = event.score ? `${event.score.runs}/${event.score.wickets}` : ''
              const title = `WICKET · ${event.innings}.${event.over}.${event.ball}`
              const body = `${bowler} dismisses ${batter}${wicket?.kind ? ` (${wicket.kind})` : ''}${scoreText ? `. Score ${scoreText}` : ''}.`
              notifierRef.current.notify({ generation, seq: event.seq, title, body })
              onWicketRef.current?.({ id: `${generation}:${event.seq}`, title, body })
            }
            setData((previous) => {
              if (!previous) return previous
              const bySequence = new Map([...previous.balls, event].map((ball) => [ball.seq, ball]))
              const commentaryBySeq = event.commentary ? { ...previous.commentaryBySeq, [event.seq]: event.commentary } : previous.commentaryBySeq
              const scorecardNext = event.score
                ? mergeScorecard(previous.scorecard, {
                    matchId: 'demo',
                    maxOvers: event.maxOvers,
                    currentInnings: event.currentInnings,
                    lastSequence: event.seq,
                    generation: previous.scorecard.generation,
                    status: 'live',
                    innings: [event.score, ...(event.nextInnings ? [event.nextInnings] : [])],
                  })
                : previous.scorecard
              return {
                match: matchFromScorecard(previous.match, scorecardNext),
                scorecard: scorecardNext,
                balls: [...bySequence.values()].sort((a, b) => a.seq - b.seq).slice(-24),
                commentaryBySeq,
              }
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
          onStatus: (nextStatus) => {
            setConnection(nextStatus)
            if (nextStatus === 'live') {
              setIsCached(false)
              setCachedAt(null)
            }
          },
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
            notifierRef.current.clearForReset()
            clearMatchCache('demo')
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
            setIsCached(false)
            setCachedAt(null)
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
        if (active && !controller.signal.aborted) {
          const cached = loadMatchCache('demo')
          if (cached) {
            setData({ match: cached.match, scorecard: cached.scorecard, balls: cached.balls, commentaryBySeq: cached.commentaryBySeq })
            setIsCached(true)
            setCachedAt(cached.savedAt)
            setConnection('offline')
            setError(null)
          } else {
            setError(cause instanceof Error ? cause.message : 'Match data is unavailable.')
          }
        }
      } finally {
        if (active) setLoading(false)
      }
    }
    void initialize()
    return () => { active = false; stream?.stop(); controller.abort() }
  }, [retryToken])

  const retryLive = () => setRetryToken((v) => v + 1)

  return { data, error, loading, connection, isCached, cachedAt, retryLive, predictionRevision, liveChatMessages, chatReadyRevision, resetRevision }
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

function ballBadgeInfo(ball: BallDelivery): { label: string; kind: 'wicket' | 'four' | 'six' | 'extra' | 'dot' | 'run' } {
  if (ball.wickets?.length) return { label: 'W', kind: 'wicket' }
  if (ball.deliveryType === 'wide') return { label: `${ball.extraRuns > 1 ? ball.extraRuns : ''}WD`, kind: 'extra' }
  if (ball.deliveryType === 'noBall') return { label: `${ball.totalRuns > 1 ? ball.totalRuns : ''}NB`, kind: 'extra' }
  if (ball.deliveryType === 'bye') return { label: `${ball.extraRuns}B`, kind: 'extra' }
  if (ball.deliveryType === 'legBye') return { label: `${ball.extraRuns}LB`, kind: 'extra' }
  if (ball.batterRuns === 6) return { label: '6', kind: 'six' }
  if (ball.batterRuns === 4) return { label: '4', kind: 'four' }
  if (ball.batterRuns === 0) return { label: '•', kind: 'dot' }
  return { label: String(ball.batterRuns), kind: 'run' }
}

function displayBall(ball: BallDelivery) {
  const wicket = ball.wickets?.[0] as { kind?: string } | undefined
  if (wicket) return `Wicket · ${wicket.kind ?? 'dismissal'}`
  if (ball.deliveryType === 'wide') return `Wide (+${ball.extraRuns})`
  if (ball.deliveryType === 'noBall') return `No-ball (+${ball.totalRuns})`
  if (ball.deliveryType === 'bye') return `Bye (+${ball.extraRuns})`
  if (ball.deliveryType === 'legBye') return `Leg-bye (+${ball.extraRuns})`
  if (ball.batterRuns === 0) return 'Dot ball'
  if (ball.batterRuns === 4) return 'FOUR'
  if (ball.batterRuns === 6) return 'SIX'
  return ball.batterRuns === 1 ? 'Single' : ball.batterRuns === 2 ? 'Two runs' : `${ball.batterRuns} runs`
}

function activeInnings(scorecard?: ScorecardResponse): InningsScorecard | undefined {
  if (!scorecard) return undefined
  return scorecard.innings.find((innings) => innings.inningsNumber === scorecard.currentInnings)
}

function streamStatusLabel(status: MatchConnectionStatus, isCached: boolean, error: string | null, loading: boolean) {
  if (isCached) return 'CACHED'
  if (error && !loading) return 'STREAM ERROR'
  return {
    connecting: 'CONNECTING',
    live: 'STREAM LIVE',
    reconnecting: 'RECONNECTING',
    recovering: 'CATCHING UP',
    offline: 'OFFLINE',
    error: 'STREAM ERROR',
  }[status]
}

function WicketAlertsToggle({ compact = false }: { compact?: boolean }) {
  const [permission, setPermission] = useState<WicketNotificationPermission>(() => getWicketNotificationPermission())
  const [enabled, setEnabled] = useState<boolean>(() => getWicketAlertsEnabled())
  const [busy, setBusy] = useState(false)

  if (permission === 'unsupported') {
    return compact ? null : <span className="alerts-unsupported">Browser notifications unsupported</span>
  }

  const isActive = permission === 'granted' && enabled

  const toggle = async () => {
    if (permission === 'denied') return
    if (isActive) {
      setWicketAlertsEnabled(false)
      setEnabled(false)
      return
    }
    setBusy(true)
    try {
      const next = await requestWicketNotificationPermission()
      setPermission(next)
      setEnabled(next === 'granted')
    } finally {
      setBusy(false)
    }
  }

  return (
    <button
      type="button"
      className={`alert-toggle${isActive ? ' is-on' : ''}${permission === 'denied' ? ' is-denied' : ''}`}
      disabled={busy || permission === 'denied'}
      aria-pressed={isActive}
      aria-label={isActive ? 'Disable wicket alerts' : permission === 'denied' ? 'Wicket alerts blocked by browser' : 'Enable wicket alerts'}
      onClick={() => void toggle()}
      title={permission === 'denied' ? 'Notifications are blocked in your browser settings.' : isActive ? 'Wicket notifications on — click to mute' : 'Get a browser alert when a wicket falls'}
    >
      {isActive ? <IconBell size={14} /> : <IconBellOff size={14} />}
      <span>{permission === 'denied' ? 'Alerts blocked' : isActive ? 'Wicket alerts on' : compact ? 'Alerts' : 'Wicket alerts'}</span>
    </button>
  )
}

function InningsSummaryCard({ inningsNumber, revision }: { inningsNumber?: number; revision: string }) {
  const [summary, setSummary] = useState<InningsSummaryResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    void getInningsSummary(inningsNumber, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) {
          setSummary(value)
          setError(false)
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true)
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [inningsNumber, revision])

  if (error && !summary) return null
  if (loading && !summary) {
    return (
      <section className="summary-strip summary-strip--loading" aria-busy="true" aria-label="Loading innings summary">
        <span className="sk-line sk-sm" />
        <div className="summary-grid">
          <div className="sk-block" />
          <div className="sk-block" />
          <div className="sk-block" />
        </div>
      </section>
    )
  }
  if (!summary) return null

  return (
    <section className="summary-strip" aria-labelledby={`summary-head-${summary.inningsNumber}`}>
      <div className="summary-top">
        <div>
          <span className="eyebrow">INNINGS {summary.inningsNumber} HIGHLIGHTS</span>
          <h3 id={`summary-head-${summary.inningsNumber}`}>{summary.headline}</h3>
        </div>
        <span className={`source-badge${summary.source === 'ai' ? ' is-ai' : ''}`}>
          {summary.source === 'ai' ? 'AI SUMMARY' : 'MATCH SUMMARY'}
        </span>
      </div>
      <div className="summary-grid">
        {summary.highlights.map((item, idx) => (
          <div key={`${item.kind}-${idx}`} className={`summary-item summary-item--${item.kind}`}>
            <span className="summary-item-label">{item.title}</span>
            <p>{item.detail}</p>
          </div>
        ))}
      </div>
    </section>
  )
}

function MatchLayout({ path, go, currentUser }: { path: string; go: (path: string) => void; currentUser: StoredUser | null }) {
  const [toast, setToast] = useState<WicketToast | null>(null)
  const { data, error, loading, connection, isCached, cachedAt, retryLive, predictionRevision, liveChatMessages, chatReadyRevision, resetRevision } = useDemoData(setToast)

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 5500)
    return () => window.clearTimeout(timer)
  }, [toast])

  const active = matchSections.find((item) => item.path === path)
  const current = activeInnings(data?.scorecard)
  const isCompleted = data?.scorecard.status === 'completed' || data?.match.status === 'completed'
  const matchStatus = isCompleted ? 'completed' : 'live'
  const resultText = data?.scorecard.resultText ?? data?.match.resultText
  const isStale = !isCached && (connection === 'offline' || connection === 'reconnecting' || connection === 'error')
  const latestBall = data?.balls.at(-1)
  const announcement = latestBall?.wickets?.length ? `Wicket on ${latestBall.innings}.${latestBall.over}.${latestBall.ball}. Score ${current ? `${current.runs} for ${current.wickets}` : ''}.` : ''

  // Compute current over balls for the iconic "This over" strip
  const thisOverBalls = useMemo(() => {
    if (!data?.balls.length || !current) return []
    const targetInnings = current.inningsNumber
    const currentOver = current.legalBalls > 0 && current.legalBalls % 6 === 0 && current.status === 'inProgress'
      ? Math.floor(current.legalBalls / 6) + 1
      : Math.max(1, Math.floor(Math.max(0, current.legalBalls - 1) / 6) + 1)
    const fromThisOver = data.balls.filter((ball) => ball.innings === targetInnings && ball.over === currentOver)
    if (fromThisOver.length > 0) return fromThisOver
    return data.balls.filter((ball) => ball.innings === targetInnings).slice(-6)
  }, [data?.balls, current])

  // Chase equation readout
  const chaseLine = useMemo(() => {
    if (!current || current.target === undefined || isCompleted || !data?.scorecard.maxOvers) return null
    const needed = Math.max(0, current.target - current.runs)
    const remaining = Math.max(0, data.scorecard.maxOvers * 6 - current.legalBalls)
    if (needed === 0) return null
    const rrr = remaining > 0 ? ((needed * 6) / remaining).toFixed(2) : '—'
    return `${needed} needed from ${remaining} ball${remaining === 1 ? '' : 's'} · RRR ${rrr}`
  }, [current, isCompleted, data?.scorecard.maxOvers])

  return (
    <main id="main-content" className="page match-page">
      <div className="sr-only" role="status" aria-live="polite">{announcement}</div>

      <div className="breadcrumb">
        <button type="button" onClick={() => go('/')}><IconArrowLeft size={13} /> Matches</button>
        <span aria-hidden="true">/</span>
        <span>Demo match</span>
      </div>

      <section className="score-hero" aria-labelledby="match-title">
        <div className="hero-match-pitch" aria-hidden="true" />
        <div className="match-meta-row">
          <div className="match-meta-left">
            <span className="demo-pill">
              <i aria-hidden="true" />
              DEMO · T{data?.scorecard.maxOvers ?? 5}
            </span>
            <span className={`status-pill status-pill--${matchStatus}`}>
              <i aria-hidden="true" />
              {isCompleted ? 'COMPLETED' : 'LIVE'}
            </span>
            <span className={`stream-pill stream-pill--${isCached ? 'cached' : connection}`}>
              {isCached ? <IconDatabase size={12} /> : connection === 'offline' ? <IconWifiOff size={12} /> : <span className="stream-dot" aria-hidden="true" />}
              {streamStatusLabel(connection, isCached, error, loading)}
            </span>
          </div>
          <WicketAlertsToggle compact />
        </div>

        {isCompleted && resultText && (
          <div className="result-banner" role="status">
            <strong>{resultText}</strong>
            <span>A fresh demo match will begin shortly.</span>
          </div>
        )}

        {isCached && (
          <div className="cached-banner" role="status">
            <IconWifiOff size={16} />
            <span>Showing cached scorecard saved at {cachedAt ? formatCachedTime(cachedAt) : 'earlier'}. Live updates paused until reconnected.</span>
            <button type="button" onClick={retryLive}><IconRefresh size={13} /> Retry live</button>
          </div>
        )}

        {isStale && !error && (
          <div className="stale-banner" role="status">
            <IconAlert size={16} />
            <span>
              {connection === 'offline'
                ? 'You are offline. Showing the last recorded score.'
                : connection === 'reconnecting'
                  ? 'Connection interrupted. Reconnecting to replay missed deliveries.'
                  : 'Stream error. Retrying automatically.'}
            </span>
          </div>
        )}

        <div className="score-hero-grid">
          <div className="score-hero-teams">
            <h1 id="match-title">{data?.match.title ?? 'Demo Match Centre'}</h1>
            <p className="score-hero-sub">
              {error
                ? `Match data unavailable: ${error}`
                : isCompleted && resultText
                  ? resultText
                  : chaseLine
                    ? chaseLine
                    : data
                      ? `${data.match.venue ?? 'Krikbuzz Demo Cup'} · ${current ? `Innings ${current.inningsNumber} · RR ${current.runRate.toFixed(2)}` : 'Waiting for first ball'}`
                      : loading
                        ? 'Loading persisted match state…'
                        : 'No match state available.'}
            </p>

            <div className="score-teams-row">
              {data?.match.teams.map((team, index) => (
                <div className={`score-team-chip${current?.battingTeamId === team.id && !isCompleted ? ' is-batting' : ''}`} key={team.id}>
                  <span className={`team-badge${index === 1 ? ' is-alt' : ''}`} aria-hidden="true">
                    {teamInitials(team.shortName || team.name)}
                  </span>
                  <div className="score-team-copy">
                    <strong title={team.name}>{team.name}</strong>
                    <small>{team.score ? `${team.score.runs}/${team.score.wickets ?? 0} · ${team.score.overs} ov` : 'Yet to bat'}</small>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="score-hero-figure">
            <span className="score-figure-label">{current ? `INNINGS ${current.inningsNumber}` : 'SCORE'}</span>
            <div className={`score-figure-main${current ? '' : ' is-empty'}`}>
              {current ? <>{current.runs}<em>/</em>{current.wickets}</> : '—'}
            </div>
            <div className="score-figure-meta">
              <span>OV <b>{current?.overs ?? '—'}</b></span>
              <span>RR <b>{current ? current.runRate.toFixed(2) : '—'}</b></span>
              {current?.target !== undefined && <span>TGT <b>{current.target}</b></span>}
            </div>
          </div>
        </div>

        {thisOverBalls.length > 0 && (
          <div className="this-over-bar" aria-label="Current over deliveries">
            <span className="this-over-label">THIS OVER</span>
            <div className="this-over-pills">
              {thisOverBalls.map((ball) => {
                const badge = ballBadgeInfo(ball)
                return (
                  <span key={ball.seq} className={`ball-chip ball-chip--${badge.kind}`} title={`${ball.innings}.${ball.over}.${ball.ball} · ${displayBall(ball)}`}>
                    {badge.label}
                  </span>
                )
              })}
            </div>
            {data?.match.lastSequence ? <span className="this-over-seq">SEQ {data.match.lastSequence}</span> : null}
          </div>
        )}
      </section>

      <nav className="match-tabs" aria-label="Match sections">
        {matchSections.map((item) => (
          <NavButton key={item.path} route={item} active={active?.path === item.path} onClick={() => go(item.path)} />
        ))}
        <button
          type="button"
          className={`ask-tab${path.endsWith('/ask') ? ' is-active' : ''}`}
          aria-current={path.endsWith('/ask') ? 'page' : undefined}
          onClick={() => go('/matches/demo/ask')}
        >
          <IconAsk size={15} />
          <span>Ask Match</span>
        </button>
      </nav>

      {path.endsWith('/ask') ? (
        <AskMatchView />
      ) : path.endsWith('/scorecard') ? (
        <ScorecardView scorecard={data?.scorecard} error={error} summaryKey={`${data?.scorecard.generation ?? 1}-${Math.floor((data?.match.lastSequence ?? 0) / 3)}`} />
      ) : path.endsWith('/predictions') ? (
        <PredictionsView revision={predictionRevision} legalBalls={current?.legalBalls ?? 0} go={go} />
      ) : path.endsWith('/leaderboard') ? (
        <LeaderboardView revision={predictionRevision} currentUserId={currentUser?.id ?? null} />
      ) : path.endsWith('/chat') ? (
        <ChatView connection={connection} liveMessages={liveChatMessages} readyRevision={chatReadyRevision} resetRevision={resetRevision} go={go} />
      ) : (
        <MatchOverview data={data} error={error} loading={loading} go={go} />
      )}

      {toast && (
        <div className="wicket-toast" role="status" aria-live="polite">
          <div className="wicket-toast-badge">W</div>
          <div className="wicket-toast-body">
            <strong>{toast.title}</strong>
            <p>{toast.body}</p>
          </div>
          <button type="button" aria-label="Dismiss wicket alert" onClick={() => setToast(null)}>
            <IconX size={15} />
          </button>
        </div>
      )}
    </main>
  )
}

function MatchOverview({ data, error, loading, go }: { data: DemoData | null; error: string | null; loading: boolean; go: (path: string) => void }) {
  const innings = activeInnings(data?.scorecard)
  const striker = innings?.batters.find((batter) => batter.playerId === innings.strikerId)
  const nonStriker = innings?.batters.find((batter) => batter.playerId === innings.nonStrikerId)
  const overIndex = innings ? (innings.status === 'complete' && innings.legalBalls > 0 && innings.legalBalls % 6 === 0 ? (innings.legalBalls / 6) - 1 : Math.floor(innings.legalBalls / 6)) : 0
  const currentBowler = innings?.bowlers[overIndex % Math.max(1, innings.bowlers.length)]

  const reversedBalls = useMemo(() => (data?.balls ? [...data.balls].reverse() : []), [data?.balls])
  const summaryKey = `${data?.scorecard.generation ?? 1}-${innings?.inningsNumber ?? 1}-${Math.floor((data?.match.lastSequence ?? 0) / 3)}-${data?.scorecard.status ?? 'live'}`

  return (
    <div className="overview-layout">
      <div className="overview-primary">
        {data && innings && !error && (
          <InningsSummaryCard inningsNumber={innings.inningsNumber} revision={summaryKey} />
        )}

        <section className="feed-section" aria-label="Ball-by-ball commentary">
          <SectionTitle kicker="DELIVERY FEED" title="Ball-by-ball" detail={data?.match.lastSequence ? `SEQ ${data.match.lastSequence}` : loading ? 'LOADING' : 'EMPTY'} />

          {error ? (
            <div className="empty-strip">
              <div>
                <h3>Saved deliveries unavailable</h3>
                <p>Ball history could not be loaded right now. Retry when your connection returns.</p>
              </div>
            </div>
          ) : reversedBalls.length > 0 ? (
            <ol className="ball-feed">
              {reversedBalls.map((ball, index) => {
                const commentary = data?.commentaryBySeq[ball.seq] ?? ball.commentary
                const badge = ballBadgeInfo(ball)
                const prevBall = reversedBalls[index + 1]
                const isOverStartBoundary = index > 0 && reversedBalls[index - 1] && (reversedBalls[index - 1].over !== ball.over || reversedBalls[index - 1].innings !== ball.innings)
                const overCompletedRuns = isOverStartBoundary
                  ? data!.balls.filter((b) => b.innings === ball.innings && b.over === ball.over).reduce((sum, b) => sum + b.totalRuns, 0)
                  : null
                return (
                  <li key={ball.seq} className="ball-feed-entry">
                    {isOverStartBoundary && overCompletedRuns !== null && (
                      <div className="over-divider">
                        <span>END OF INNINGS {ball.innings} · OVER {ball.over}</span>
                        <span>{overCompletedRuns} run{overCompletedRuns === 1 ? '' : 's'} in over</span>
                      </div>
                    )}
                    <div className={`ball-row${index === 0 ? ' is-latest' : ''}${badge.kind === 'wicket' ? ' is-wicket' : ''}${badge.kind === 'four' || badge.kind === 'six' ? ' is-boundary' : ''}`}>
                      <span className="ball-over">{ball.innings}.{ball.over}.{ball.ball}</span>
                      <span className={`ball-chip ball-chip--${badge.kind}`}>{badge.label}</span>
                      <div className="ball-detail">
                        <div className="ball-detail-top">
                          <strong>{displayBall(ball)}</strong>
                          {prevBall && prevBall.innings !== ball.innings && <span className="innings-chip">INN {ball.innings}</span>}
                        </div>
                        {commentary ? (
                          <p className="ball-commentary">
                            <span className={`source-badge source-badge--xs${commentary.source === 'AI' ? ' is-ai' : ''}`}>
                              {commentary.source === 'AI' ? 'AI' : 'FACT'}
                            </span>
                            {commentary.text}
                          </p>
                        ) : (
                          <p className="ball-commentary is-pending">Generating commentary…</p>
                        )}
                      </div>
                      <span className="ball-runs">{badge.kind === 'wicket' ? 'W' : `+${ball.totalRuns}`}</span>
                    </div>
                  </li>
                )
              })}
            </ol>
          ) : (
            <div className="empty-strip">
              <div>
                <h3>{loading ? 'Loading ball history…' : 'No deliveries yet'}</h3>
                <p>{loading ? 'Fetching recorded deliveries from PostgreSQL.' : 'The next delivery from the match will appear here live.'}</p>
              </div>
            </div>
          )}
        </section>
      </div>

      <aside className="overview-rail" aria-label="Match context and quick actions">
        <div className="rail-section">
          <SectionTitle kicker="AT THE CREASE" title="Batters" />
          {striker || nonStriker ? (
            <div className="crease-list">
              {[striker, nonStriker].filter((b): b is NonNullable<typeof b> => Boolean(b)).map((batter) => {
                const isStriker = batter.playerId === innings?.strikerId
                return (
                  <div key={batter.playerId} className={`crease-row${isStriker ? ' is-striker' : ''}`}>
                    <div>
                      <strong>{batter.name}{isStriker ? ' *' : ''}</strong>
                      <small>{batter.fours}×4 · {batter.sixes}×6 · SR {batter.strikeRate.toFixed(1)}</small>
                    </div>
                    <div className="crease-fig">
                      <b>{batter.runs}</b>
                      <span>({batter.ballsFaced})</span>
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <p className="rail-empty">Waiting for batters at the crease.</p>
          )}
        </div>

        <div className="rail-section">
          <SectionTitle kicker={innings?.status === 'complete' ? 'LAST BOWLER' : 'CURRENT BOWLER'} title="Bowling" />
          {currentBowler ? (
            <div className="crease-row is-bowler">
              <div>
                <strong>{currentBowler.name}</strong>
                <small>{currentBowler.overs} ov · {currentBowler.maidens} M · Econ {currentBowler.economy.toFixed(2)}</small>
              </div>
              <div className="crease-fig">
                <b>{currentBowler.wickets}/{currentBowler.runsConceded}</b>
              </div>
            </div>
          ) : (
            <p className="rail-empty">No bowling figures yet.</p>
          )}
        </div>

        <div className="rail-section">
          <SectionTitle kicker="EXPLORE" title="Match actions" />
          <div className="rail-actions">
            <button type="button" onClick={() => go('/matches/demo/predictions')}>
              <span className="rail-act-icon"><IconPredict size={16} /></span>
              <span>Predict next over</span>
              <IconArrowRight size={14} />
            </button>
            <button type="button" onClick={() => go('/matches/demo/scorecard')}>
              <span className="rail-act-icon"><IconScorecard size={16} /></span>
              <span>Full scorecard</span>
              <IconArrowRight size={14} />
            </button>
            <button type="button" onClick={() => go('/matches/demo/leaderboard')}>
              <span className="rail-act-icon"><IconLeaderboard size={16} /></span>
              <span>Leaderboard</span>
              <IconArrowRight size={14} />
            </button>
            <button type="button" onClick={() => go('/matches/demo/chat')}>
              <span className="rail-act-icon"><IconChat size={16} /></span>
              <span>Moderated fan chat</span>
              <IconArrowRight size={14} />
            </button>
            <button type="button" onClick={() => go('/matches/demo/ask')}>
              <span className="rail-act-icon is-lime"><IconAsk size={16} /></span>
              <span>Ask the Match</span>
              <IconArrowRight size={14} />
            </button>
          </div>
        </div>
      </aside>
    </div>
  )
}

function predictionOutcomeLabel(points: number | undefined): string {
  if (points === 10) return 'Exact bucket (+10 pts)'
  if (points === 3) return 'Adjacent bucket (+3 pts)'
  return 'Outside bucket (0 pts)'
}

function predictionStatusBadge(status: PredictionWindowResponse['status']): string {
  return {
    OPEN: 'OPEN',
    LOCKED: 'LOCKED',
    COMPLETED: 'COMPLETED',
    SCORED: 'SCORED',
    ABANDONED: 'ABANDONED',
  }[status]
}

function predictionConfirmationText(status: PredictionWindowResponse['status']): string {
  if (status === 'OPEN') return 'Locked server-side once the first delivery starts. Predictions cannot be modified.'
  if (status === 'SCORED') return 'Scored authoritatively from the persisted over total.'
  if (status === 'ABANDONED') return 'Over abandoned before completion; no points awarded.'
  return 'Locked when the over began. Scoring runs automatically at over completion.'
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

  if (loading && !windowState) return <section className="content-col"><div className="empty-strip"><div><span className="eyebrow">OVER PREDICTION</span><h2>Loading prediction window…</h2></div></div></section>
  if (error && !windowState) return <section className="content-col"><div className="notice-banner notice-banner--error" role="alert"><IconAlert size={18} /><div><strong>Prediction state unavailable</strong><span>{error}</span></div><button type="button" className="notice-action" onClick={() => { setLoading(true); void loadWindow(undefined, Boolean(token)) }}>Retry</button></div></section>
  if (!windowState) return <section className="content-col"><div className="empty-strip"><div><h2>No prediction window available</h2></div></div></section>

  const prediction = windowState.ownPrediction
  const locked = windowState.status !== 'OPEN'
  const recentPrediction = windowState.recentResult?.ownPrediction
  const overBalls = legalBalls % 6
  const progressPct = locked && windowState.status !== 'SCORED' ? Math.round((overBalls / 6) * 100) : windowState.status === 'SCORED' ? 100 : 0

  return (
    <section className="content-col prediction-view">
      <div className="prediction-head">
        <div>
          <span className="eyebrow">OVER PREDICTION</span>
          <h2>Innings {windowState.innings} · Over {windowState.over}</h2>
        </div>
        <span className={`pred-badge pred-badge--${windowState.status.toLowerCase()}`}>
          {locked ? <IconLock size={12} /> : <IconCheck size={12} />}
          {predictionStatusBadge(windowState.status)}
        </span>
      </div>

      <p className="view-intro">Pick total runs scored in this over (including wides, no-balls, byes, and leg-byes). Locking and scoring happen strictly on the server.</p>

      <div className="scoring-key" aria-label="Scoring rules">
        <span><b>10 pts</b> Exact bucket</span>
        <span><b>3 pts</b> Adjacent bucket</span>
        <span><b>0 pts</b> Otherwise</span>
      </div>

      {!token && !prediction && !locked && (
        <div className="auth-inline-bar">
          <span>Sign in to lock in your prediction for this over.</span>
          <button type="button" className="button-primary" onClick={() => openAuthWithReturn(go, '/matches/demo/predictions')}>Sign in</button>
        </div>
      )}

      <div className="bucket-grid">
        {(['0-5', '6-10', '11+'] as const).map((bucket) => {
          const selected = prediction?.bucket === bucket
          return (
            <button
              key={bucket}
              type="button"
              className={`bucket-btn${selected ? ' is-selected' : ''}`}
              disabled={!token || locked || Boolean(prediction) || submitting}
              onClick={() => void submit(bucket)}
            >
              <span className="bucket-range">{bucket}</span>
              <span className="bucket-meta">
                {selected ? 'YOUR PICK' : bucket === '0-5' ? 'LOW OVER' : bucket === '6-10' ? 'STEADY OVER' : 'BIG OVER'}
              </span>
            </button>
          )
        })}
      </div>

      {submitting && <p className="form-status">Submitting prediction…</p>}
      {error && <p className="form-error" role="alert"><IconAlert size={14} /> {error}</p>}

      {prediction && (
        <div className="result-panel is-lime">
          <span className="eyebrow">LOCKED IN</span>
          <strong>{prediction.bucket} runs</strong>
          <p>{predictionConfirmationText(windowState.status)}</p>
        </div>
      )}

      {!prediction && locked && (
        <div className="result-panel is-amber">
          <span className="eyebrow">WINDOW CLOSED</span>
          <strong>No prediction submitted</strong>
          <p>Submissions close at the first delivery of the over. Over progress: {overBalls} / 6 legal balls.</p>
          <div className="progress-track" aria-hidden="true"><i style={{ width: `${progressPct}%` }} /></div>
        </div>
      )}

      {locked && windowState.status !== 'SCORED' && windowState.status !== 'ABANDONED' && prediction && (
        <div className="result-panel is-amber">
          <span className="eyebrow">IN PROGRESS</span>
          <strong>{overBalls} / 6 legal balls bowled</strong>
          <p>Extras add runs to the over total without advancing the legal-ball count.</p>
          <div className="progress-track" aria-hidden="true"><i style={{ width: `${progressPct}%` }} /></div>
        </div>
      )}

      {windowState.status === 'SCORED' && (
        <div className="result-panel is-lime">
          <span className="eyebrow">OVER RESULT</span>
          <strong>{windowState.actualRuns} runs · {windowState.actualBucket}</strong>
          <p>{prediction ? predictionOutcomeLabel(prediction.points) : 'No prediction submitted from this account.'}</p>
          <button type="button" className="text-action" onClick={() => go('/matches/demo/leaderboard')}>View leaderboard <IconArrowRight size={13} /></button>
        </div>
      )}

      {windowState.recentResult && !(windowState.status === 'SCORED' && windowState.recentResult.innings === windowState.innings && windowState.recentResult.over === windowState.over) && (
        <div className="result-panel">
          <span className="eyebrow">PREVIOUS · INNINGS {windowState.recentResult.innings} · OVER {windowState.recentResult.over}</span>
          <strong>{windowState.recentResult.actualRuns} runs · {windowState.recentResult.actualBucket}</strong>
          <p>{recentPrediction ? `${predictionOutcomeLabel(recentPrediction.points)} for your ${recentPrediction.bucket} pick.` : 'No prediction submitted for that over.'}</p>
          <button type="button" className="text-action" onClick={() => go('/matches/demo/leaderboard')}>View leaderboard <IconArrowRight size={13} /></button>
        </div>
      )}

      <p className="participants-note">{windowState.participationCount} {windowState.participationCount === 1 ? 'fan has' : 'fans have'} predicted this over</p>
    </section>
  )
}

function LeaderboardView({ revision, currentUserId }: { revision: number; currentUserId: string | null }) {
  const [entries, setEntries] = useState<LeaderboardEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [retryKey, setRetryKey] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    void getLeaderboard(controller.signal)
      .then((result) => { setEntries(result.entries); setError(null) })
      .catch((cause) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Leaderboard is unavailable.') })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [revision, retryKey])

  const topThree = entries.slice(0, 3)

  return (
    <section className="content-col leaderboard-view">
      <div className="prediction-head">
        <div>
          <span className="eyebrow">MATCH LEADERBOARD</span>
          <h2>Prediction standings</h2>
        </div>
        <span className="section-detail">{entries.length} {entries.length === 1 ? 'PLAYER' : 'PLAYERS'}</span>
      </div>
      <p className="view-intro">Ranked by persisted server-scored points, then exact hits, completed predictions, and display name.</p>

      {loading && entries.length === 0 ? (
        <div className="empty-strip"><div><h3>Loading standings…</h3></div></div>
      ) : error && entries.length === 0 ? (
        <div className="notice-banner notice-banner--error" role="alert">
          <IconAlert size={18} />
          <div><strong>Leaderboard unavailable</strong><span>{error}</span></div>
          <button type="button" className="notice-action" onClick={() => setRetryKey((v) => v + 1)}>Retry</button>
        </div>
      ) : entries.length === 0 ? (
        <div className="empty-strip"><div><h3>No scored predictions yet</h3><p>Submit an over prediction before play begins to claim the top spot once the over completes.</p></div></div>
      ) : (
        <>
          <div className="podium-row" aria-label="Top ranked fans">
            {topThree.map((entry) => {
              const isSelf = currentUserId !== null && entry.userId === currentUserId
              return (
                <div key={entry.userId} className={`podium-item${entry.rank === 1 ? ' is-first' : ''}${isSelf ? ' is-self' : ''}`}>
                  <span className="podium-rank">#{entry.rank}</span>
                  <strong title={entry.displayName}>{entry.displayName}{isSelf ? ' (You)' : ''}</strong>
                  <div className="podium-points">{entry.points}<small>pts</small></div>
                  <span className="podium-sub">{entry.correctPredictions}/{entry.completedPredictions} exact</span>
                </div>
              )
            })}
          </div>

          <div className="table-scroll" role="region" aria-label="Prediction leaderboard" tabIndex={0}>
            <table className="data-table">
              <caption className="sr-only">Match prediction leaderboard</caption>
              <thead>
                <tr>
                  <th scope="col">Rank</th>
                  <th scope="col">Fan</th>
                  <th scope="col">Points</th>
                  <th scope="col">Exact</th>
                  <th scope="col">Scored</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => {
                  const isSelf = currentUserId !== null && entry.userId === currentUserId
                  return (
                    <tr key={entry.userId} className={isSelf ? 'is-self' : ''}>
                      <td className="col-num">#{entry.rank}</td>
                      <td title={entry.displayName}>
                        {entry.displayName}
                        {isSelf && <span className="you-tag">YOU</span>}
                      </td>
                      <td className="col-points">{entry.points}</td>
                      <td className="col-num">{entry.correctPredictions}</td>
                      <td className="col-num">{entry.completedPredictions}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
      {error && entries.length > 0 && <p className="form-error" role="alert"><IconAlert size={14} /> Refresh failed: {error}</p>}
    </section>
  )
}

function ScorecardView({ scorecard, error, summaryKey }: { scorecard?: ScorecardResponse; error: string | null; summaryKey: string }) {
  const [selectedInnings, setSelectedInnings] = useState<number | 'all'>('all')
  if (!scorecard) {
    return (
      <section className="content-col">
        <div className="empty-strip">
          <div>
            <span className="eyebrow">PERSISTED SCORECARD</span>
            <h2>{error ? 'Scorecard unavailable' : 'Loading scorecard…'}</h2>
            <p>{error ?? 'Loading batting and bowling figures.'}</p>
          </div>
        </div>
      </section>
    )
  }

  const shownInnings = selectedInnings === 'all'
    ? scorecard.innings
    : scorecard.innings.filter((i) => i.inningsNumber === selectedInnings)

  return (
    <section className="scorecard-view">
      <div className="scorecard-toolbar">
        <div>
          <span className="eyebrow">T{scorecard.maxOvers} FORMAT · PERSISTED FIGURES</span>
          <h2>Scorecard</h2>
        </div>
        {scorecard.innings.length > 1 && (
          <div className="filter-group" role="group" aria-label="Select innings">
            <button type="button" className={`filter-pill${selectedInnings === 'all' ? ' is-active' : ''}`} aria-pressed={selectedInnings === 'all'} onClick={() => setSelectedInnings('all')}>All</button>
            {scorecard.innings.map((inn) => (
              <button key={inn.inningsNumber} type="button" className={`filter-pill${selectedInnings === inn.inningsNumber ? ' is-active' : ''}`} aria-pressed={selectedInnings === inn.inningsNumber} onClick={() => setSelectedInnings(inn.inningsNumber)}>
                Innings {inn.inningsNumber}
              </button>
            ))}
          </div>
        )}
      </div>

      {scorecard.innings.length === 0 ? (
        <div className="empty-strip"><div><h3>No innings recorded yet</h3><p>Batting and bowling figures appear once play begins.</p></div></div>
      ) : (
        shownInnings.map((innings) => {
          const visibleBatters = innings.batters.filter((b) => b.status !== 'yetToBat' || b.playerId === innings.strikerId || b.playerId === innings.nonStrikerId)
          const activeBowlers = innings.bowlers.filter((b) => b.legalBalls > 0 || b.runsConceded > 0 || b.wickets > 0 || b.wides > 0 || b.noBalls > 0)
          const visibleBowlers = activeBowlers.length > 0 ? activeBowlers : innings.bowlers
          return (
            <article className="innings-block" key={innings.inningsNumber}>
              <div className="innings-block-head">
                <div>
                  <span className="eyebrow">INNINGS {innings.inningsNumber}{innings.target ? ` · TARGET ${innings.target}` : ''} · {innings.status === 'complete' ? 'COMPLETE' : 'IN PROGRESS'}</span>
                  <div className="innings-big-score">{innings.runs}<em>/{innings.wickets}</em><span>{innings.overs} ov · RR {innings.runRate.toFixed(2)}</span></div>
                </div>
              </div>

              <InningsSummaryCard inningsNumber={innings.inningsNumber} revision={`${summaryKey}-${innings.inningsNumber}`} />

              <h3 className="table-heading">Batting</h3>
              <div className="table-scroll" role="region" aria-label={`Innings ${innings.inningsNumber} batting scorecard`} tabIndex={0}>
                {visibleBatters.length === 0 ? (
                  <p className="table-empty">No batting figures recorded yet.</p>
                ) : (
                  <table className="data-table data-table--score">
                    <caption className="sr-only">Innings {innings.inningsNumber} batting scorecard</caption>
                    <thead>
                      <tr>
                        <th scope="col">Batter</th>
                        <th scope="col" className="col-dismissal">Dismissal</th>
                        <th scope="col">R</th>
                        <th scope="col">B</th>
                        <th scope="col">4s</th>
                        <th scope="col">6s</th>
                        <th scope="col">SR</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleBatters.map((batter) => {
                        const atCrease = batter.playerId === innings.strikerId || batter.playerId === innings.nonStrikerId
                        return (
                          <tr key={batter.playerId} className={atCrease ? 'is-at-crease' : ''}>
                            <td className="sticky-col" title={batter.name}>{batter.name}{batter.playerId === innings.strikerId ? ' *' : ''}</td>
                            <td className="col-dismissal">{batter.dismissal?.description ?? (batter.status === 'out' ? 'out' : 'not out')}</td>
                            <td className="col-strong">{batter.runs}</td>
                            <td>{batter.ballsFaced}</td>
                            <td>{batter.fours}</td>
                            <td>{batter.sixes}</td>
                            <td>{batter.strikeRate.toFixed(1)}</td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                )}
              </div>

              <h3 className="table-heading">Bowling</h3>
              <div className="table-scroll" role="region" aria-label={`Innings ${innings.inningsNumber} bowling scorecard`} tabIndex={0}>
                <table className="data-table data-table--score">
                  <caption className="sr-only">Innings {innings.inningsNumber} bowling scorecard</caption>
                  <thead>
                    <tr>
                      <th scope="col">Bowler</th>
                      <th scope="col">O</th>
                      <th scope="col">M</th>
                      <th scope="col">R</th>
                      <th scope="col">W</th>
                      <th scope="col">Wd</th>
                      <th scope="col">Nb</th>
                      <th scope="col">Econ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleBowlers.map((bowler) => (
                      <tr key={bowler.playerId}>
                        <td className="sticky-col" title={bowler.name}>{bowler.name}</td>
                        <td>{bowler.overs}</td>
                        <td>{bowler.maidens}</td>
                        <td>{bowler.runsConceded}</td>
                        <td className="col-strong">{bowler.wickets}</td>
                        <td>{bowler.wides}</td>
                        <td>{bowler.noBalls}</td>
                        <td>{bowler.economy.toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="scroll-hint" aria-hidden="true">Scroll horizontally on narrow screens to view all columns.</p>
            </article>
          )
        })
      )}
    </section>
  )
}

const askSuggestions = [
  'What is the current score?',
  'Who is the top scorer?',
  'Who has the best bowling figures?',
  'How many extras have been bowled?',
  'What happened on the last ball?',
  'What is the weather forecast?',
]

interface AskEntry {
  id: number
  question: string
  response?: AskMatchResponse
  error?: string
}

function AskMatchView() {
  const [question, setQuestion] = useState('')
  const [history, setHistory] = useState<AskEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [validationError, setValidationError] = useState<string | null>(null)
  const idRef = useRef(1)

  const runAsk = async (text: string) => {
    const trimmed = text.trim()
    if (trimmed.length < 2) {
      setValidationError('Enter a question of at least 2 characters.')
      return
    }
    const entryId = idRef.current++
    setLoading(true)
    setValidationError(null)
    setHistory((prev) => [{ id: entryId, question: trimmed }, ...prev].slice(0, 6))
    try {
      const response = await askMatch(trimmed)
      setHistory((prev) => prev.map((item) => item.id === entryId ? { ...item, response } : item))
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Unable to answer right now. Please try again.'
      setHistory((prev) => prev.map((item) => item.id === entryId ? { ...item, error: message } : item))
    } finally {
      setLoading(false)
    }
  }

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    void runAsk(question)
    setQuestion('')
  }

  return (
    <section className="content-col ask-view" aria-labelledby="ask-heading">
      <div className="ask-intro">
        <span className="eyebrow">GROUNDED IN PERSISTED MATCH DATA</span>
        <h2 id="ask-heading">Ask the Match</h2>
        <p>Ask factual questions about scores, wickets, overs, top scorers, bowling figures, extras, or recent deliveries. Unrecorded topics are explicitly refused rather than guessed.</p>
      </div>

      <div className="ask-chips" aria-label="Suggested questions">
        {askSuggestions.map((item) => (
          <button key={item} type="button" className="ask-chip" disabled={loading} onClick={() => void runAsk(item)}>
            {item}
          </button>
        ))}
      </div>

      <form className="ask-form" onSubmit={handleSubmit}>
        <label htmlFor="ask-question-input" className="sr-only">Your match question</label>
        <input
          id="ask-question-input"
          value={question}
          maxLength={300}
          disabled={loading}
          onChange={(event) => { setQuestion(event.target.value); if (validationError) setValidationError(null) }}
          placeholder="Ask about score, top scorer, extras, or a player…"
        />
        <button type="submit" disabled={loading || question.trim().length < 2} aria-label={loading ? 'Asking match assistant' : 'Send question'}>
          {loading ? '…' : <IconSend size={16} />}
        </button>
      </form>
      {validationError && <p className="form-error" role="alert"><IconAlert size={14} /> {validationError}</p>}

      {history.length === 0 ? (
        <div className="empty-strip">
          <div>
            <h3>Ask anything recorded in the scorecard</h3>
            <p>Statistics are calculated in the backend from PostgreSQL records. Unsupported topics (like weather or toss) are honestly declined.</p>
          </div>
        </div>
      ) : (
        <ol className="ask-thread" aria-live="polite">
          {history.map((entry) => (
            <li key={entry.id} className={`ask-card${entry.error ? ' is-error' : entry.response && !entry.response.dataAvailable ? ' is-unavailable' : entry.response ? ' is-ready' : ' is-loading'}`}>
              <div className="ask-card-head">
                <span className="ask-q">“{entry.question}”</span>
                {entry.response ? (
                  <span className={`source-badge${entry.response.source === 'ai' ? ' is-ai' : entry.response.source === 'unavailable' ? ' is-warn' : ''}`}>
                    {entry.response.source === 'ai' ? 'AI · GROUNDED' : entry.response.source === 'unavailable' ? 'DATA UNAVAILABLE' : 'MATCH FACTS'}
                  </span>
                ) : entry.error ? (
                  <span className="source-badge is-error">FAILED</span>
                ) : (
                  <span className="source-badge">CHECKING…</span>
                )}
              </div>
              {entry.error ? (
                <div className="ask-card-err">
                  <p>{entry.error}</p>
                  <button type="button" className="text-action" onClick={() => void runAsk(entry.question)}>Retry <IconArrowRight size={13} /></button>
                </div>
              ) : entry.response ? (
                <p className="ask-a">{entry.response.answer}</p>
              ) : (
                <p className="ask-a is-muted">Checking persisted match records…</p>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  )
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

  useEffect(() => { latestMessageIdRef.current = messages.at(-1)?.id }, [messages])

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
          setSubmitError({ kind: 'auth', message: 'Your session expired. Sign in again to post.', retryable: false })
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

  return (
    <section className="content-col chat-view" aria-labelledby="chat-heading">
      <div className="chat-shell">
        <header className="chat-head">
          <div>
            <span className="eyebrow">MODERATED MATCH ROOM</span>
            <h2 id="chat-heading">Fan chat</h2>
          </div>
          <span className={`stream-pill stream-pill--${connection}`}>
            <span className="stream-dot" aria-hidden="true" />
            {streamStatusLabel(connection, false, null, false)}
          </span>
        </header>

        <div className="chat-log" ref={viewportRef} onScroll={handleViewportScroll} role="log" aria-live="polite" aria-label="Match chat messages">
          {hasMore && messages.length > 0 && (
            <div className="chat-older-bar">
              <button type="button" className="text-action" disabled={loadingOlder} onClick={() => void loadOlder()}>
                {loadingOlder ? 'Loading older messages…' : 'Load older messages'}
              </button>
            </div>
          )}

          {loading && messages.length === 0 ? (
            <div className="chat-empty"><p>Loading chat history…</p></div>
          ) : loadError && messages.length === 0 ? (
            <div className="chat-empty is-error" role="alert">
              <p>{loadError}</p>
              <button type="button" className="text-action" onClick={() => void fetchInitial()}>Retry <IconArrowRight size={13} /></button>
            </div>
          ) : messages.length === 0 ? (
            <div className="chat-empty">
              <IconChat size={22} />
              <strong>No messages yet</strong>
              <p>Every message passes AI moderation before it is persisted and broadcast to fans in this match.</p>
            </div>
          ) : (
            <ol className="chat-messages">
              {messages.map((message) => {
                const own = currentUserId !== null && message.author.id === currentUserId
                return (
                  <li key={message.id} className={`chat-msg${own ? ' is-own' : ''}`}>
                    <span className={`chat-avatar${own ? ' is-own' : ''}`} aria-hidden="true">
                      {teamInitials(message.author.name)}
                    </span>
                    <div className="chat-msg-body">
                      <div className="chat-msg-meta">
                        <strong>{message.author.name}{own && <span className="you-tag">YOU</span>}</strong>
                        <time dateTime={message.createdAt}>{formatChatTime(message.createdAt)}</time>
                      </div>
                      <p>{message.text}</p>
                    </div>
                  </li>
                )
              })}
            </ol>
          )}

          {loadError && messages.length > 0 && (
            <div className="notice-banner notice-banner--error" role="alert">
              <IconAlert size={16} />
              <span>{loadError}</span>
              <button type="button" className="notice-action" onClick={() => void (hasMore ? loadOlder() : fetchInitial())}>Retry</button>
            </div>
          )}
        </div>

        {token ? (
          <form className="chat-composer" onSubmit={handleSubmit}>
            <label htmlFor="chat-input" className="sr-only">Send a message to match chat</label>
            <div className="chat-composer-row">
              <textarea
                id="chat-input"
                ref={inputRef}
                rows={2}
                maxLength={500}
                value={draft}
                disabled={sending}
                placeholder="React to the latest delivery…"
                onChange={(event) => {
                  setDraft(event.target.value)
                  if (submitError?.kind === 'moderation') setSubmitError(null)
                }}
                onKeyDown={handleKeyDown}
                aria-describedby={submitError ? 'chat-error-note' : 'chat-helper-note'}
              />
              <button className="button-primary chat-send-btn" type="submit" disabled={sending || cooldownSeconds > 0 || !draft.trim()}>
                {sending ? 'Sending…' : cooldownSeconds > 0 ? `${cooldownSeconds}s` : 'Send'}
              </button>
            </div>
            <div className="chat-composer-meta">
              {submitError ? (
                <p id="chat-error-note" className={`chat-feedback chat-feedback--${submitError.kind}`} role="alert">
                  <IconAlert size={13} />
                  <span>{submitError.message}{submitError.kind === 'rate_limit' && cooldownSeconds > 0 ? ` Retry in ${cooldownSeconds}s.` : ''}</span>
                  {submitError.retryable && <button type="button" className="text-action" onClick={() => void sendDraft()}>Retry</button>}
                </p>
              ) : (
                <p id="chat-helper-note" className="chat-helper">
                  <IconShield size={12} /> Moderated before posting · Limit 5 messages / 10s
                </p>
              )}
              <span className={`chat-counter${remainingChars <= 50 ? ' is-low' : ''}`}>{draft.length}/500</span>
            </div>
          </form>
        ) : (
          <div className="chat-signin-bar">
            <div>
              <strong>Sign in to join fan chat</strong>
              <p>{submitError?.kind === 'auth' ? submitError.message : 'Messages are checked by moderation before appearing live.'}</p>
            </div>
            <button type="button" className="button-primary" onClick={() => openAuthWithReturn(go, '/matches/demo/chat')}>Sign in</button>
          </div>
        )}
      </div>
    </section>
  )
}

function AuthPage({ signup, go, onAuthenticated }: { signup: boolean; go: (path: string) => void; onAuthenticated: (user: StoredUser) => void }) {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const result = await authenticate({ name, email, password, signup })
      localStorage.setItem('krikbuzz-token', result.token)
      localStorage.setItem('krikbuzz-user', JSON.stringify(result.user))
      onAuthenticated(result.user)
      const returnTo = typeof sessionStorage === 'undefined' ? null : sessionStorage.getItem('krikbuzz-return-to')
      if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem('krikbuzz-return-to')
      go(returnTo && returnTo.startsWith('/') ? returnTo : '/matches/demo/predictions')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Account request failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main id="main-content" className="page auth-page">
      <div className="auth-split">
        <aside className="auth-showcase" aria-hidden="true">
          <div className="auth-showcase-mark">
            <BrandMark />
            <span>KRIKBUZZ LIVE</span>
          </div>
          <h2>Every ball, persisted and live.</h2>
          <p>Sign in to submit server-locked over predictions, climb the live leaderboard, and join moderated match chat.</p>
          <ul className="auth-highlights">
            <li><IconCheck size={15} /> Real-time WebSocket stream with lossless replay</li>
            <li><IconCheck size={15} /> Exact & adjacent over prediction scoring</li>
            <li><IconCheck size={15} /> AI-moderated room & grounded Ask Match</li>
          </ul>
        </aside>

        <section className="auth-form-panel" aria-labelledby="auth-heading">
          <span className="eyebrow">{signup ? 'CREATE ACCOUNT' : 'SIGN IN'}</span>
          <h1 id="auth-heading">{signup ? 'Join the match.' : 'Welcome back.'}</h1>
          <p className="auth-sub">{signup ? 'Create your fan account in seconds.' : 'Pick up where you left off.'}</p>

          <form onSubmit={(event) => void submit(event)} aria-describedby={error ? 'auth-error' : undefined}>
            {signup && (
              <div className="field-group">
                <label htmlFor="auth-name">Name</label>
                <input id="auth-name" autoComplete="name" placeholder="Your display name" maxLength={80} required value={name} onChange={(event) => setName(event.target.value)} />
              </div>
            )}
            <div className="field-group">
              <label htmlFor="auth-email">Email address</label>
              <input id="auth-email" type="email" autoComplete="email" placeholder="you@example.com" required value={email} onChange={(event) => setEmail(event.target.value)} />
            </div>
            <div className="field-group">
              <label htmlFor="auth-password">Password</label>
              <div className="password-wrap">
                <input
                  id="auth-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={signup ? 'new-password' : 'current-password'}
                  placeholder="At least 8 characters"
                  minLength={8}
                  required
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
                <button
                  type="button"
                  className="password-toggle"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowPassword((v) => !v)}
                >
                  {showPassword ? <IconEyeOff size={16} /> : <IconEye size={16} />}
                </button>
              </div>
            </div>
            {error && <p id="auth-error" className="form-error" role="alert"><IconAlert size={14} /> {error}</p>}
            <button className="button-primary" type="submit" disabled={busy}>
              {busy ? 'Please wait…' : signup ? 'Create account' : 'Log in'}
            </button>
          </form>

          <p className="auth-switch">
            {signup ? 'Already have an account?' : 'New to Krikbuzz Live?'}{' '}
            <button type="button" onClick={() => go(signup ? '/login' : '/signup')}>
              {signup ? 'Log in' : 'Create account'}
            </button>
          </p>
        </section>
      </div>
    </main>
  )
}

function ProfilePage({ user, go, onSignOut }: { user: StoredUser | null; go: (path: string) => void; onSignOut: () => void }) {
  const [verifiedUser, setVerifiedUser] = useState<StoredUser | null>(user)
  const [checking, setChecking] = useState(false)
  const [standing, setStanding] = useState<LeaderboardEntry | null>(null)

  useEffect(() => {
    const token = typeof localStorage === 'undefined' ? null : localStorage.getItem('krikbuzz-token')
    if (!token) { setVerifiedUser(null); return }
    const controller = new AbortController()
    setChecking(true)
    void getCurrentUser(token, controller.signal)
      .then((fresh) => {
        if (controller.signal.aborted) return
        setVerifiedUser(fresh)
        localStorage.setItem('krikbuzz-user', JSON.stringify(fresh))
        return getLeaderboard(controller.signal).then((board) => {
          if (controller.signal.aborted) return
          setStanding(board.entries.find((e) => e.userId === fresh.id) ?? null)
        }).catch(() => undefined)
      })
      .catch((cause) => {
        if (!controller.signal.aborted && cause instanceof ApiError && cause.status === 401) {
          onSignOut()
          setVerifiedUser(null)
        }
      })
      .finally(() => { if (!controller.signal.aborted) setChecking(false) })
    return () => controller.abort()
  }, [user?.id])

  if (!verifiedUser) {
    return (
      <main id="main-content" className="page state-page">
        <span className="eyebrow">YOUR ACCOUNT</span>
        <h1>Profile</h1>
        <p>{checking ? 'Checking your session…' : 'Sign in to submit over predictions, appear on the leaderboard, and join moderated fan chat.'}</p>
        <div className="state-actions">
          <button type="button" className="button-primary" onClick={() => go('/login')}>Log in</button>
          <button type="button" className="button-secondary" onClick={() => go('/signup')}>Create account</button>
        </div>
      </main>
    )
  }

  return (
    <main id="main-content" className="page profile-page">
      <div className="profile-layout">
        <section className="profile-card" aria-labelledby="profile-heading">
          <div className="profile-hero">
            <span className="profile-avatar" aria-hidden="true">{teamInitials(verifiedUser.name)}</span>
            <div>
              <span className="eyebrow">SIGNED IN</span>
              <h1 id="profile-heading">{verifiedUser.name}</h1>
              <span className="profile-role">{verifiedUser.role === 'admin' ? 'Administrator' : 'Fan member'}</span>
            </div>
          </div>

          <dl className="profile-details">
            <div><dt>Email</dt><dd>{verifiedUser.email || '—'}</dd></div>
            <div><dt>Role</dt><dd>{verifiedUser.role === 'admin' ? 'Admin' : 'Fan'}</dd></div>
          </dl>

          <div className="profile-pref">
            <div>
              <strong>Wicket browser alerts</strong>
              <small>Get notified when a wicket falls in the active match. Only asks permission when toggled on.</small>
            </div>
            <WicketAlertsToggle />
          </div>

          <div className="state-actions">
            <button type="button" className="button-secondary" onClick={() => { onSignOut(); go('/') }}>Sign out</button>
          </div>
        </section>

        <aside className="profile-stats-card" aria-label="Demo match prediction performance">
          <span className="eyebrow">CURRENT DEMO MATCH</span>
          <h2>Prediction stats</h2>
          {standing ? (
            <div className="profile-stat-grid">
              <div><span>RANK</span><strong>#{standing.rank}</strong></div>
              <div><span>POINTS</span><strong className="is-lime">{standing.points}</strong></div>
              <div><span>EXACT</span><strong>{standing.correctPredictions}</strong></div>
              <div><span>SCORED</span><strong>{standing.completedPredictions}</strong></div>
            </div>
          ) : (
            <p className="rail-empty">No scored predictions yet for this demo match. Submit a prediction before an over begins to appear on the leaderboard.</p>
          )}
          <div className="rail-actions">
            <button type="button" onClick={() => go('/matches/demo/predictions')}>
              <span className="rail-act-icon"><IconPredict size={16} /></span>
              <span>Over predictions</span>
              <IconArrowRight size={14} />
            </button>
            <button type="button" onClick={() => go('/matches/demo/leaderboard')}>
              <span className="rail-act-icon"><IconLeaderboard size={16} /></span>
              <span>Leaderboard</span>
              <IconArrowRight size={14} />
            </button>
            <button type="button" onClick={() => go('/matches/demo/chat')}>
              <span className="rail-act-icon"><IconChat size={16} /></span>
              <span>Fan chat</span>
              <IconArrowRight size={14} />
            </button>
          </div>
        </aside>
      </div>
    </main>
  )
}

export function App() {
  const [path, setPath] = useState(currentPath)
  const [user, setUser] = useState<StoredUser | null>(() => readStoredUser())
  useEffect(() => {
    const pop = () => setPath(currentPath())
    window.addEventListener('popstate', pop)
    return () => window.removeEventListener('popstate', pop)
  }, [])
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

  return (
    <div className="app-shell">
      <Header path={path} go={go} user={user} />
      {path === '/' ? (
        <MatchDiscovery onOpen={go} />
      ) : path === '/matches/demo' || path.startsWith('/matches/demo/') ? (
        <MatchLayout path={path} go={go} currentUser={user} />
      ) : path.startsWith('/matches/') ? (
        <main id="main-content" className="page state-page">
          <span className="eyebrow">MATCH NOT AVAILABLE</span>
          <h1>This match is not available.</h1>
          <p>Live match-centre data is only available for the simulated demo match right now. Return to live matches to follow active play.</p>
          <div className="state-actions">
            <button type="button" className="button-primary" onClick={() => go('/')}><IconArrowLeft size={15} /> Back to live matches</button>
            <button type="button" className="button-secondary" onClick={() => go('/matches/demo')}>Open demo match <IconArrowRight size={15} /></button>
          </div>
        </main>
      ) : path === '/login' || path === '/signup' ? (
        <AuthPage signup={path === '/signup'} go={go} onAuthenticated={setUser} />
      ) : path === '/profile' ? (
        <ProfilePage user={user} go={go} onSignOut={signOut} />
      ) : (
        <main id="main-content" className="page state-page">
          <span className="eyebrow">PAGE NOT FOUND</span>
          <h1>This over is empty.</h1>
          <p>We could not find the page you requested.</p>
          <div className="state-actions">
            <button type="button" className="button-primary" onClick={() => go('/')}><IconArrowLeft size={15} /> Back to live matches</button>
          </div>
        </main>
      )}

      <nav className="mobile-nav" aria-label="Mobile navigation">
        <NavButton route={primaryRoutes[0]} active={path === '/'} onClick={() => go('/')} />
        <NavButton route={primaryRoutes[1]} active={path === '/matches/demo' || path.startsWith('/matches/demo/')} onClick={() => go('/matches/demo')} />
        <button type="button" className={`nav-link${path === '/profile' ? ' is-active' : ''}`} aria-current={path === '/profile' ? 'page' : undefined} onClick={() => go('/profile')}>
          <span className="nav-icon" aria-hidden="true"><IconUser size={16} /></span>
          <span>Profile</span>
        </button>
      </nav>
    </div>
  )
}

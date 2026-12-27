import type { InningsHighlight, InningsScorecard, InningsSummaryResponse } from '../../../../shared/match-contract.js'

export interface ExtrasBreakdown {
  wides: number
  noBalls: number
  byes: number
  legByes: number
  total: number
}

export interface RecentBallFact {
  seq: number
  innings: number
  over: number
  ball: number
  batterName: string
  bowlerName: string
  totalRuns: number
  deliveryType: string
  wicketKind?: string
}

export interface MatchFacts {
  matchId: string
  title: string
  status: 'live' | 'upcoming' | 'completed'
  isDemo: boolean
  venue?: string
  format?: string
  maxOvers: number
  currentInnings: number
  resultText?: string
  teams: Array<{ id: string; name: string }>
  innings: InningsScorecard[]
  deliveryCount: number
  extrasByInnings: Record<number, ExtrasBreakdown>
  recentBalls: RecentBallFact[]
  playerNames: Map<string, string>
}

export interface ComputedAnswer {
  answer: string
  dataAvailable: boolean
}

function teamName(facts: MatchFacts, teamId: string): string {
  return facts.teams.find((team) => team.id === teamId)?.name ?? 'Team'
}

function activeInnings(facts: MatchFacts): InningsScorecard | undefined {
  return facts.innings.find((item) => item.inningsNumber === facts.currentInnings) ?? facts.innings.at(-1)
}

function topBatters(innings: InningsScorecard) {
  const candidates = innings.batters.filter((batter) => batter.runs > 0 || batter.ballsFaced > 0)
  if (candidates.length === 0) return []
  const maxRuns = Math.max(...candidates.map((batter) => batter.runs))
  return candidates.filter((batter) => batter.runs === maxRuns)
}

function topBowlers(innings: InningsScorecard) {
  const candidates = innings.bowlers.filter((bowler) => bowler.legalBalls > 0 || bowler.runsConceded > 0 || bowler.wickets > 0)
  if (candidates.length === 0) return []
  const maxWickets = Math.max(...candidates.map((bowler) => bowler.wickets))
  if (maxWickets === 0) {
    return [...candidates].sort((a, b) => a.economy - b.economy || a.runsConceded - b.runsConceded).slice(0, 1)
  }
  const tied = candidates.filter((bowler) => bowler.wickets === maxWickets)
  const minRuns = Math.min(...tied.map((bowler) => bowler.runsConceded))
  return tied.filter((bowler) => bowler.runsConceded === minRuns)
}

export function formatFactsSummary(facts: MatchFacts): string {
  const lines: string[] = [
    `Match: ${facts.title} (${facts.status}${facts.isDemo ? ', simulated demo' : ''})`,
    `Format: ${facts.format ?? `T${facts.maxOvers}`}, maxOvers=${facts.maxOvers}`,
    facts.venue ? `Venue: ${facts.venue}` : undefined,
    facts.resultText ? `Result: ${facts.resultText}` : undefined,
    `Recorded deliveries: ${facts.deliveryCount}`,
  ].filter((line): line is string => Boolean(line))

  for (const innings of facts.innings) {
    const batting = teamName(facts, innings.battingTeamId)
    const targetInfo = innings.target !== undefined ? `, target ${innings.target}` : ''
    lines.push(`Innings ${innings.inningsNumber} (${batting}): ${innings.runs}/${innings.wickets} in ${innings.overs} overs, run rate ${innings.runRate.toFixed(2)}${targetInfo}, status ${innings.status}.`)
    const extras = facts.extrasByInnings[innings.inningsNumber]
    if (extras) {
      lines.push(`Innings ${innings.inningsNumber} extras: ${extras.total} (wides ${extras.wides}, no-balls ${extras.noBalls}, byes ${extras.byes}, leg-byes ${extras.legByes}).`)
    }
    const leaders = topBatters(innings)
    if (leaders.length > 0) {
      lines.push(`Innings ${innings.inningsNumber} top batter(s): ${leaders.map((b) => `${b.name} ${b.runs} (${b.ballsFaced}b, ${b.fours}x4, ${b.sixes}x6, SR ${b.strikeRate.toFixed(2)})`).join('; ')}.`)
    }
    const bowlers = topBowlers(innings)
    if (bowlers.length > 0) {
      lines.push(`Innings ${innings.inningsNumber} leading bowler(s): ${bowlers.map((b) => `${b.name} ${b.wickets}/${b.runsConceded} in ${b.overs} overs (econ ${b.economy.toFixed(2)})`).join('; ')}.`)
    }
  }

  const current = activeInnings(facts)
  if (current) {
    const striker = current.batters.find((b) => b.playerId === current.strikerId)
    const nonStriker = current.batters.find((b) => b.playerId === current.nonStrikerId)
    if (striker || nonStriker) {
      lines.push(`At the crease: ${[striker ? `${striker.name} ${striker.runs} (${striker.ballsFaced})*` : '', nonStriker ? `${nonStriker.name} ${nonStriker.runs} (${nonStriker.ballsFaced})` : ''].filter(Boolean).join(', ')}.`)
    }
  }

  if (facts.recentBalls.length > 0) {
    const recentText = facts.recentBalls.slice(0, 6).map((ball) => {
      const desc = ball.wicketKind ? `W(${ball.wicketKind})` : ball.deliveryType === 'legal' ? `${ball.totalRuns}r` : `${ball.deliveryType}+${ball.totalRuns}`
      return `${ball.innings}.${ball.over}.${ball.ball} ${ball.bowlerName} to ${ball.batterName}: ${desc}`
    }).join(' | ')
    lines.push(`Recent balls (newest first): ${recentText}.`)
  }
  return lines.join('\n')
}

const unsupportedTopicPatterns: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\b(weather|rain|temperature|forecast|humidity|wind)\b/i, label: 'weather' },
  { pattern: /\b(pitch report|toss|umpire|referee|crowd|attendance|capacity)\b/i, label: 'pre-match or venue details' },
  { pattern: /\b(drs|review|ball speed|mph|km\/h|speed gun|wagon wheel|hawk[- ]?eye)\b/i, label: 'tracking or DRS data' },
  { pattern: /\b(who will win|predict|win probability|odds|future|career|injury|age|salary|net worth)\b/i, label: 'predictions or external player biography' },
  { pattern: /\b(partnership|fall of wicket|fow)\b/i, label: 'partnership or fall-of-wickets splits' },
]

const nonPlayerNameTokens = new Set([
  'bowler', 'bowlers', 'batter', 'batters', 'batsman', 'batsmen', 'keeper', 'player', 'players',
  'over', 'overs', 'last', 'final', 'first', 'second', 'current', 'next', 'unused',
  'score', 'scorer', 'run', 'runs', 'extra', 'extras', 'wicket', 'wickets',
  'team', 'teams', 'match', 'ball', 'balls', 'top', 'best', 'who', 'what', 'how', 'for', 'the',
  'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
])

export function answerQuestionFromFacts(question: string, facts: MatchFacts): ComputedAnswer {
  const q = question.trim().toLowerCase()
  const current = activeInnings(facts)

  for (const topic of unsupportedTopicPatterns) {
    if (topic.pattern.test(q)) {
      return {
        answer: `That information (${topic.label}) is not recorded in this match's persisted data, so I cannot answer it reliably.`,
        dataAvailable: false,
      }
    }
  }

  // Specific recorded player lookup (full name first, then unambiguous partial token)
  if (current) {
    const playersById = new Map<string, { playerId: string; name: string }>()
    for (const inn of facts.innings) {
      for (const p of inn.batters) playersById.set(p.playerId, { playerId: p.playerId, name: p.name })
      for (const p of inn.bowlers) playersById.set(p.playerId, { playerId: p.playerId, name: p.name })
    }
    const allPlayers = [...playersById.values()]
    let matchedPlayer = allPlayers.find((player) => player.name.length >= 3 && q.includes(player.name.toLowerCase()))
    if (!matchedPlayer) {
      const partialMatches = allPlayers.filter((player) =>
        player.name
          .toLowerCase()
          .split(/\s+/)
          .some((part) => part.length >= 3 && !nonPlayerNameTokens.has(part) && new RegExp(`\\b${part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(q)),
      )
      if (partialMatches.length === 1) {
        matchedPlayer = partialMatches[0]
      } else if (partialMatches.length > 1) {
        return {
          answer: `Multiple players match that name: ${partialMatches.map((p) => p.name).join(', ')}. Please ask using the player's full name.`,
          dataAvailable: false,
        }
      }
    }
    if (matchedPlayer) {
      const allBatLines = facts.innings.filter((inn) => inn.batters.some((b) => b.playerId === matchedPlayer.playerId && (b.ballsFaced > 0 || b.runs > 0 || b.dismissed || b.playerId === inn.strikerId || b.playerId === inn.nonStrikerId)))
        .map((inn) => {
          const line = inn.batters.find((b) => b.playerId === matchedPlayer.playerId)!
          return `Innings ${inn.inningsNumber}: ${line.runs} runs off ${line.ballsFaced} balls (${line.fours} fours, ${line.sixes} sixes, SR ${line.strikeRate.toFixed(2)}, ${line.dismissal ? line.dismissal.description : line.status === 'batting' ? 'not out' : 'yet to bat'})`
        })
      const allBowlLines = facts.innings.filter((inn) => inn.bowlers.some((b) => b.playerId === matchedPlayer.playerId && (b.legalBalls > 0 || b.runsConceded > 0 || b.wickets > 0)))
        .map((inn) => {
          const line = inn.bowlers.find((b) => b.playerId === matchedPlayer.playerId)!
          return `Innings ${inn.inningsNumber} bowling: ${line.wickets}/${line.runsConceded} in ${line.overs} overs (maidens ${line.maidens}, econ ${line.economy.toFixed(2)})`
        })
      const combined = [...allBatLines, ...allBowlLines]
      if (combined.length === 0) {
        return { answer: `${matchedPlayer.name} is listed in the squad, with no recorded batting or bowling stats yet.`, dataAvailable: true }
      }
      return { answer: `${matchedPlayer.name} — ${combined.join('; ')}.`, dataAvailable: true }
    }
  }

  if (/\b(venue|ground|where|stadium|teams?|who is playing)\b/.test(q)) {
    const names = facts.teams.map((t) => t.name).join(' vs ')
    const venueText = facts.venue ? ` at ${facts.venue}` : ' (venue not recorded)'
    return { answer: `${names}${venueText}. Match status: ${facts.status}${facts.isDemo ? ' (simulated demo)' : ''}.`, dataAvailable: true }
  }

  if (/\b(extra|extras|wide|wides|no[- ]?ball|bye|leg[- ]?bye)\b/.test(q)) {
    if (!current || facts.deliveryCount === 0) {
      return { answer: 'No deliveries have been recorded yet, so extras are unavailable.', dataAvailable: false }
    }
    const extras = facts.extrasByInnings[current.inningsNumber] ?? { wides: 0, noBalls: 0, byes: 0, legByes: 0, total: 0 }
    return {
      answer: `Innings ${current.inningsNumber} extras: ${extras.total} total (${extras.wides} wides, ${extras.noBalls} no-balls, ${extras.byes} byes, ${extras.legByes} leg-byes).`,
      dataAvailable: true,
    }
  }

  if (/\b(top scorer|highest scorer|most runs|leading batter|best batter|batting)\b/.test(q)) {
    if (!current || facts.deliveryCount === 0) {
      return { answer: 'No deliveries have been recorded yet, so top scorer stats are unavailable.', dataAvailable: false }
    }
    const leaders = topBatters(current)
    if (leaders.length === 0) {
      return { answer: `No batting figures are recorded yet for Innings ${current.inningsNumber}.`, dataAvailable: false }
    }
    const summary = leaders.map((b) => `${b.name} (${b.runs} off ${b.ballsFaced} balls, ${b.fours} fours, ${b.sixes} sixes, SR ${b.strikeRate.toFixed(2)})`).join(' and ')
    return { answer: `Top scorer in Innings ${current.inningsNumber}: ${summary}.`, dataAvailable: true }
  }

  if (/\b(best bowler|most wickets|leading wicket|top bowler|bowling|wicket[- ]?taker|economy|maiden)\b/.test(q)) {
    if (!current || facts.deliveryCount === 0) {
      return { answer: 'No deliveries have been recorded yet, so bowling figures are unavailable.', dataAvailable: false }
    }
    const leaders = topBowlers(current)
    if (leaders.length === 0) {
      return { answer: `No bowling figures are recorded yet for Innings ${current.inningsNumber}.`, dataAvailable: false }
    }
    const summary = leaders.map((b) => `${b.name} (${b.wickets}/${b.runsConceded} in ${b.overs} overs, ${b.maidens} maidens, econ ${b.economy.toFixed(2)})`).join(' and ')
    return { answer: `Leading bowler in Innings ${current.inningsNumber}: ${summary}.`, dataAvailable: true }
  }

  if (/\b(last ball|recent ball|recent deliver|last deliver|last over|what just happened)\b/.test(q)) {
    if (facts.recentBalls.length === 0) {
      return { answer: 'No deliveries have been recorded yet for this match.', dataAvailable: false }
    }
    const slice = /\blast ball|last deliver/.test(q) ? facts.recentBalls.slice(0, 1) : facts.recentBalls.slice(0, 6)
    const parts = slice.map((ball) => {
      const outcome = ball.wicketKind ? `WICKET (${ball.wicketKind})` : ball.deliveryType === 'legal' ? `${ball.totalRuns} run${ball.totalRuns === 1 ? '' : 's'}` : `${ball.deliveryType} (+${ball.totalRuns})`
      return `${ball.innings}.${ball.over}.${ball.ball} ${ball.bowlerName} to ${ball.batterName}: ${outcome}`
    })
    return { answer: `Recent recorded deliveries: ${parts.join('; ')}.`, dataAvailable: true }
  }

  if (/\b(crease|batting now|striker|non[- ]?striker|current batter|who is batting|who is bowling|current bowler|last bowler)\b/.test(q)) {
    if (!current) return { answer: 'No active innings state is recorded yet.', dataAvailable: false }
    const striker = current.batters.find((b) => b.playerId === current.strikerId)
    const nonStriker = current.batters.find((b) => b.playerId === current.nonStrikerId)
    const bowlerCount = Math.max(1, current.bowlers.length)
    const bowlerIndex = current.status === 'complete'
      ? (current.legalBalls === 0 ? -1 : (current.legalBalls % 6 === 0 ? (current.legalBalls / 6) - 1 : Math.floor(current.legalBalls / 6)) % bowlerCount)
      : Math.floor(current.legalBalls / 6) % bowlerCount
    const bowler = bowlerIndex >= 0 ? current.bowlers[bowlerIndex] : undefined
    const bowlerLabel = current.status === 'complete' ? 'Last bowler' : 'Bowler'
    const parts = [
      striker ? `Striker: ${striker.name} ${striker.runs} (${striker.ballsFaced})` : null,
      nonStriker ? `Non-striker: ${nonStriker.name} ${nonStriker.runs} (${nonStriker.ballsFaced})` : null,
      bowler ? `${bowlerLabel}: ${bowler.name} ${bowler.wickets}/${bowler.runsConceded} (${bowler.overs})` : null,
    ].filter(Boolean)
    return { answer: parts.length ? `${parts.join(' · ')}.` : 'Current batter and bowler details are unavailable.', dataAvailable: parts.length > 0 }
  }

  if (/\b(target|need|required|chase|chasing|balls left|balls remaining|how many runs)\b/.test(q)) {
    if (!current || current.target === undefined) {
      return { answer: 'No chase target is set for the current innings.', dataAvailable: false }
    }
    const runsNeeded = Math.max(0, current.target - current.runs)
    const ballsRemaining = Math.max(0, facts.maxOvers * 6 - current.legalBalls)
    return {
      answer: `${teamName(facts, current.battingTeamId)} target is ${current.target}. Currently ${current.runs}/${current.wickets} (${current.overs} overs): ${runsNeeded} runs needed from ${ballsRemaining} legal balls.`,
      dataAvailable: true,
    }
  }

  if (/\b(score|wicket|over|overs|run rate|summary|status|update|how is|what is happening|result|who won)\b/.test(q)) {
    if (facts.resultText) return { answer: `${facts.title}: ${facts.resultText}.`, dataAvailable: true }
    if (!current) return { answer: `${facts.title} is ${facts.status}. No innings score is recorded yet.`, dataAvailable: false }
    const batting = teamName(facts, current.battingTeamId)
    const targetClause = current.target !== undefined ? ` chasing target ${current.target}` : ''
    return {
      answer: `${batting} are ${current.runs}/${current.wickets} after ${current.overs} overs in Innings ${current.inningsNumber} (run rate ${current.runRate.toFixed(2)})${targetClause}.`,
      dataAvailable: true,
    }
  }

  return {
    answer: 'I can only answer factual questions grounded in recorded match data (score, wickets, overs, run rate, target, top scorer, bowling figures, extras, current batters, or recent deliveries). That specific question cannot be answered reliably from the stored data.',
    dataAvailable: false,
  }
}

export function buildInningsSummary(facts: MatchFacts, requestedInnings?: number): InningsSummaryResponse | null {
  const innings = requestedInnings === undefined
    ? activeInnings(facts)
    : facts.innings.find((item) => item.inningsNumber === requestedInnings)
  if (!innings) return null

  const battingTeam = teamName(facts, innings.battingTeamId)
  const bowlingTeam = teamName(facts, innings.bowlingTeamId)
  const score = `${innings.runs}/${innings.wickets}`
  const overs = innings.overs
  const extras = facts.extrasByInnings[innings.inningsNumber] ?? { wides: 0, noBalls: 0, byes: 0, legByes: 0, total: 0 }

  const leaders = topBatters(innings)
  const battingHighlight: InningsHighlight = leaders.length > 0
    ? {
        kind: 'batting',
        title: leaders.length > 1 ? 'Top scorers' : 'Leading batter',
        detail: `${leaders.map((b) => `${b.name} ${b.runs} (${b.ballsFaced}b, ${b.fours}×4, ${b.sixes}×6, SR ${b.strikeRate.toFixed(1)})`).join(' and ')}.`,
      }
    : {
        kind: 'batting',
        title: 'Batting underway',
        detail: `No batting figures recorded yet for ${battingTeam} in Innings ${innings.inningsNumber}.`,
      }

  const bowlers = topBowlers(innings)
  const bowlingHighlight: InningsHighlight = bowlers.length > 0
    ? {
        kind: 'bowling',
        title: Math.max(...bowlers.map((b) => b.wickets)) > 0 ? 'Strike bowler' : 'Tightest spell',
        detail: `${bowlers.map((b) => `${b.name} ${b.wickets}/${b.runsConceded} in ${b.overs} ov (econ ${b.economy.toFixed(2)})`).join(' and ')}.`,
      }
    : {
        kind: 'bowling',
        title: 'Bowling attack',
        detail: `No bowling figures recorded yet for ${bowlingTeam} in Innings ${innings.inningsNumber}.`,
      }

  const totalFours = innings.batters.reduce((sum, b) => sum + b.fours, 0)
  const totalSixes = innings.batters.reduce((sum, b) => sum + b.sixes, 0)
  let thirdHighlight: InningsHighlight
  if (facts.resultText && innings.inningsNumber >= 2) {
    thirdHighlight = {
      kind: 'result',
      title: 'Match result',
      detail: `${facts.resultText}. ${battingTeam} finished on ${score} in ${overs} overs (${totalFours} fours, ${totalSixes} sixes, ${extras.total} extras).`,
    }
  } else if (innings.target !== undefined) {
    const runsNeeded = Math.max(0, innings.target - innings.runs)
    const ballsRemaining = Math.max(0, facts.maxOvers * 6 - innings.legalBalls)
    const reqRate = ballsRemaining > 0 ? ((runsNeeded * 6) / ballsRemaining).toFixed(2) : '—'
    thirdHighlight = {
      kind: 'momentum',
      title: 'Chase equation',
      detail: `Target ${innings.target}. ${runsNeeded} runs needed from ${ballsRemaining} legal balls (RRR ${reqRate}). Boundaries: ${totalFours}×4, ${totalSixes}×6.`,
    }
  } else {
    thirdHighlight = {
      kind: 'extras',
      title: 'Tempo & extras',
      detail: `Run rate ${innings.runRate.toFixed(2)} with ${totalFours} fours and ${totalSixes} sixes. Extras: ${extras.total} (${extras.wides} wd, ${extras.noBalls} nb, ${extras.byes} b, ${extras.legByes} lb).`,
    }
  }

  const headline = facts.resultText && innings.inningsNumber >= 2
    ? facts.resultText
    : `${battingTeam} ${score} after ${overs} overs`

  return {
    matchId: facts.matchId,
    inningsNumber: innings.inningsNumber,
    battingTeam,
    bowlingTeam,
    score,
    overs,
    source: 'computed',
    headline,
    highlights: [battingHighlight, bowlingHighlight, thirdHighlight],
  }
}

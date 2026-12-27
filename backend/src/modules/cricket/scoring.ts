export type DismissalKind = 'bowled' | 'caught' | 'lbw' | 'runOut' | 'stumped' | 'hitWicket'
export type ExtraKind = 'wide' | 'noBall' | 'bye' | 'legBye'

export interface DeliveryEvent {
  strikerId: string
  nonStrikerId: string
  bowlerId: string
  batterRuns: number
  extras: Partial<Record<ExtraKind, number>>
  completedRuns: number
  wicket?: {
    dismissedBatterId: string
    kind: DismissalKind
    creditedToBowler: boolean
  }
  incomingBatterId?: string
  timestamp: string
}

export interface BatterStats {
  playerId: string
  runs: number
  ballsFaced: number
  fours: number
  sixes: number
  dismissed: boolean
  dismissal?: { kind: DismissalKind; description: string; creditedToBowler: boolean }
}

export interface BowlerStats {
  playerId: string
  runsConceded: number
  legalBalls: number
  wickets: number
  maidens: number
  wides: number
  noBalls: number
}

export interface InningsState {
  inningsNumber: number
  battingTeamId: string
  bowlingTeamId: string
  maxOvers: number
  target?: number
  runs: number
  wickets: number
  legalBalls: number
  strikerId: string | null
  nonStrikerId: string | null
  battingOrder: string[]
  nextBatterIndex: number
  bowlingOrder: string[]
  batters: Record<string, BatterStats>
  bowlers: Record<string, BowlerStats>
  overRunsConceded: number
  status: 'inProgress' | 'complete'
  completionReason?: 'allOut' | 'oversLimit' | 'targetReached' | 'explicit'
}

export interface AppliedDelivery {
  state: InningsState
  totalRuns: number
  extraRuns: number
  legal: boolean
  over: number
  ball: number
  bowlerRuns: number
  batterId: string
}

export function createInningsState(input: {
  inningsNumber: number
  battingTeamId: string
  bowlingTeamId: string
  battingOrder: string[]
  bowlingOrder: string[]
  maxOvers: number
  target?: number
}): InningsState {
  if (input.battingOrder.length < 2 || input.bowlingOrder.length < 1) throw new Error('An innings needs at least two batters and one bowler.')
  if (!Number.isInteger(input.maxOvers) || input.maxOvers < 1) throw new Error('maxOvers must be a positive integer.')
  return {
    inningsNumber: input.inningsNumber,
    battingTeamId: input.battingTeamId,
    bowlingTeamId: input.bowlingTeamId,
    maxOvers: input.maxOvers,
    ...(input.target === undefined ? {} : { target: input.target }),
    runs: 0, wickets: 0, legalBalls: 0,
    strikerId: input.battingOrder[0], nonStrikerId: input.battingOrder[1],
    battingOrder: [...input.battingOrder], nextBatterIndex: 2,
    bowlingOrder: [...input.bowlingOrder],
    batters: Object.fromEntries(input.battingOrder.map((playerId) => [playerId, { playerId, runs: 0, ballsFaced: 0, fours: 0, sixes: 0, dismissed: false }])),
    bowlers: Object.fromEntries(input.bowlingOrder.map((playerId) => [playerId, { playerId, runsConceded: 0, legalBalls: 0, wickets: 0, maidens: 0, wides: 0, noBalls: 0 }])),
    overRunsConceded: 0,
    status: 'inProgress',
  }
}

const dismissalCreditsBowler = new Set<DismissalKind>(['bowled', 'caught', 'lbw', 'stumped', 'hitWicket'])
const dismissalKinds = new Set<DismissalKind>(['bowled', 'caught', 'lbw', 'runOut', 'stumped', 'hitWicket'])
const descriptions: Record<DismissalKind, string> = {
  bowled: 'b bowled', caught: 'c caught', lbw: 'lbw', runOut: 'run out', stumped: 'stumped', hitWicket: 'hit wicket',
}

function fail(message: string): never { throw new Error(`Invalid delivery: ${message}`) }

export function validateDelivery(state: InningsState, event: DeliveryEvent): void {
  if (!event || typeof event !== 'object') fail('event must be an object')
  if (state.status !== 'inProgress') fail('innings is already complete')
  if (!event.strikerId || event.strikerId !== state.strikerId) fail('striker does not match the current innings state')
  if (!event.nonStrikerId || event.nonStrikerId !== state.nonStrikerId) fail('non-striker does not match the current innings state')
  if (!event.bowlerId || !state.bowlers[event.bowlerId]) fail('bowler is not in the bowling side')
  if (typeof event.timestamp !== 'string' || !event.timestamp || Number.isNaN(Date.parse(event.timestamp))) fail('timestamp must be a valid date')
  if (!event.extras || typeof event.extras !== 'object' || Array.isArray(event.extras)) fail('extras must be a typed object')
  const amounts: Array<[string, number]> = [['batterRuns', event.batterRuns], ['completedRuns', event.completedRuns], ...Object.entries(event.extras).map(([kind, amount]) => [kind, amount ?? 0] as [string, number])]
  for (const [label, amount] of amounts) {
    if (!Number.isSafeInteger(amount) || amount < 0) fail(`${label} must be a non-negative integer`)
  }
  const extraKinds = Object.keys(event.extras)
  if (extraKinds.some((kind) => !['wide', 'noBall', 'bye', 'legBye'].includes(kind))) fail('unsupported extra type')
  if (event.extras.wide !== undefined && event.extras.wide < 1) fail('a wide must add at least one run')
  if (event.extras.noBall !== undefined && event.extras.noBall < 1) fail('a no-ball must add at least one run')
  if (event.extras.wide !== undefined && (event.extras.noBall !== undefined || event.extras.bye !== undefined || event.extras.legBye !== undefined)) fail('a wide cannot be combined with other extras')
  if (event.extras.bye !== undefined && event.extras.legBye !== undefined) fail('bye and leg-bye cannot both be recorded')
  if ((event.extras.bye !== undefined || event.extras.legBye !== undefined) && event.batterRuns !== 0) fail('bye and leg-bye events cannot include batter runs')
  if (event.extras.wide !== undefined && event.batterRuns !== 0) fail('wide events cannot include batter runs')
  const wideRunsCompleted = event.extras.wide === undefined ? 0 : Math.max(0, event.extras.wide - 1)
  const byeRuns = (event.extras.bye ?? event.extras.legBye ?? 0)
  const expectedCompleted = event.extras.wide !== undefined ? wideRunsCompleted : byeRuns > 0 ? byeRuns : (event.batterRuns === 4 || event.batterRuns === 6 ? 0 : event.batterRuns)
  if (event.completedRuns !== expectedCompleted) fail('completedRuns does not match the recorded batter and extra runs')
  if (event.wicket !== undefined && (!event.wicket || typeof event.wicket !== 'object')) fail('wicket must be a structured dismissal')
  if (event.wicket) {
    if (!dismissalKinds.has(event.wicket.kind)) fail('unsupported dismissal type')
    if (typeof event.wicket.creditedToBowler !== 'boolean') fail('bowler credit must be explicit')
    if (event.wicket.dismissedBatterId !== event.strikerId && event.wicket.dismissedBatterId !== event.nonStrikerId) fail('dismissed batter must be at the crease')
    if (event.wicket.dismissedBatterId !== event.strikerId && event.wicket.kind !== 'runOut') fail('only a run out can dismiss the non-striker')
    if (event.wicket.kind !== 'runOut' && (event.batterRuns > 0 || event.completedRuns > 0 || event.extras.bye !== undefined || event.extras.legBye !== undefined)) fail('completed runs on a dismissal must be recorded as a run out')
    if (!state.batters[event.wicket.dismissedBatterId] || state.batters[event.wicket.dismissedBatterId].dismissed) fail('dismissed batter is not active')
    if (event.wicket.creditedToBowler !== dismissalCreditsBowler.has(event.wicket.kind)) fail('bowler credit does not match the dismissal type')
    if (event.extras.noBall !== undefined && ['bowled', 'caught', 'lbw', 'stumped'].includes(event.wicket.kind)) fail('this dismissal cannot occur from a no-ball')
    if ((event.extras.wide !== undefined || event.extras.bye !== undefined || event.extras.legBye !== undefined) && !['runOut', 'stumped'].includes(event.wicket.kind)) fail('this dismissal does not match the recorded extra type')
    const allOutAfterWicket = state.wickets + 1 >= state.battingOrder.length - 1
    const expectedIncoming = allOutAfterWicket ? undefined : state.battingOrder[state.nextBatterIndex]
    if (event.incomingBatterId !== expectedIncoming) fail(allOutAfterWicket ? 'no incoming batter is allowed on the final wicket' : 'incomingBatterId must be the next batter in the batting order')
  } else if (event.incomingBatterId !== undefined) fail('incoming batter requires a wicket')
}

export function applyDelivery(state: InningsState, event: DeliveryEvent): AppliedDelivery {
  validateDelivery(state, event)
  const next: InningsState = structuredClone(state)
  const extraRuns = Object.values(event.extras).reduce((sum, value) => sum + (value ?? 0), 0)
  const totalRuns = event.batterRuns + extraRuns
  const legal = event.extras.wide === undefined && event.extras.noBall === undefined
  const batter = next.batters[event.strikerId]
  const bowler = next.bowlers[event.bowlerId]
  const over = Math.floor(state.legalBalls / 6) + 1
  const ball = (state.legalBalls % 6) + 1

  next.runs += totalRuns
  batter.runs += event.batterRuns
  if (event.extras.wide === undefined) batter.ballsFaced += 1
  if (event.batterRuns === 4) batter.fours += 1
  if (event.batterRuns === 6) batter.sixes += 1
  const bowlerRuns = event.batterRuns + (event.extras.wide ?? 0) + (event.extras.noBall ?? 0)
  bowler.runsConceded += bowlerRuns
  bowler.wides += event.extras.wide ?? 0
  bowler.noBalls += event.extras.noBall ?? 0
  next.overRunsConceded += bowlerRuns
  if (legal) {
    next.legalBalls += 1
    bowler.legalBalls += 1
  }

  const rotationRuns = event.batterRuns + (event.extras.wide === undefined ? (event.extras.bye ?? event.extras.legBye ?? 0) : Math.max(0, event.extras.wide - 1))
  if (rotationRuns % 2 === 1) {
    const oldStriker = next.strikerId
    next.strikerId = next.nonStrikerId
    next.nonStrikerId = oldStriker
  }

  const overComplete = legal && next.legalBalls % 6 === 0
  if (overComplete) {
    if (next.overRunsConceded === 0) bowler.maidens += 1
    next.overRunsConceded = 0
    const oldStriker = next.strikerId
    next.strikerId = next.nonStrikerId
    next.nonStrikerId = oldStriker
  }

  if (event.wicket) {
    const dismissed = next.batters[event.wicket.dismissedBatterId]
    dismissed.dismissed = true
    dismissed.dismissal = { kind: event.wicket.kind, description: descriptions[event.wicket.kind], creditedToBowler: event.wicket.creditedToBowler }
    next.wickets += 1
    if (event.wicket.creditedToBowler) bowler.wickets += 1
    const dismissedIsStriker = next.strikerId === event.wicket.dismissedBatterId
    if (dismissedIsStriker) next.strikerId = event.incomingBatterId ?? null
    else next.nonStrikerId = event.incomingBatterId ?? null
    if (event.incomingBatterId) next.nextBatterIndex += 1
  }

  if (next.wickets >= next.battingOrder.length - 1) {
    next.status = 'complete'
    next.completionReason = 'allOut'
  } else if (next.legalBalls >= next.maxOvers * 6) {
    next.status = 'complete'
    next.completionReason = 'oversLimit'
  } else if (next.target !== undefined && next.runs >= next.target) {
    next.status = 'complete'
    next.completionReason = 'targetReached'
  }

  return { state: next, totalRuns, extraRuns, legal, over, ball, bowlerRuns, batterId: event.strikerId }
}

export function completeInnings(state: InningsState): InningsState {
  if (state.status === 'complete') return structuredClone(state)
  return { ...structuredClone(state), status: 'complete', completionReason: 'explicit' }
}

export function oversNotation(legalBalls: number): string {
  if (!Number.isSafeInteger(legalBalls) || legalBalls < 0) throw new Error('legalBalls must be a non-negative integer.')
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`
}

export function runRate(runs: number, legalBalls: number): number {
  return legalBalls === 0 ? 0 : Number(((runs * 6) / legalBalls).toFixed(2))
}

export function batterView(stats: BatterStats) {
  return { ...stats, strikeRate: stats.ballsFaced === 0 ? 0 : Number(((stats.runs * 100) / stats.ballsFaced).toFixed(2)), status: stats.dismissed ? 'out' as const : stats.runs || stats.ballsFaced ? 'batting' as const : 'yetToBat' as const }
}

export function bowlerView(stats: BowlerStats) {
  return { ...stats, overs: oversNotation(stats.legalBalls), economy: stats.legalBalls === 0 ? 0 : Number(((stats.runsConceded * 6) / stats.legalBalls).toFixed(2)) }
}

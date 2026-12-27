import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyDelivery, batterView, bowlerView, createInningsState, oversNotation, runRate, type DeliveryEvent, type InningsState } from '../src/modules/cricket/scoring.js'
import { generateDemoDelivery } from '../src/modules/simulator/outcome-generator.js'

function state(maxOvers = 5, batters = 11): InningsState {
  return createInningsState({ inningsNumber: 1, battingTeamId: 'batting', bowlingTeamId: 'bowling', maxOvers,
    battingOrder: Array.from({ length: batters }, (_, index) => `bat-${index + 1}`), bowlingOrder: ['bowl-1', 'bowl-2'] })
}
function event(current: InningsState, values: Partial<DeliveryEvent> = {}): DeliveryEvent {
  return { strikerId: current.strikerId!, nonStrikerId: current.nonStrikerId!, bowlerId: 'bowl-1', batterRuns: 0, extras: {}, completedRuns: 0,
    timestamp: '2026-12-27T00:00:00.000Z', ...values }
}
function apply(stateValue: InningsState, values: Partial<DeliveryEvent> = {}) { return applyDelivery(stateValue, event(stateValue, values)) }

test('dot ball adds no runs and counts as a legal ball faced and bowled', () => {
  const result = apply(state())
  assert.equal(result.totalRuns, 0)
  assert.equal(result.state.legalBalls, 1)
  assert.equal(result.state.batters['bat-1'].ballsFaced, 1)
  assert.equal(result.state.bowlers['bowl-1'].legalBalls, 1)
})

test('one, two, four and six distinguish batter runs and rotate only on odd bat runs', () => {
  let current = state()
  const one = apply(current, { batterRuns: 1, completedRuns: 1 }); assert.equal(one.state.runs, 1); assert.equal(one.state.strikerId, 'bat-2')
  current = one.state
  const two = apply(current, { batterRuns: 2, completedRuns: 2 }); assert.equal(two.state.runs, 3); assert.equal(two.state.strikerId, 'bat-2')
  const four = apply(state(), { batterRuns: 4, completedRuns: 0 }); assert.equal(four.state.runs, 4); assert.equal(four.state.batters['bat-1'].fours, 1)
  const six = apply(state(), { batterRuns: 6, completedRuns: 0 }); assert.equal(six.state.runs, 6); assert.equal(six.state.batters['bat-1'].sixes, 1)
})

test('wide is an illegal extra, adds no batter ball, and charges the bowler', () => {
  const result = apply(state(), { extras: { wide: 1 }, completedRuns: 0 })
  assert.equal(result.legal, false); assert.equal(result.totalRuns, 1); assert.equal(result.state.legalBalls, 0)
  assert.equal(result.state.batters['bat-1'].ballsFaced, 0); assert.equal(result.state.bowlers['bowl-1'].runsConceded, 1)
  assert.equal(result.state.bowlers['bowl-1'].wides, 1)
})

test('no-ball plus batter run is two team runs, illegal, faced, and charged to bowler', () => {
  const result = apply(state(), { batterRuns: 1, extras: { noBall: 1 }, completedRuns: 1 })
  assert.equal(result.totalRuns, 2); assert.equal(result.legal, false); assert.equal(result.state.legalBalls, 0)
  assert.equal(result.state.batters['bat-1'].runs, 1); assert.equal(result.state.batters['bat-1'].ballsFaced, 1)
  assert.equal(result.state.bowlers['bowl-1'].runsConceded, 2); assert.equal(result.state.bowlers['bowl-1'].noBalls, 1)
})

test('bye and leg-bye count as legal balls, rotate by completed runs, and are not bowler runs', () => {
  const bye = apply(state(), { extras: { bye: 2 }, completedRuns: 2 })
  assert.equal(bye.state.runs, 2); assert.equal(bye.legal, true); assert.equal(bye.state.strikerId, 'bat-1')
  assert.equal(bye.state.bowlers['bowl-1'].runsConceded, 0)
  const legBye = apply(state(), { extras: { legBye: 1 }, completedRuns: 1 })
  assert.equal(legBye.state.strikerId, 'bat-2'); assert.equal(legBye.state.bowlers['bowl-1'].runsConceded, 0)
})

test('illegal deliveries do not advance overs and six legal balls do with end-over rotation', () => {
  let current = state()
  current = apply(current, { extras: { wide: 2 }, completedRuns: 1 }).state
  assert.equal(oversNotation(current.legalBalls), '0.0')
  for (let index = 0; index < 6; index += 1) current = apply(current, { batterRuns: 1, completedRuns: 1 }).state
  assert.equal(current.legalBalls, 6); assert.equal(oversNotation(current.legalBalls), '1.0')
  assert.equal(current.strikerId, 'bat-1')
})

test('a wicket-free, run-free completed over is recorded as a maiden', () => {
  let current = state(1)
  for (let index = 0; index < 6; index += 1) current = apply(current).state
  assert.equal(current.bowlers['bowl-1'].maidens, 1)
})

test('bowler-credit dismissals and run outs have explicit attribution and incoming batter', () => {
  const caught = apply(state(), { wicket: { dismissedBatterId: 'bat-1', kind: 'caught', creditedToBowler: true }, incomingBatterId: 'bat-3' })
  assert.equal(caught.state.wickets, 1); assert.equal(caught.state.bowlers['bowl-1'].wickets, 1)
  assert.equal(caught.state.strikerId, 'bat-3'); assert.equal(caught.state.batters['bat-1'].dismissal?.kind, 'caught')
  const runOut = apply(state(), { wicket: { dismissedBatterId: 'bat-2', kind: 'runOut', creditedToBowler: false }, incomingBatterId: 'bat-3' })
  assert.equal(runOut.state.wickets, 1); assert.equal(runOut.state.bowlers['bowl-1'].wickets, 0)
  assert.equal(runOut.state.nonStrikerId, 'bat-3')
})

test('all out, overs limit and target reached complete the innings', () => {
  let nearlyAllOut = state(5, 3)
  nearlyAllOut.wickets = 1
  nearlyAllOut.nextBatterIndex = 3
  nearlyAllOut.strikerId = 'bat-1'
  nearlyAllOut.nonStrikerId = 'bat-2'
  const allOut = apply(nearlyAllOut, { wicket: { dismissedBatterId: 'bat-1', kind: 'bowled', creditedToBowler: true } })
  assert.equal(allOut.state.status, 'complete'); assert.equal(allOut.state.completionReason, 'allOut')

  let oneOver = state(1)
  for (let index = 0; index < 6; index += 1) oneOver = apply(oneOver).state
  assert.equal(oneOver.status, 'complete'); assert.equal(oneOver.completionReason, 'oversLimit')

  const chase = state(); chase.target = 1
  const reached = apply(chase, { batterRuns: 1, completedRuns: 1 })
  assert.equal(reached.state.completionReason, 'targetReached')
})

test('score rates and zero-ball edge cases are finite, and batter/bowler figures are correct', () => {
  assert.equal(runRate(0, 0), 0); assert.equal(batterView(state().batters['bat-1']).strikeRate, 0); assert.equal(bowlerView(state().bowlers['bowl-1']).economy, 0)
  const current = apply(state(), { batterRuns: 4, completedRuns: 0 }).state
  assert.equal(runRate(current.runs, current.legalBalls), 24)
  assert.equal(batterView(current.batters['bat-1']).strikeRate, 400)
  assert.equal(bowlerView(current.bowlers['bowl-1']).economy, 24)
  assert.equal(Number.isFinite(runRate(99, 0)), true)
})

test('invalid delivery source, attribution, extras and completion are rejected', () => {
  const current = state()
  assert.throws(() => apply(current, { strikerId: 'other' }), /striker does not match/)
  assert.throws(() => apply(current, { extras: { wide: 1, noBall: 1 } }), /wide cannot be combined/)
  assert.throws(() => apply(current, { wicket: { dismissedBatterId: 'bat-1', kind: 'unknown' as 'bowled', creditedToBowler: false } }), /unsupported dismissal/)
  assert.throws(() => apply(current, { wicket: { dismissedBatterId: 'bat-1', kind: 'runOut', creditedToBowler: true }, incomingBatterId: 'bat-3' }), /bowler credit/)
  assert.throws(() => apply(current, { batterRuns: 1, completedRuns: 0 }), /completedRuns/)
})

test('deterministic simulator outcomes are valid typed events and pass through the scoring engine', () => {
  let current = state(20)
  const rolls = [0.01, 0.03, 0.05, 0.06, 0.2, 0.5, 0.8, 0.85, 0.9, 0.98]
  const observed = new Set<string>()
  for (const roll of rolls) {
    const generated = generateDemoDelivery(current, () => roll, () => new Date('2026-12-27T00:00:00.000Z'))
    const applied = applyDelivery(current, generated)
    observed.add(generated.extras.wide !== undefined ? 'wide' : generated.extras.noBall !== undefined ? 'noBall' : generated.extras.bye !== undefined ? 'bye' : generated.extras.legBye !== undefined ? 'legBye' : generated.wicket ? 'wicket' : String(generated.batterRuns))
    current = applied.state
  }
  for (const outcome of ['wide', 'noBall', 'bye', 'wicket', '0', '1', '2', '3', '4', '6']) assert.ok(observed.has(outcome), `missing ${outcome}`)
})

import type { DeliveryEvent, InningsState, DismissalKind } from '../cricket/scoring.js'

type RandomSource = () => number

export function generateDemoDelivery(state: InningsState, random: RandomSource = Math.random, now: () => Date = () => new Date()): DeliveryEvent {
  const strikerId = state.strikerId
  const nonStrikerId = state.nonStrikerId
  if (!strikerId || !nonStrikerId) throw new Error('Cannot generate a delivery without two active batters.')
  const currentOver = Math.floor(state.legalBalls / 6)
  const bowlerId = state.bowlingOrder[currentOver % state.bowlingOrder.length]
  const roll = random()
  const base: Omit<DeliveryEvent, 'batterRuns' | 'extras' | 'completedRuns' | 'wicket' | 'incomingBatterId'> = {
    strikerId, nonStrikerId, bowlerId, timestamp: now().toISOString(),
  }
  const event = (batterRuns: number, extras: DeliveryEvent['extras'], completedRuns: number, wicket?: DeliveryEvent['wicket']): DeliveryEvent => ({
    ...base, batterRuns, extras, completedRuns,
    ...(wicket ? { wicket, ...(state.battingOrder[state.nextBatterIndex] ? { incomingBatterId: state.battingOrder[state.nextBatterIndex] } : {}) } : {}),
  })

  if (roll < 0.027) {
    const extras = 1 + Math.floor(random() * 3)
    return event(0, { wide: extras }, extras - 1)
  }
  if (roll < 0.040) {
    const batterRuns = random() < 0.65 ? 0 : 1
    return event(batterRuns, { noBall: 1 }, batterRuns)
  }
  if (roll < 0.052) {
    const runs = random() < 0.7 ? 1 : 2
    return event(0, random() < 0.5 ? { bye: runs } : { legBye: runs }, runs)
  }
  if (roll < 0.095) {
    const kinds: DismissalKind[] = ['bowled', 'caught', 'lbw', 'runOut', 'stumped', 'hitWicket']
    const kind = kinds[Math.floor(random() * kinds.length)]
    const dismissedBatterId = kind === 'runOut' && random() < 0.18 ? nonStrikerId : strikerId
    return event(0, {}, 0, { dismissedBatterId, kind, creditedToBowler: kind !== 'runOut' })
  }
  if (roll < 0.405) return event(0, {}, 0)
  if (roll < 0.700) return event(1, {}, 1)
  if (roll < 0.835) return event(2, {}, 2)
  if (roll < 0.855) return event(3, {}, 3)
  if (roll < 0.970) return event(4, {}, 0)
  return event(6, {}, 0)
}

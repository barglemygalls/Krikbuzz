import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AppError } from '../src/errors/app-error.js'
import {
  buildFallbackCommentary,
  createHttpAiProvider,
  createOpenAiProvider,
  validateAnswerText,
  validateCommentaryText,
  type AiProvider,
  type DeliveryCommentaryContext,
} from '../src/modules/ai/ai-provider.js'
import { createAskService } from '../src/modules/ai/ask.service.js'
import { createCommentaryWorker, type SaveCommentaryInput } from '../src/modules/ai/commentary.worker.js'
import { answerQuestionFromFacts, buildInningsSummary, type MatchFacts } from '../src/modules/ai/match-facts.js'
import { createInningsSummaryService } from '../src/modules/ai/innings-summary.service.js'
import { createSlidingWindowRateLimiter } from '../src/modules/chat/rate-limiter.js'

const sampleDelivery: DeliveryCommentaryContext = {
  matchId: 'demo',
  matchTitle: 'Northshore XI vs Riverside XI',
  seq: 3,
  inningsNumber: 1,
  over: 1,
  ball: 3,
  battingTeam: 'Northshore XI',
  bowlingTeam: 'Riverside XI',
  batterName: 'Arjun Mehta',
  bowlerName: 'Sameer Khan',
  batterRuns: 4,
  extraRuns: 0,
  totalRuns: 4,
  deliveryType: 'legal',
  legal: true,
  inningsRuns: 10,
  inningsWickets: 0,
  oversText: '0.3',
}

function sampleFacts(deliveryCount = 12): MatchFacts {
  return {
    matchId: 'demo',
    title: 'Northshore XI vs Riverside XI',
    status: 'live',
    isDemo: true,
    venue: 'Demo Ground',
    format: 'T5',
    maxOvers: 5,
    currentInnings: 2,
    teams: [{ id: 'a', name: 'Northshore XI' }, { id: 'b', name: 'Riverside XI' }],
    deliveryCount,
    extrasByInnings: {
      1: { wides: 2, noBalls: 1, byes: 0, legByes: 1, total: 4 },
      2: { wides: 1, noBalls: 0, byes: 2, legByes: 0, total: 3 },
    },
    recentBalls: deliveryCount === 0 ? [] : [
      { seq: 12, innings: 2, over: 1, ball: 2, batterName: 'Yash Verma', bowlerName: 'Rohan Das', totalRuns: 6, deliveryType: 'legal' },
      { seq: 11, innings: 2, over: 1, ball: 1, batterName: 'Yash Verma', bowlerName: 'Rohan Das', totalRuns: 0, deliveryType: 'legal', wicketKind: 'bowled' },
    ],
    playerNames: new Map([['p1', 'Yash Verma'], ['p2', 'Rohan Das'], ['p3', 'Arjun Mehta']]),
    innings: [
      {
        inningsNumber: 1,
        battingTeamId: 'a',
        bowlingTeamId: 'b',
        runs: 48,
        wickets: 2,
        legalBalls: 30,
        overs: '5.0',
        runRate: 9.6,
        status: 'complete',
        strikerId: null,
        nonStrikerId: null,
        batters: [
          { playerId: 'p3', name: 'Arjun Mehta', runs: 30, ballsFaced: 16, fours: 3, sixes: 2, strikeRate: 187.5, dismissed: false, status: 'yetToBat' },
        ],
        bowlers: [
          { playerId: 'p4', name: 'Sameer Khan', runsConceded: 18, legalBalls: 12, overs: '2.0', wickets: 2, maidens: 0, wides: 1, noBalls: 0, economy: 9 },
        ],
      },
      {
        inningsNumber: 2,
        battingTeamId: 'b',
        bowlingTeamId: 'a',
        runs: 22,
        wickets: 1,
        legalBalls: 8,
        overs: '1.2',
        runRate: 16.5,
        target: 49,
        status: 'inProgress',
        strikerId: 'p1',
        nonStrikerId: 'p5',
        batters: [
          { playerId: 'p1', name: 'Yash Verma', runs: 16, ballsFaced: 6, fours: 1, sixes: 2, strikeRate: 266.67, dismissed: false, status: 'batting' },
          { playerId: 'p5', name: 'Nikhil Sethi', runs: 4, ballsFaced: 2, fours: 1, sixes: 0, strikeRate: 200, dismissed: false, status: 'batting' },
        ],
        bowlers: [
          { playerId: 'p2', name: 'Rohan Das', runsConceded: 12, legalBalls: 6, overs: '1.0', wickets: 1, maidens: 0, wides: 1, noBalls: 0, economy: 12 },
        ],
      },
    ],
  }
}

test('fallback commentary covers runs, extras and wickets accurately without inventing data', () => {
  assert.match(buildFallbackCommentary(sampleDelivery), /FOUR!.*10\/0/)
  assert.match(buildFallbackCommentary({ ...sampleDelivery, batterRuns: 6, totalRuns: 6, inningsRuns: 12 }), /SIX!.*12\/0/)
  assert.match(buildFallbackCommentary({ ...sampleDelivery, batterRuns: 0, totalRuns: 0, inningsRuns: 6 }), /dot ball/)
  assert.match(buildFallbackCommentary({ ...sampleDelivery, deliveryType: 'wide', batterRuns: 0, extraRuns: 2, totalRuns: 2, legal: false }), /wide \(\+2\)/)
  assert.match(buildFallbackCommentary({ ...sampleDelivery, deliveryType: 'noBall', batterRuns: 1, extraRuns: 1, totalRuns: 2, legal: false }), /no-ball \(\+2 total\)/)
  assert.match(buildFallbackCommentary({ ...sampleDelivery, batterRuns: 0, totalRuns: 0, wicketKind: 'caught', inningsWickets: 1 }), /WICKET \(caught\).*10\/1/)
})

test('commentary and answer validators reject malformed or ungrounded numbers', () => {
  assert.equal(validateCommentaryText('  Driven for four by Arjun Mehta! 10/0.\n', sampleDelivery), 'Driven for four by Arjun Mehta! 10/0.')
  assert.throws(() => validateCommentaryText('Score jumps to 55/3!', sampleDelivery))
  assert.throws(() => validateCommentaryText('```json\n{}\n```', sampleDelivery))
  assert.throws(() => validateCommentaryText('ok', sampleDelivery))

  const facts = 'Riverside XI 22/1 after 1.2 overs, target 49, Yash Verma 16 runs.'
  assert.equal(validateAnswerText('Riverside XI are 22/1 chasing 49.', facts), 'Riverside XI are 22/1 chasing 49.')
  assert.throws(() => validateAnswerText('Riverside XI are 88/4.', facts))
  assert.throws(() => validateAnswerText('Yash Verma scored 72 runs.', facts))
})

test('commentary worker uses AI when valid, falls back on failure/hallucination and skips duplicates', async () => {
  const saved: SaveCommentaryInput[] = []
  let mode: 'ai' | 'hallucinate' | 'error' = 'ai'
  const provider: AiProvider = {
    name: 'mock-ai',
    configured: true,
    async generateCommentary() {
      if (mode === 'error') throw new Error('timeout')
      if (mode === 'hallucinate') return 'Massive hit! Team now 99/8.'
      return 'Cracking drive through cover for four. 10/0.'
    },
    async answerMatchQuestion() { return '' },
  }
  let duplicate = false
  const worker = createCommentaryWorker(
    {
      async listPendingDeliveries() { return [{ deliveryId: 'del-3', context: sampleDelivery }] },
      async saveCommentaryAndEvent(input) {
        if (duplicate) return false
        saved.push(input)
        return true
      },
    },
    provider,
  )

  assert.equal(await worker.processOnce(), 1)
  assert.equal(saved[0].source, 'AI')
  assert.equal(saved[0].provider, 'mock-ai')

  mode = 'hallucinate'
  assert.equal(await worker.processOnce(), 1)
  assert.equal(saved[1].source, 'FALLBACK')
  assert.match(saved[1].text, /FOUR!/)

  mode = 'error'
  assert.equal(await worker.processOnce(), 1)
  assert.equal(saved[2].source, 'FALLBACK')

  duplicate = true
  assert.equal(await worker.processOnce(), 0)
  assert.equal(saved.length, 3)
})

test('OpenAI and HTTP AI providers handle valid and failing responses', async () => {
  const openai = createOpenAiProvider({
    apiKey: 'test-key',
    fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: { content: 'Clean boundary! 10/0.' } }] }), { status: 200 }),
  })
  assert.equal(await openai.generateCommentary(sampleDelivery), 'Clean boundary! 10/0.')

  const badOpenAi = createOpenAiProvider({ apiKey: 'test-key', fetchImpl: async () => new Response('fail', { status: 500 }) })
  await assert.rejects(badOpenAi.generateCommentary(sampleDelivery))

  const httpProvider = createHttpAiProvider({
    url: 'https://ai.example.test/generate',
    fetchImpl: async () => new Response(JSON.stringify({ answer: 'Riverside XI are 22/1.' }), { status: 200 }),
  })
  assert.equal(await httpProvider.answerMatchQuestion({ question: 'score?', factsSummary: '22/1' }), 'Riverside XI are 22/1.')

  const badHttp = createHttpAiProvider({
    url: 'https://ai.example.test/generate',
    fetchImpl: async () => new Response(JSON.stringify({ invalid: true }), { status: 200 }),
  })
  await assert.rejects(badHttp.answerMatchQuestion({ question: 'score?', factsSummary: '22/1' }))
})

test('answerQuestionFromFacts answers computed facts and refuses unrecorded topics', () => {
  const facts = sampleFacts()
  assert.match(answerQuestionFromFacts('What is the current score?', facts).answer, /22\/1.*1\.2 overs.*target 49/)
  assert.match(answerQuestionFromFacts('Who is the top scorer?', facts).answer, /Yash Verma.*16 off 6/)
  assert.match(answerQuestionFromFacts('Best bowling figures?', facts).answer, /Rohan Das.*1\/12/)
  assert.match(answerQuestionFromFacts('How many extras?', facts).answer, /3 total.*1 wides.*2 byes/)
  assert.match(answerQuestionFromFacts('What happened on the last ball?', facts).answer, /2\.1\.2.*6 runs/)
  assert.match(answerQuestionFromFacts('How many runs needed to win?', facts).answer, /27 runs needed from 22 legal balls/)
  assert.match(answerQuestionFromFacts('Stats for Arjun Mehta?', facts).answer, /30 runs off 16 balls/)

  const weather = answerQuestionFromFacts('What is the weather forecast?', facts)
  assert.equal(weather.dataAvailable, false)
  assert.match(weather.answer, /not recorded/)

  const prediction = answerQuestionFromFacts('Who will win this match?', facts)
  assert.equal(prediction.dataAvailable, false)

  // Partial player-name match (unambiguous vs ambiguous)
  const partial = answerQuestionFromFacts('How many runs did Arjun score?', facts)
  assert.equal(partial.dataAvailable, true)
  assert.match(partial.answer, /Arjun Mehta — .*30 runs/)

  const ambiguousFacts = sampleFacts()
  ambiguousFacts.innings[0].batters.push(
    { playerId: 'p6', name: 'Rehan Gill', runs: 10, ballsFaced: 5, fours: 1, sixes: 0, strikeRate: 200, dismissed: false, status: 'yetToBat' },
    { playerId: 'p7', name: 'Taran Gill', runs: 2, ballsFaced: 2, fours: 0, sixes: 0, strikeRate: 100, dismissed: false, status: 'yetToBat' },
  )
  const ambiguous = answerQuestionFromFacts('Stats for Gill?', ambiguousFacts)
  assert.equal(ambiguous.dataAvailable, false)
  assert.match(ambiguous.answer, /Rehan Gill.*Taran Gill/)

  // Completed innings at exact over boundary selects final bowler (not wrapped next index)
  const completedFacts = sampleFacts()
  completedFacts.currentInnings = 1
  completedFacts.innings[0].bowlers = [
    { playerId: 'b0', name: 'Bowler One', runsConceded: 8, legalBalls: 6, overs: '1.0', wickets: 0, maidens: 0, wides: 0, noBalls: 0, economy: 8 },
    { playerId: 'b1', name: 'Bowler Two', runsConceded: 10, legalBalls: 6, overs: '1.0', wickets: 0, maidens: 0, wides: 0, noBalls: 0, economy: 10 },
    { playerId: 'b2', name: 'Bowler Three', runsConceded: 9, legalBalls: 6, overs: '1.0', wickets: 1, maidens: 0, wides: 0, noBalls: 0, economy: 9 },
    { playerId: 'b3', name: 'Bowler Four', runsConceded: 11, legalBalls: 6, overs: '1.0', wickets: 0, maidens: 0, wides: 0, noBalls: 0, economy: 11 },
    { playerId: 'b4', name: 'Final Over Bowler', runsConceded: 10, legalBalls: 6, overs: '1.0', wickets: 1, maidens: 0, wides: 0, noBalls: 0, economy: 10 },
    { playerId: 'b5', name: 'Unused Bowler', runsConceded: 0, legalBalls: 0, overs: '0.0', wickets: 0, maidens: 0, wides: 0, noBalls: 0, economy: 0 },
  ]
  const lastBowler = answerQuestionFromFacts('Who is the last bowler?', completedFacts)
  assert.equal(lastBowler.dataAvailable, true)
  assert.match(lastBowler.answer, /Last bowler: Final Over Bowler/)

  const emptyFacts = sampleFacts(0)
  const noDeliveries = answerQuestionFromFacts('Who is the top scorer?', emptyFacts)
  assert.equal(noDeliveries.dataAvailable, false)
})

test('ask service guards unavailable questions, grounds AI answers, falls back on failure and rate limits', async () => {
  let aiCalls = 0
  let aiReply = 'Riverside XI are 22/1 after 1.2 overs, chasing 49.'
  let shouldThrow = false
  const provider: AiProvider = {
    name: 'mock-ai',
    configured: true,
    async generateCommentary() { return '' },
    async answerMatchQuestion() {
      aiCalls += 1
      if (shouldThrow) throw new Error('down')
      return aiReply
    },
  }
  const service = createAskService(
    { async getMatchFacts(id) { return id === 'demo' ? sampleFacts() : null } },
    provider,
    createSlidingWindowRateLimiter({ maxRequests: 4, windowMs: 10_000, now: () => 0 }),
  )

  await assert.rejects(
    service.ask({ matchId: 'missing', question: 'score?', rateLimitKey: 'ip-1' }),
    (error: unknown) => error instanceof AppError && error.statusCode === 404,
  )

  // Unavailable topic must NOT call AI provider
  const refused = await service.ask({ matchId: 'demo', question: 'What is the pitch report?', rateLimitKey: 'ip-2' })
  assert.equal(refused.dataAvailable, false)
  assert.equal(refused.source, 'unavailable')
  assert.equal(aiCalls, 0)

  const aiAnswer = await service.ask({ matchId: 'demo', question: 'What is the score?', rateLimitKey: 'ip-2' })
  assert.equal(aiAnswer.source, 'ai')
  assert.equal(aiAnswer.dataAvailable, true)
  assert.equal(aiCalls, 1)

  // Ungrounded number triggers deterministic computed fallback
  aiReply = 'Riverside XI are 77/5 right now.'
  const groundedFallback = await service.ask({ matchId: 'demo', question: 'What is the score?', rateLimitKey: 'ip-2' })
  assert.equal(groundedFallback.source, 'computed')
  assert.match(groundedFallback.answer, /22\/1/)

  shouldThrow = true
  const errorFallback = await service.ask({ matchId: 'demo', question: 'What is the score?', rateLimitKey: 'ip-2' })
  assert.equal(errorFallback.source, 'computed')

  // 5th call for ip-2 hits rate limit
  await assert.rejects(
    service.ask({ matchId: 'demo', question: 'score?', rateLimitKey: 'ip-2' }),
    (error: unknown) => error instanceof AppError && error.statusCode === 429,
  )
})

test('innings summary computes 3 grounded highlights and falls back on AI hallucination or failure', async () => {
  const facts = sampleFacts()
  const inn1 = buildInningsSummary(facts, 1)
  assert.ok(inn1)
  assert.equal(inn1.highlights.length, 3)
  assert.equal(inn1.source, 'computed')
  assert.match(inn1.highlights[0].detail, /Arjun Mehta.*30/)
  assert.match(inn1.highlights[1].detail, /Sameer Khan.*2\/18/)
  assert.match(inn1.highlights[2].detail, /Extras: 4/)

  const inn2 = buildInningsSummary(facts, 2)
  assert.ok(inn2)
  assert.equal(inn2.highlights.length, 3)
  assert.match(inn2.highlights[2].detail, /Target 49.*27 runs needed from 22 legal balls/)

  const completed = { ...sampleFacts(), status: 'completed' as const, resultText: 'Riverside XI won by 8 wickets' }
  const inn2Done = buildInningsSummary(completed, 2)
  assert.ok(inn2Done)
  assert.equal(inn2Done.headline, 'Riverside XI won by 8 wickets')
  assert.equal(inn2Done.highlights[2].kind, 'result')

  assert.equal(buildInningsSummary(facts, 9), null)

  let mode: 'valid' | 'hallucinate' | 'wrongCount' | 'error' = 'valid'
  const summaryService = createInningsSummaryService(
    { async getMatchFacts(id) { return id === 'demo' ? facts : null } },
    {
      name: 'mock-ai',
      configured: true,
      async generateCommentary() { return '' },
      async answerMatchQuestion() { return '' },
      async summarizeInnings() {
        if (mode === 'error') throw new Error('timeout')
        if (mode === 'wrongCount') return ['Only one line']
        if (mode === 'hallucinate') return ['Yash scored 99 runs.', 'Rohan took 5 wickets.', 'Target is 49.']
        return ['Yash Verma leads with 16 runs.', 'Rohan Das has 1/12 in 1.0 overs.', 'Target is 49 with 22 balls left.']
      },
    },
  )

  const aiOk = await summaryService.getSummary({ matchId: 'demo', inningsNumber: 2, rateLimitKey: 's1' })
  assert.equal(aiOk.source, 'ai')
  assert.match(aiOk.highlights[0].detail, /Yash Verma leads with 16/)

  mode = 'hallucinate'
  const aiHalluc = await summaryService.getSummary({ matchId: 'demo', inningsNumber: 2, rateLimitKey: 's2' })
  assert.equal(aiHalluc.source, 'computed')

  mode = 'wrongCount'
  assert.equal((await summaryService.getSummary({ matchId: 'demo', inningsNumber: 2, rateLimitKey: 's3' })).source, 'computed')

  mode = 'error'
  assert.equal((await summaryService.getSummary({ matchId: 'demo', inningsNumber: 2, rateLimitKey: 's4' })).source, 'computed')

  await assert.rejects(
    summaryService.getSummary({ matchId: 'missing', rateLimitKey: 's5' }),
    (error: unknown) => error instanceof AppError && error.statusCode === 404,
  )
  await assert.rejects(
    summaryService.getSummary({ matchId: 'demo', inningsNumber: 7, rateLimitKey: 's6' }),
    (error: unknown) => error instanceof AppError && error.statusCode === 404,
  )
})

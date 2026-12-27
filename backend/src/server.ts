import { PrismaClient } from '@prisma/client'
import { buildApp } from './app.js'
import { loadConfig } from './config.js'
import { createAuthService } from './modules/auth/auth.service.js'
import { PrismaUserRepository } from './modules/auth/prisma-user.repository.js'
import { PrismaMatchRepository } from './modules/matches/prisma-match.repository.js'
import { createMatchService } from './modules/matches/match.service.js'
import { createSimulatorService } from './modules/simulator/simulator.service.js'
import { createOutboxPublisher } from './modules/realtime/outbox-publisher.js'
import { PrismaOutboxRepository } from './modules/realtime/prisma-outbox.repository.js'
import { PrismaRealtimeEventRepository } from './modules/realtime/prisma-realtime-event.repository.js'
import { RealtimeHub } from './modules/realtime/realtime-hub.js'
import { PrismaPredictionRepository } from './modules/predictions/prisma-prediction.repository.js'
import { createPredictionService } from './modules/predictions/prediction.service.js'
import { createChatService } from './modules/chat/chat.service.js'
import { createModerationProvider } from './modules/chat/moderation.js'
import { PrismaChatRepository } from './modules/chat/prisma-chat.repository.js'
import { createAiProvider } from './modules/ai/ai-provider.js'
import { createAskService } from './modules/ai/ask.service.js'
import { createInningsSummaryService } from './modules/ai/innings-summary.service.js'
import { createCommentaryWorker } from './modules/ai/commentary.worker.js'
import { PrismaCommentaryRepository } from './modules/ai/prisma-commentary.repository.js'
import { PrismaMatchFactsRepository } from './modules/ai/prisma-match-facts.repository.js'

const config = loadConfig()
const prisma = new PrismaClient()
const realtime = new RealtimeHub({
  ...(config.WS_MAX_CONNECTIONS ? { maxConnections: config.WS_MAX_CONNECTIONS } : {}),
  ...(config.WS_MAX_CONNECTIONS_PER_MATCH ? { maxConnectionsPerMatch: config.WS_MAX_CONNECTIONS_PER_MATCH } : {}),
  onReplay: (details) => console.info(JSON.stringify({ metric: 'ws_replay', ...details })),
  onGap: (details) => console.warn(JSON.stringify({ metric: 'ws_sequence_gap', ...details })),
  onClose: (details) => console.info(JSON.stringify({ metric: 'ws_disconnect', ...details })),
})
const matchRepository = new PrismaMatchRepository(prisma, 'demo', {
  resetPauseMs: config.DEMO_RESET_PAUSE_MS,
  onMatchReset: (matchId, generation) => {
    const fans = realtime.publishReset(matchId, generation)
    console.info(JSON.stringify({ metric: 'demo_match_reset', matchId, generation, fanCount: fans }))
  },
})
const userRepository = new PrismaUserRepository(prisma)
const simulator = createSimulatorService(matchRepository, { intervalMs: config.SIMULATOR_INTERVAL_MS, leaseMs: config.SIMULATOR_LEASE_MS, onError: (error) => console.error('Demo simulator tick failed.', error) })
const outboxPublisher = createOutboxPublisher(new PrismaOutboxRepository(prisma), realtime, {
  intervalMs: 100,
  onPublished: (details) => console.info(JSON.stringify({ metric: 'delivery_fanout', ...details })),
  onError: (error) => console.error('Delivery outbox publisher failed.', error),
})
const realtimeEventPublisher = createOutboxPublisher(new PrismaRealtimeEventRepository(prisma), realtime, {
  intervalMs: 100,
  continueOnError: true,
  onPublished: (details) => console.info(JSON.stringify({ metric: details.eventType === 'chat-message' ? 'chat_event_fanout' : details.eventType === 'ball-commentary' ? 'commentary_event_fanout' : 'prediction_event_fanout', ...details })),
  onError: (error) => console.error('Realtime event publisher failed.', error),
})
const aiProvider = createAiProvider(config)
if (!aiProvider.configured) {
  console.info('AI provider is not configured; commentary will use neutral factual fallback and Ask the Match will use computed facts.')
}
const commentaryWorker = createCommentaryWorker(new PrismaCommentaryRepository(prisma), aiProvider, {
  intervalMs: 500,
  onGenerated: (details) => console.info(JSON.stringify({ metric: 'commentary_generated', ...details })),
  onError: (error) => console.error('Commentary worker failed.', error),
})
const moderationProvider = createModerationProvider(config)
if (config.MODERATION_PROVIDER === 'unconfigured' || (config.MODERATION_PROVIDER === 'openai' && !config.MODERATION_API_KEY) || (config.MODERATION_PROVIDER === 'http' && !config.MODERATION_API_URL)) {
  console.warn('Chat moderation provider is not configured; chat submissions will fail closed with HTTP 503.')
}

const matchFactsRepository = new PrismaMatchFactsRepository(prisma)
const app = buildApp(config, {
  matches: createMatchService(matchRepository),
  auth: createAuthService(userRepository),
  simulator,
  realtime,
  replaySource: matchRepository,
  predictions: createPredictionService(new PrismaPredictionRepository(prisma)),
  chat: createChatService(new PrismaChatRepository(prisma), moderationProvider),
  ask: createAskService(matchFactsRepository, aiProvider),
  inningsSummary: createInningsSummaryService(matchFactsRepository, aiProvider),
  checkDatabase: async () => { await prisma.$queryRaw`SELECT 1` },
})

app.addHook('onClose', async () => { await simulator.stop(); await commentaryWorker.stop(); await outboxPublisher.stop(); await realtimeEventPublisher.stop(); realtime.close(); await prisma.$disconnect() })
simulator.start()
commentaryWorker.start()
outboxPublisher.start()
realtimeEventPublisher.start()

try {
  await app.listen({ host: config.HOST, port: config.PORT })
} catch (error) {
  app.log.error({ err: error }, 'Failed to start API server')
  await app.close()
  process.exitCode = 1
}

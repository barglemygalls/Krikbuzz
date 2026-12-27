# Krikbuzz Live — Phase 9 Status

**Phase:** AI commentary & Ask the Match  
**Status:** Implemented; Prisma validation, production build and application tests pass; PostgreSQL, live AI provider and browser walkthrough remain unverified in this environment  
**Date:** 2026-12-27

## Architecture

Phase 9 extends the existing Fastify, Prisma, PostgreSQL `RealtimeEventOutbox`, `RealtimeHub`, and `MatchStreamClient` architecture without modifying scoring rules, delivery sequences, predictions, chat, or ball replay.

### Asynchronous AI Commentary

- Scoring and delivery persistence (`PrismaMatchRepository.generateAndPersistNext()`) never call or wait for AI.
- A background `CommentaryWorker` (`backend/src/modules/ai/commentary.worker.ts`) polls persisted `Delivery` rows that have no `DeliveryCommentary` record yet (oldest first, bounded batch).
- For each delivery, `PrismaCommentaryRepository` builds a grounded `DeliveryCommentaryContext` directly from persisted DB rows (match, teams, innings, batter, bowler, runs, extras, wickets, and cumulative innings score/wickets/overs up to that delivery sequence).
- `CommentaryWorker` calls `AiProvider.generateCommentary(context)` when configured, validates the output (plain single-line prose, length 4–240 chars, no markdown/JSON, and scoreline grounding against the actual `runs/wickets`), and falls back to `buildFallbackCommentary(context)` (a neutral factual line) on missing configuration, timeout, error, or validation failure.
- Commentary and a typed `ball-commentary` event (`eventId: "ball-commentary:<matchId>:<seq>"`) are written together inside a single PostgreSQL transaction into `DeliveryCommentary` and `RealtimeEventOutbox`.
- Unique constraints on `DeliveryCommentary.deliveryId` and `(matchId, sequence)` prevent duplicate commentary per delivery even under retries or concurrent workers (`P2002` is treated as an idempotent skip).
- `GET /api/matches/:id/balls` (`listBallsAfter` and `listBallPage`) joins persisted `commentary` so reloaded or recovered balls include their commentary immediately.

### Ask the Match

- `POST /api/matches/:id/ask` is public (matching match/scorecard/ball/leaderboard/chat reads) and accepts `{ "question": "..." }` (`.strict()`, trimmed, 2–300 chars, no null bytes).
- Server-side per-IP sliding-window rate limit (`10` requests per `10s`) returns `429 ASK_RATE_LIMITED`.
- `PrismaMatchFactsRepository` loads persisted match state, teams, innings `scoreState`, players, extras aggregated directly from `Delivery` rows, and the latest 12 deliveries.
- `answerQuestionFromFacts()` computes all statistics deterministically in backend code (scores, wickets, overs, run rate, target/runs needed/balls remaining, top scorers, leading bowlers, extras breakdown, current batters/bowler, specific player stats, venue/teams, recent deliveries).
- Unrecorded or speculative topics (weather, pitch report, toss, umpires, crowd/capacity, DRS, ball speed, wagon wheel, partnerships/fall of wickets, predictions/win probability, player biographies, or unrecognized questions) explicitly return `dataAvailable: false`, `source: "unavailable"` **without** invoking the AI provider.
- When `dataAvailable: true` and an external `AiProvider` is configured, the provider receives only the pre-computed `factsSummary`. The response is validated for prose length, scoreline grounding, and any numeric tokens `>= 10` appearing in `factsSummary`; any failure or ungrounded number falls back cleanly to the deterministic backend answer (`source: "computed"`).
- Response preserves the required `{ answer }` contract and adds `{ source: "ai" | "computed" | "unavailable", dataAvailable: boolean }` for honest UI labeling.

## Database & Migration

Added `DeliveryCommentary` in `backend/prisma/schema.prisma` and migration `backend/prisma/migrations/20261230000000_ai_commentary/migration.sql`:

- `deliveryId` (`@unique`, FK → `Delivery.id` with `ON DELETE CASCADE`)
- `matchId`, `sequence` (`@@unique([matchId, sequence])`, indexed)
- `text` (`VarChar(320)`), `source` (`'AI' | 'FALLBACK'`), `provider` (`VarChar(48)`), `createdAt`

## AI Provider Configuration

Configured strictly through environment variables (`backend/src/config.ts`, `.env.example`), with no hardcoded keys:

- `AI_PROVIDER`: `unconfigured` (default) | `openai` | `http`
- `AI_API_KEY`: optional bearer key (required for `openai`)
- `AI_BASE_URL`: default `https://api.openai.com/v1`
- `AI_MODEL`: default `gpt-4o-mini`
- `AI_API_URL`: optional endpoint URL for `http` provider
- `AI_TIMEOUT_MS`: `250..15000` (default `4000`)

When `AI_PROVIDER` is `unconfigured` (or missing required URL/key), commentary uses neutral factual fallback lines and Ask the Match returns backend-computed factual answers.

## Realtime Integration

- Added `BallCommentaryEvent` (`{ type: "ball-commentary", eventId, matchId, seq, commentary: { text, source, createdAt } }`) to `MatchStreamFrame` in `shared/match-contract.ts`.
- Published through existing `RealtimeEventOutbox` and `RealtimeHub.publishNotification`, strictly scoped to the matching `matchId` and separate from ball `seq` progression.
- `server.ts` logs `commentary_generated` and `commentary_event_fanout` metrics.
- `MatchStreamClient` strictly validates `ball-commentary` frames and deduplicates by `eventId` in its own bounded `seenCommentaryEvents` set (1024 entries).

## Frontend

- **Ball-by-ball feed** (`MatchOverview` in `src/ui/App.tsx`): displays commentary beside each delivery with `AI` or `FACTUAL` label, merges history commentary and live `ball-commentary` events by `seq`, and shows `Generating commentary…` while pending.
- **Ask the Match** (`AskMatchView` at `/matches/demo/ask`): replaces the placeholder with suggested factual questions, accessible question form (300-char max), submitted question display, loading status, grounded answer with honest badge (`AI · GROUNDED` / `MATCH FACTS` / `DATA UNAVAILABLE`), empty state, and error + **Retry** state. Enabled **Ask the Match** link in the overview sidebar.
- Styled using the existing charcoal/ivory/muted-lime design tokens with responsive desktop and mobile layouts.

## Changed Files

- `backend/prisma/schema.prisma`
- `backend/prisma/migrations/20261230000000_ai_commentary/migration.sql` (new)
- `shared/match-contract.ts`
- `backend/src/config.ts`
- `.env.example`
- `backend/src/modules/ai/ai-provider.ts` (new)
- `backend/src/modules/ai/commentary.worker.ts` (new)
- `backend/src/modules/ai/prisma-commentary.repository.ts` (new)
- `backend/src/modules/ai/match-facts.ts` (new)
- `backend/src/modules/ai/ask.service.ts` (new)
- `backend/src/modules/ai/prisma-match-facts.repository.ts` (new)
- `backend/src/modules/matches/prisma-match.repository.ts`
- `backend/src/modules/realtime/outbox-publisher.ts`
- `backend/src/modules/realtime/prisma-realtime-event.repository.ts`
- `backend/src/modules/realtime/realtime-hub.ts`
- `backend/src/app.ts`
- `backend/src/server.ts`
- `src/features/matches/matchCentreApi.ts`
- `src/features/matches/stream/match-stream-client.ts`
- `src/ui/App.tsx`
- `src/ui/styles.css`
- `backend/tests/ai.test.ts` (new)
- `backend/tests/app.test.ts`
- `backend/tests/realtime.test.ts`
- `backend/tests/outbox-publisher.test.ts`
- `backend/tests/postgres.integration.test.ts`
- `src/features/matches/stream/event-processor.test.ts`
- `docs/PHASE_9_STATUS.md` (new)

## Verification

- `npx.cmd prisma validate --schema backend/prisma/schema.prisma` (placeholder `DATABASE_URL`) — **passed**.
- `npm.cmd run build` — **passed** (Prisma Client generate, frontend/backend `tsc`, Vite build).
- `npm.cmd test` — **passed**: `68` total, `61` passed, `0` failed, `7` skipped.
  - Covers fallback commentary across runs/extras/wickets, commentary & answer grounding validators, `CommentaryWorker` AI/fallback/hallucination/duplicate handling, OpenAI & HTTP provider success/failure, `answerQuestionFromFacts` computed stats & unavailable-data refusals, `AskService` grounding/fallback/rate-limiting, `POST /api/matches/:id/ask` API validation, post-commit outbox publication, match-scoped WebSocket fan-out without affecting ball `seq`, and frontend stream validation + deduplication.
- **PostgreSQL integration tests skipped (7/7)** because `TEST_DATABASE_URL` is not configured in this environment, including the new `DeliveryCommentary` + outbox persistence, duplicate prevention, ball-history join, and `PrismaMatchFactsRepository` Ask test.
- **Live external AI provider not verified** (no `AI_API_KEY` or `AI_API_URL` configured); provider paths were tested with stubbed `fetch` and mock providers.
- **Browser walkthrough not executed** against a live PostgreSQL + API + Web stack in this environment.

## Remaining Limitations

- Migration `20261230000000_ai_commentary` and the 7 PostgreSQL integration tests have not been executed against a live database here.
- No live OpenAI/HTTP LLM call was executed here (mocked/stubbed only).
- Commentary polling, Ask rate limiting, and outbox/WebSocket fan-out remain single-process; multi-instance operation requires distributed claiming/rate-limiting and shared pub/sub transport.
- `Ask the Match` uses deterministic intent routing + verified facts summary; very complex multi-clause natural-language questions outside recorded topics intentionally return `dataAvailable: false` rather than guessing.
- Push notifications, PWA, voice Ask, innings summaries, and unrelated redesigns remain out of scope.

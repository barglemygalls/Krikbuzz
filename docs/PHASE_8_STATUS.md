# Krikbuzz Live — Phase 8 Status

**Phase:** Realtime fan chat & AI moderation  
**Status:** Implemented; Prisma validation, build and in-memory/API/stream tests pass; PostgreSQL and live moderation provider remain unverified in this environment  
**Date:** 2026-12-27

## Architecture

Phase 8 extends the existing Fastify, Prisma, PostgreSQL `RealtimeEventOutbox`, `RealtimeHub`, and `MatchStreamClient` architecture without modifying ball delivery sequences, replay, or scoring logic. No database migration was needed because the Phase 4 `ChatMessage` model (`id`, `matchId`, `userId`, `text`, `moderation`, `moderationNote`, `createdAt`, `moderatedAt`) and Phase 7 `RealtimeEventOutbox` table already support moderated chat persistence and post-commit event publishing.

Write path for `POST /api/matches/:id/chat`:

1. Authenticate caller via bearer JWT (never trust client-provided author/user ID).
2. Validate strict `{ text }` JSON payload (trimmed, 1–500 chars, no null bytes, rejects extra fields such as `author`, `createdAt`, `moderation`).
3. Confirm match exists (`404 MATCH_NOT_FOUND`).
4. Enforce server-side per-user sliding-window rate limit (**5 messages per 10 seconds**); reject excess requests with `429 CHAT_RATE_LIMITED` and `Retry-After` before calling moderation.
5. Invoke the configured `ModerationProvider` synchronously and strictly validate its decision object (`{ allowed, category?, reason? }`).
   - Disallowed messages return `422 CHAT_MESSAGE_REJECTED` without persisting or broadcasting.
   - Unconfigured providers, timeouts, HTTP errors, network errors, or invalid provider responses **fail closed** with `503 MODERATION_UNAVAILABLE` without persisting or broadcasting.
6. Persist the approved `ChatMessage` (`moderation: 'APPROVED'`, server `createdAt`/`moderatedAt`) and a `RealtimeEventOutbox` row (`eventId: "chat-message:<id>"`) inside a single PostgreSQL `ReadCommitted` transaction.
7. The existing outbox publisher polls committed rows and fans out `{ type: "chat-message", eventId, matchId, message }` only to WebSocket subscribers of the same `matchId`.

## API Contracts

- `POST /api/matches/:id/chat`
  - Auth: Bearer token required (`401 UNAUTHORIZED` otherwise).
  - Body: `{ "text": "..." }` (`.strict()` schema; rejects empty, whitespace-only, `>500` chars, `\u0000`, and any extra fields with `400 VALIDATION_ERROR`).
  - `201 Created`: `{ "message": { "id", "matchId", "author": { "id", "name" }, "text", "createdAt" } }`.
  - `404 MATCH_NOT_FOUND`: unknown match ID.
  - `422 CHAT_MESSAGE_REJECTED`: blocked by moderation (not persisted, not broadcast).
  - `429 CHAT_RATE_LIMITED`: exceeded 5 messages per 10 seconds; includes `Retry-After` header (seconds) and `error.retryAfterMs`.
  - `503 MODERATION_UNAVAILABLE`: moderation provider unconfigured, timed out, errored, or returned invalid data (fail closed).
- `GET /api/matches/:id/chat`
  - Public read-only (anonymous allowed so logged-out users can read history).
  - Query: optional `limit` (`1..100`, default `50`), `before` (message ID), `after` (message ID). `before` and `after` are mutually exclusive (`.strict()` schema).
  - `200 OK`: `{ "matchId", "messages": [...], "hasMore": boolean, "nextCursor": string | null }`.
  - Always filters `moderation = 'APPROVED'` and returns `messages` in ascending chronological order (`createdAt`, `id` tie-breaker). Returns `400 INVALID_CURSOR` if `before`/`after` does not match an approved message in that match, and `404 MATCH_NOT_FOUND` for unknown matches.

## AI Moderation Provider Abstraction

Implemented in `backend/src/modules/chat/moderation.ts` with environment-only configuration (`backend/src/config.ts`, `.env.example`) and no hardcoded keys:

- `MODERATION_PROVIDER`: `unconfigured` (default) | `openai` | `http`
- `MODERATION_API_KEY`: provider bearer key (optional in schema; required for `openai`)
- `MODERATION_BASE_URL`: OpenAI-compatible base URL (default `https://api.openai.com/v1`)
- `MODERATION_MODEL`: model name (default `omni-moderation-latest`)
- `MODERATION_API_URL`: endpoint URL for `http` provider
- `MODERATION_TIMEOUT_MS`: request timeout (`250..15000`, default `4000`)

Supported providers:

- `openai`: calls `POST {baseUrl}/moderations`, strictly validates `results[0].flagged` and maps flagged categories (`hate`, `harassment`, `violence`/`threat`/`self-harm` → `threat`, `sexual`/`illicit` → `abuse`, fallback `policy`).
- `http`: calls `POST {MODERATION_API_URL}` with `{ text, matchId, userId }` and validates `{ allowed, category?, reason? }` with Zod.
- `unconfigured` (or missing required URL/key): returns a fail-closed provider that throws `503 MODERATION_UNAVAILABLE` on every submission. It never silently bypasses moderation.
- Tests inject deterministic mock `ModerationProvider` instances directly.

## Rate Limiting

Implemented in `backend/src/modules/chat/rate-limiter.ts` as a per-user sliding-window limiter (`5` messages per `10_000` ms) with lazy pruning and `retryAfterMs` reporting. Rate limits are enforced before moderation so abusive bursts cannot exhaust provider quota.

**Deployment limit:** The limiter stores windows in process memory (matching the existing single-process `RealtimeHub` and outbox publisher). Multi-instance deployments require a shared store such as Redis to enforce global rate limits accurately across API replicas.

## Realtime Integration

- `ChatRealtimeEvent` (`{ type: "chat-message", eventId: "chat-message:<id>", matchId, message }`) is added to `MatchStreamFrame` in `shared/match-contract.ts`.
- Chat events reuse `RealtimeEventOutbox` and `RealtimeHub.publishNotification`, staying strictly scoped to the matching `matchId` and completely separate from ball `seq` numbers.
- `server.ts` logs `chat_event_fanout` metrics separately from `prediction_event_fanout`.
- `MatchStreamClient` strictly validates `type`, `eventId`, `matchId`, and `message` fields (`id`, `matchId`, `text`, `createdAt`, `author.id`, `author.name`) and deduplicates chat events in a bounded `seenChatEvents` set (1024 entries), independent of prediction deduplication.

## Frontend

- Integrated **Fan chat** at `/matches/demo/chat` inside the existing match centre layout, preserving the score hero and tab bar above the chat panel. Enabled the **Fan chat** link in the match overview sidebar.
- Loads persisted chronological history (`GET /api/matches/demo/chat`), supports **Load older messages** (`before` cursor), merges live WebSocket messages and reconnect catch-up (`after` cursor on `ready`), and deduplicates by message ID.
- Displays connection status (`LIVE`, `RECONNECTING`, `OFFLINE`, etc.), loading, empty, and error/retry states.
- Logged-out users can read chat and see a clear sign-in prompt that preserves their return route (`/matches/demo/chat` or `/matches/demo/predictions`).
- Composer supports Enter-to-send / Shift+Enter newline, character counter (`500` max), pending/sending state, inline moderation rejection (`422`), rate-limit cooldown countdown (`429`), temporary unavailable/network error with Retry (`503`), and `401` expired-session handling while preserving the user's draft text and keeping focus in the composer.
- Styled using the existing dark charcoal/ivory/muted-lime design tokens with no fake users, fabricated chat messages, or decorative bloat, and responsive mobile layout (`<=767px`) that works alongside the bottom mobile navigation.

## Changed Files

- `shared/match-contract.ts`
- `.env.example`
- `backend/src/config.ts`
- `backend/src/modules/chat/moderation.ts` (new)
- `backend/src/modules/chat/rate-limiter.ts` (new)
- `backend/src/modules/chat/chat.service.ts` (new)
- `backend/src/modules/chat/prisma-chat.repository.ts` (new)
- `backend/src/modules/realtime/outbox-publisher.ts`
- `backend/src/modules/realtime/prisma-realtime-event.repository.ts`
- `backend/src/modules/realtime/realtime-hub.ts`
- `backend/src/app.ts`
- `backend/src/server.ts`
- `src/features/matches/matchCentreApi.ts`
- `src/features/matches/stream/match-stream-client.ts`
- `src/ui/App.tsx`
- `src/ui/styles.css`
- `backend/tests/chat.test.ts` (new)
- `backend/tests/app.test.ts`
- `backend/tests/realtime.test.ts`
- `backend/tests/outbox-publisher.test.ts`
- `backend/tests/postgres.integration.test.ts`
- `src/features/matches/stream/event-processor.test.ts`
- `docs/PHASE_8_STATUS.md` (new)

## Verification

- `npx.cmd prisma validate --schema backend/prisma/schema.prisma` (with placeholder `DATABASE_URL`) — **passed**.
- `npm.cmd run build` — **passed** (Prisma Client generation, frontend/backend TypeScript checks, and Vite production build).
- `npm.cmd test` — **passed**: `58` total, `52` passed, `0` failed, `6` skipped.
  - Covers rate limiter window & reset, unconfigured/OpenAI/HTTP moderation providers, fail-closed timeout/error/invalid-response behavior, chat service ordering (rate limit → moderation → persistence), `PrismaChatRepository` chronological pagination + atomic outbox write, API auth/validation/strict-body/422/429/503/GET history, post-commit outbox publication, match-scoped WebSocket fan-out without affecting ball `seq`, and frontend stream validation + deduplication.
- **PostgreSQL integration tests skipped (6/6)** because `TEST_DATABASE_URL` is not configured in this environment, including the new chat persistence + outbox + pagination + rejection test.
- **Live external AI moderation provider not verified** because no `MODERATION_API_KEY` or `MODERATION_API_URL` is configured here. All moderation provider tests ran against deterministic mocks / stubbed `fetch`.

## Local Setup

To run chat locally with moderation enabled:

1. Copy `.env.example` to `.env`, set `DATABASE_URL` and a unique `JWT_SECRET`.
2. Configure `MODERATION_PROVIDER="openai"` with `MODERATION_API_KEY` (or `MODERATION_PROVIDER="http"` with `MODERATION_API_URL`). While unconfigured, chat reads work and chat submissions intentionally fail closed with HTTP `503`.
3. Run `npm.cmd run db:up`, `npm.cmd run db:deploy`, `npm.cmd run db:seed`, and `npm.cmd run dev`.
4. Open `http://127.0.0.1:5173/matches/demo/chat`.

## Remaining Limitations

- PostgreSQL integration tests (migrations, transactions, tie-breaker cursor queries, outbox persistence) could not run without `TEST_DATABASE_URL`.
- No live external moderation provider call was executed in this environment (mocked/stubbed only).
- In-memory rate limiting and process-local outbox/WebSocket fan-out are suited for single-instance deployment only; multi-instance operation requires Redis (or equivalent shared transport/rate-limit store).
- Browser visual/E2E testing against a running PostgreSQL + API + Web stack was not executed here.
- AI commentary, Ask the Match, innings summaries, push notifications, and unrelated redesigns remain out of scope.

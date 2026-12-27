# Krikbuzz Live — Phase 11 Status

**Phase:** Final verification & deployment readiness  
**Status:** Production build, 71-test unit/API/stream suite (64 pass, 7 DB skipped), security/config hardening, Docker artifact, and single-process WebSocket fan-out load tests (50/250/500 fans) complete. PostgreSQL migrations/integration tests, live external AI/moderation providers, live Chrome walkthrough, and 100,000-fan scaling remain unverified in this environment.  
**Date:** 2026-12-27

## Audit Findings & Fixes

1. **WebSocket fan-out serialization hotspot (`backend/src/modules/realtime/realtime-hub.ts`)**:
   - `publish()` and `publishNotification()` previously executed `JSON.stringify(event)` and `Buffer.byteLength(...)` inside the per-client loop (`O(N)` serializations per event).
   - Fixed to serialize and measure byte length **once per published event**, reusing the encoded string across all subscribers of that match.
2. **Replay live-gap cleanup (`backend/src/modules/realtime/realtime-hub.ts`)**:
   - Added explicit `this.remove(client, 1013)` immediately after `socket.close(1013, ...)` on a live-gap close inside the replay drain loop so stale closing references are evicted immediately from `clientsByMatch`.
3. **Production configuration safety (`backend/src/config.ts`)**:
   - Rejects the `.env.example` placeholder `JWT_SECRET` when `NODE_ENV=production`.
   - Fails fast when `NODE_ENV=production` and `MODERATION_PROVIDER` / `AI_PROVIDER` is `openai` or `http` without its required API key or endpoint URL.
   - Added `TRUST_PROXY`, `WS_MAX_CONNECTIONS`, and `WS_MAX_CONNECTIONS_PER_MATCH` env controls (documented in `.env.example` and wired in `backend/src/app.ts` / `backend/src/server.ts`).
4. **Security headers & auth rate limiting (`backend/src/app.ts`)**:
   - Added `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and `Referrer-Policy: strict-origin-when-cross-origin` headers on all responses via an `onSend` hook.
   - Added per-IP sliding-window rate limiting on `POST /api/auth/login` and `POST /api/auth/signup` (`20` requests / `60s`, returning `429 AUTH_RATE_LIMITED` + `Retry-After`) reusing `createSlidingWindowRateLimiter`.
5. **Load-test harness (`backend/scripts/load-test-ws.ts`, `npm run loadtest:ws`)**:
   - Built a repeatable script testing concurrent fans, live ball broadcasting, mid-stream disconnects (`--disconnect-pct`), reconnect replay from contiguous `since` cursors, gap/duplicate/error detection, latency percentiles, throughput, CPU, and memory.
   - Updated ramp-up batching (`--batch 50`) after an unbatched 250-connection simultaneous burst hit a Windows localhost TCP socket error on fan 232.
6. **Container deployment assets**:
   - Added multi-stage [backend/Dockerfile](file:///c:/Users/tarun/Desktop/Krik/backend/Dockerfile) running as non-root `node` user with `/api/health` Docker healthcheck, and [.dockerignore](file:///c:/Users/tarun/Desktop/Krik/.dockerignore).

## Reliability & Correctness Review

- **Auth & roles**: `scrypt` hashed passwords (`password.ts`), HS256 JWT (`12h` expiry), `active` user check on every authenticated lookup (`auth.service.ts`), server-enforced `assertRole('admin')` on `POST /api/matches/:id/simulate`, auth rate limiting (`20/60s` per IP).
- **Scoring & sequencing**: Single authoritative reducer (`scoring.ts`) and single delivery write path (`PrismaMatchRepository.generateAndPersistNext()`) protected by `SELECT ... FOR UPDATE` on `Match` and `SimulatorLease`, unique `(matchId, sequence)` constraint, atomic `Delivery` + `Innings` + `PredictionWindow` + `Prediction` + `OutboxEvent` + `RealtimeEventOutbox` transaction.
- **Event isolation**: Ball stream uses contiguous numeric `seq` via `OutboxEvent`; prediction, chat, and AI commentary events use independent string `eventId` values via `RealtimeEventOutbox` and never consume or mutate ball `seq`. Verified with new interleaved regression test in `backend/tests/realtime.test.ts`.
- **Reconnect recovery**: `RealtimeHub` registers before reading high-water `seq`, pages persisted history through high-water, buffers concurrent live events, drains without overlaps, and emits `ready`. Client deduplicates by `seq` and per-type `eventId` sets, detects gaps, and catches up via `/api/matches/:id/balls`.
- **Outbox & restart recovery**: Both publishers poll committed `publishedAt IS NULL` rows after startup and retry failed marks safely; duplicates are ignored by sequence/eventId-aware clients. Simulator ownership uses database-backed leases (`SimulatorLease`).
- **Chat & AI safety**: Chat rate limits (`5/10s` per user) run before moderation; moderation fails closed (`503`) on unconfigured/timeout/error/invalid responses; rejected text (`422`) is never persisted or broadcast. Commentary runs asynchronously with unique DB constraints and neutral factual fallback. Ask computes stats deterministically in backend code, refuses unrecorded topics without invoking LLMs, and validates numeric grounding.

## Verification Results

### Static & Build
- `npx.cmd prisma validate --schema backend/prisma/schema.prisma` (placeholder `DATABASE_URL`) — **passed**.
- `npm.cmd run build` (Prisma Client generate, frontend/backend `tsc`, Vite build) — **passed** (CSS `42.27 kB`, JS `290.48 kB`).

### Automated Tests (`npm.cmd test`)
- **71 total: 64 passed, 0 failed, 7 skipped**.
- Skipped (7/7): `backend/tests/postgres.integration.test.ts` — `TEST_DATABASE_URL` is not configured, and neither `docker` nor `psql` is installed in this environment.

### Real Measured WebSocket Load Tests (`npm.cmd run loadtest:ws`)
Run on Windows Node.js `v24.14.0` with **server and all clients sharing one local process**, `10` balls published, `20%` mid-stream disconnect + replay reconnect (note: `p95`/`max` latencies include the intentional reconnect/replay window of dropped fans):

| Clients | Batch | Reconnected | Connect (ms) | Reconnect (ms) | Frames | Throughput (fps) | p50 (ms) | p95 (ms) | p99 (ms) | Gaps / Dupes / Errors | RSS (MB) | Heap (MB) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: | ---: | ---: |
| 50 | unbatched | 10 | 608.9 | 98.0 | 550 | 470.0 | 35.50 | 284.58 | 702.34 | 0 / 0 / 0 | 106.7 | 27.2 |
| 250 | unbatched | — | — | — | — | — | — | — | — | failed on fan 232 (socket error) | — | — |
| 250 | 50 | 50 | 1789.8 | 293.7 | 2750 | 2027.7 | 78.68 | 529.78 | 775.96 | 0 / 0 / 0 | 124.0 | 30.3 |
| 500 | 50 | 100 | 2467.9 | 395.5 | 5500 | 3985.6 | 155.88 | 540.60 | 729.66 | 0 / 0 / 0 | 132.4 | 33.2 |

## What Happens at 100,000 Fans (Honest Assessment)

**100,000 concurrent connections are NOT verified and NOT supported by the current single-process deployment.**

- Default gateway caps are `maxConnections: 5_000` and `maxConnectionsPerMatch: 2_000` (excess connections close with `1013`).
- Reaching 100,000 concurrent fans requires:
  1. **Horizontal WebSocket gateways** (e.g., 20–50+ pods/instances behind a L4/L7 load balancer with tuned `ulimit -n`, TCP backlog, and keep-alive).
  2. **Shared pub/sub transport** (e.g., Redis Pub/Sub or NATS) so the single outbox publisher broadcasts committed events to *all* gateway nodes.
  3. **Shared rate limiting** (Redis) for chat (`5/10s`), auth (`20/60s`), and Ask (`10/10s`).
  4. **Distributed outbox claiming** (or single dedicated publisher/worker process with leader election) and read replicas / indexed connection pooling (PgBouncer) for reconnect replay bursts.
  5. **Reconnect jitter & CDN edge caching** for static frontend assets and public match/scorecard reads.

## Deployment Checklist & Operator Guidance

1. Provision PostgreSQL 16+ and set a strong unique `DATABASE_URL` and `JWT_SECRET` (32+ random chars; placeholder is rejected in production).
2. Set `NODE_ENV="production"`, `HOST="0.0.0.0"`, `PORT="3001"`, and your exact frontend origin in `CORS_ORIGIN`.
3. Set `TRUST_PROXY="true"` only when running behind a reverse proxy that strips/sets `X-Forwarded-For`.
4. Configure moderation (`MODERATION_PROVIDER="openai"` + `MODERATION_API_KEY`, or `http` + `MODERATION_API_URL`). Note: leaving `unconfigured` keeps chat reads working while writes intentionally fail closed with HTTP `503`.
5. Configure AI (`AI_PROVIDER="openai"` + `AI_API_KEY`, or `http` + `AI_API_URL`). Leaving `unconfigured` uses neutral factual commentary and backend-computed Ask answers.
6. Run migrations before starting the API:
   ```bash
   npm run db:deploy
   npm run db:seed   # optional: seeds demo match; set SEED_ADMIN_* to seed admin
   ```
7. Build and serve frontend (`dist/`) via static host/CDN proxying `/api` and `/ws` to the backend.
8. Build and run backend via `docker build -f backend/Dockerfile -t krikbuzz-api .` (or `npm run start:api` after `npm run build`).
9. Monitor `/api/health` (liveness) and `/api/health/ready` (DB readiness), plus structured JSON stdout logs: `ws_replay`, `ws_sequence_gap`, `ws_disconnect`, `delivery_fanout`, `prediction_event_fanout`, `chat_event_fanout`, `commentary_event_fanout`, `commentary_generated`.

## Challenge Walkthrough Steps

1. **Setup**: Copy `.env.example` to `.env`, configure PostgreSQL, `JWT_SECRET`, optional `SEED_ADMIN_*`, and moderation/AI keys. Run `npm run db:up`, `npm run db:deploy`, `npm run db:seed`, `npm run dev`.
2. **Auth & Admin Role**: Open `/signup`, create a fan account, confirm `/profile` shows your name/email/`Fan`. Attempt `POST /api/matches/demo/simulate` with the fan JWT → `403 FORBIDDEN`. Repeat with the seeded admin JWT → `200`.
3. **Live Simulator & Balls**: Open `/matches/demo`. Verify `PERSISTENT DEMO` badge, `LIVE` connection state, advancing deliveries every ~3s, live score updates, and commentary (`AI` or `FACTUAL`) attached beneath each ball.
4. **Disconnect / Reconnect Replay**: In browser DevTools, toggle Network → **Offline** for 2–3 deliveries, then back **Online**. Verify status shifts to stale/reconnecting and returns to `LIVE` with all missed deliveries recovered in ascending `seq` order and zero duplicates.
5. **Predictions & Leaderboard**: Open **Predict** (`/matches/demo/predictions`), pick `0-5`, `6-10`, or `11+` while an over is `OPEN`. Confirm duplicate/modify attempts fail (`409`). Watch it lock at the first delivery of the over, score after over completion (exact `10`, adjacent `3`, else `0`), and populate **Leaderboard** (`/matches/demo/leaderboard`) with `YOU` highlighted.
6. **Fan Chat Moderation & Rate Limit**: Open **Fan chat** (`/matches/demo/chat`). Post a normal message (persists & broadcasts live to a second browser tab). Post an abusive message → `422` inline alert, draft preserved, never appears in feed. Send >5 messages within 10s → `429` countdown cooldown.
7. **Ask the Match**: Open **Ask the Match** (`/matches/demo/ask`). Click `"What is the current score?"` / `"Who is the top scorer?"` → grounded factual response. Ask `"What is the weather forecast?"` → explicit `DATA UNAVAILABLE` refusal without inventing data.
8. **Scaling Discussion**: Show `npm run loadtest:ws -- --clients 500 --balls 10 --disconnect-pct 20 --batch 50` and walk through the 100k scaling gaps documented above.

## Unresolved Limitations

- `docker` and `psql` are not installed in this environment and no `TEST_DATABASE_URL` or `.env` is configured; all **4 Prisma migrations** (including `20261230000000_ai_commentary`) and all **7 PostgreSQL integration tests** remain unexecuted here.
- Automated Chrome DevTools visual walkthrough could not run (`DevToolsActivePort` missing).
- No live external OpenAI/HTTP moderation or LLM provider call was executed here (verified via mocks/stubbed `fetch`).
- Single-process architecture only: in-memory rate limits, local outbox polling, and local `RealtimeHub` fan-out do not coordinate across multiple API instances.
- Load testing covered up to `500` local co-located clients; distributed load testing against dedicated gateways and real PostgreSQL remains required before any production capacity claim above single-node limits.

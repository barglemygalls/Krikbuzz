# Krikbuzz Live

A real-time, server-authoritative cricket match centre built with **React 19 + TypeScript + Vite**, **Fastify 5 + WebSockets**, and **PostgreSQL + Prisma 6**.

> **Honest demo labeling:** Live simulated matches use `id: "demo"` and are visibly marked **DEMO** throughout discovery and the match centre. External AI and moderation providers default to `unconfigured` (commentary and innings summaries fall back to deterministic factual output; chat writes fail closed with HTTP `503` until a moderation provider is configured).

---

## Key Features

- **Real-time match centre & lossless replay**: PostgreSQL-backed delivery sequences (`@@unique([matchId, sequence])`), transactional outbox publishing, per-match WebSocket fan-out (`/ws?matchId=<id>&since=<seq>`), gap detection, and automatic ordered reconnect replay without duplicates or missing balls.
- **Persistent cricket scoring engine**: Deterministic scoring rules covering dots, 1/2/3/4/6 runs, strike rotation, wides, no-balls, byes, leg-byes, maidens, dismissals (bowler credit vs run-out), all-out/overs/target completion, and full batting/bowling scorecards.
- **Demo match lifecycle**: Plays a complete 2-innings T5 match, displays the authoritative result, pauses for `DEMO_RESET_PAUSE_MS` (default `15_000` ms), and atomically resets match-scoped state while preserving all `User` accounts and notifying connected/offline clients via `match-reset` + monotonic `generation`.
- **Server-authoritative over predictions & leaderboard**: One prediction per user per over (`0-5`, `6-10`, `11+`), locked transactionally at the first delivery (`409` on late/duplicate/modify), scored automatically at over completion (`10` exact / `3` adjacent / `0` otherwise), and ranked deterministically.
- **Moderated fan chat**: Authenticated `POST`, paginated chronological `GET`, server-enforced `5 messages / 10s` sliding-window rate limit (`429`), replaceable AI moderation provider (`openai` / `http`), fail-closed `503` when unconfigured or failing, HTTP `422` on rejection.
- **Grounded AI features**:
  - **Async per-ball commentary**: Runs out-of-band after delivery commit, validated against real scorelines, with deterministic factual fallback.
  - **3-point innings summary** (`GET /api/matches/:id/summary`): Batting, bowling, and tempo/chase/result highlights computed from persisted facts, with optional grounded AI phrasing.
  - **Ask the Match** (`POST /api/matches/:id/ask`): Answers stored facts (score, top scorer, bowling, extras, player lookup, recent deliveries) and explicitly refuses unrecorded topics (weather, toss, DRS, predictions).
- **Resilient frontend UX**: Dark forest-charcoal sports aesthetic (`Barlow Condensed` + `Manrope`), live **This Over** ball strip, color-coded ball-by-ball feed with over-break summaries, **offline scorecard cache** (`CACHED` state with one-tap retry), opt-in deduplicated **browser wicket notifications** + dismissible in-app toast, split-editorial auth pages, and live profile prediction stats.
- **Multi-instance Pub/Sub bridge**: `backend/src/modules/realtime/pubsub-bridge.ts` provides a zero-dependency cross-node fan-out adapter (tested with a 2-node in-memory bus) for Redis Pub/Sub deployments while keeping PostgreSQL as the durable replay source.

---

## Quick Start (Fresh Clone)

### Prerequisites
- Node.js 20+ (verified on `v24.14.0`)
- PostgreSQL 16+ (via Docker Compose or local install)

### Setup

```bash
# 1. Install dependencies
npm install

# 2. Configure environment
cp .env.example .env
# Edit .env as needed (JWT_SECRET >= 32 chars, DATABASE_URL, optional AI/moderation keys)

# 3. Start PostgreSQL (Docker Compose)
npm run db:up

# 4. Generate Prisma client, apply migrations, and seed the demo match
npm run db:generate
npm run db:deploy
npm run db:seed

# 5. Start API (3001) + Vite frontend (5173)
npm run dev
```

Open `http://127.0.0.1:5173`.

> **Optional admin user:** Set `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` before running `npm run db:seed`. No default admin account is created.

---

## Production Build & Test Commands

```bash
# Production build (stop any running API process on Windows first so prisma generate can update its DLL; set NODE_ENV=production for minified React)
NODE_ENV=production npm run build
# PowerShell:
# $env:NODE_ENV="production"; npm.cmd run build

# Full test suite (unit, API, WebSocket, frontend stream, and PostgreSQL integration)
TEST_DATABASE_URL="postgresql://user:pass@localhost:5432/krik_test?schema=public" npm test

# PostgreSQL integration tests only
TEST_DATABASE_URL="postgresql://user:pass@localhost:5432/krik_test?schema=public" npm run test:db

# Frontend stream, cache, and notification tests only
npm run test:frontend

# Staged WebSocket load test
npm run loadtest:ws -- --clients 500 --balls 10 --disconnect-pct 20 --batch 50
```

---

## API Overview

| Method & Path | Auth | Purpose |
| --- | --- | --- |
| `GET /api/health` | Public | Liveness (`{ "status": "ok" }`) |
| `GET /api/health/ready` | Public | PostgreSQL readiness (`200` / `503`) |
| `POST /api/auth/signup` / `POST /api/auth/login` | Public | Issue HS256 JWT + public user object (rate-limited `20/60s`) |
| `GET /api/auth/me` | Bearer | Current authenticated user |
| `GET /api/matches` | Public | List matches (demo clearly labeled) |
| `GET /api/matches/:id` | Public | Match details (`404` if missing) |
| `GET /api/matches/:id/balls?since=<seq>&limit=<n>` | Public | Strictly ascending persisted deliveries |
| `GET /api/matches/:id/scorecard` | Public | Innings scorecard, `status`, `resultText`, `generation` |
| `GET /api/matches/:id/summary?innings=<n>` | Public | 3-highlight grounded innings summary (`ai` / `computed`) |
| `GET /api/matches/:id/predictions` | Optional Bearer | Prediction window state (+ own prediction if signed in) |
| `POST /api/matches/:id/predictions` | Bearer | Submit `0-5`, `6-10`, or `11+` before over start |
| `GET /api/matches/:id/leaderboard` | Public | Persisted ranked prediction standings |
| `GET /api/matches/:id/chat?limit=<n>&before=<id>&after=<id>` | Public | Chronological paginated chat history |
| `POST /api/matches/:id/chat` | Bearer | Rate-limited (`5/10s`), moderated (`422` reject / `503` unconfigured) |
| `POST /api/matches/:id/ask` | Public | Grounded factual Q&A (`ai` / `computed` / `unavailable`) |
| `POST /api/matches/:id/simulate` | Admin | Start/stop demo simulator (`403` for fans) |
| `WS /ws?matchId=<id>&since=<seq>` | Public | Ordered live events (`ball`, `ready`, `match-reset`, predictions, chat, commentary) |

---

## Scaling Notes & Honest Limitations

- **Single-process verified capacity**: Tested up to `500` co-located local WebSocket fans (`0` gaps, `0` duplicates, `0` errors) using `backend/scripts/load-test-ws.ts`. Default caps are `WS_MAX_CONNECTIONS=5000` and `WS_MAX_CONNECTIONS_PER_MATCH=2000`.
- **100,000 concurrent fans**: **Not tested or supported** on a single Node process. Reaching 100k requires multiple WebSocket gateway instances connected via Redis Pub/Sub (adapter interface provided in `backend/src/modules/realtime/pubsub-bridge.ts`), Redis-backed rate limiters, connection pooling (PgBouncer), load balancing, and multi-node load testing.
- **External AI & moderation**: OpenAI and HTTP provider adapters are implemented and validated via mocked HTTP tests; live external provider API calls require supplying real credentials via `.env`.
- **Demo match only**: Live match-centre routes are backed by the persistent `demo` match; other match IDs display a clear unavailable state with navigation back to live matches.
- **Documentation**: See `docs/DESIGN_SYSTEM.md`, `docs/REALTIME_UX_AND_ARCHITECTURE.md`, and `docs/FINAL_CHALLENGE_AUDIT.md` for architecture and audit details.

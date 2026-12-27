# Krikbuzz Live — Realtime UX and Architecture Boundaries

## Architectural posture

Start with a modular TypeScript backend and a separate web client, backed by PostgreSQL. Keep domain modules explicit and deploy the backend on persistent infrastructure that supports WebSockets. NestJS, Prisma, Redis, Socket.IO, and a particular AI provider remain candidate choices, not finalized commitments. Avoid microservices until measured load or isolation needs justify them.

## Frontend feature boundaries

- **Matches:** discovery, match summary, status, loading/error states.
- **Match centre:** score summary, innings context, scorecard, ball feed, section navigation.
- **Predictions:** submission state, lock state, result, leaderboard presentation.
- **Chat:** message stream, composer state, moderation/rate-limit feedback.
- **Ask:** question submission and grounded answer states.
- **Identity:** signup/login, bearer token lifecycle, profile, role-aware navigation.
- **Realtime client:** connection lifecycle, sequence tracking, replay recovery, deduplication, freshness indicator.

Feature boundaries describe UI responsibility and do not require a specific folder structure. The UI consumes API data and events; it does not calculate authoritative score or grant roles.

## Backend module boundaries

- **Auth/users:** signup, login, password hashing, bearer token validation, fan/admin authorization.
- **Matches/deliveries:** match reads, persisted delivery history, sequence ordering, derived scoring state.
- **Scoring/simulator:** deterministic delivery rules and single-owner `demo` generation at the required cadence.
- **Realtime:** authenticated match subscription, live fan-out, replay coordination, gap recovery support.
- **Predictions:** eligibility, uniqueness, lock timing, post-over scoring, leaderboard reads.
- **Chat:** persistence, per-user rate limiting, moderation decision, realtime message delivery.
- **AI:** asynchronous commentary, grounded Ask retrieval/answering, provider failure handling, optional innings summary jobs.
- **Admin:** privileged simulator control, checked on server for admin role.

These may initially be modules in one application/process. Durable storage owns facts; background work and transport adapters can be separated later.

## Required API integration points

Preserve exactly the externally mandated paths and request/response conventions:

- `GET /api/health` → `{ "status": "ok" }`
- `POST /api/auth/signup`, `POST /api/auth/login` → `{ "token": "...", "user": {} }`
- `GET /api/matches`
- `GET /api/matches/:id/balls?since=<seq>` → `{ "balls": [] }`, every sequence strictly greater than `since`
- `/ws?matchId=<id>&since=<seq>` → JSON ball messages with `type: "ball"`, increasing `seq`, and delivery data needed by client
- `POST /api/matches/:id/predictions` with innings, over, and one allowed bucket
- `GET /api/matches/:id/leaderboard`
- `POST /api/matches/:id/chat` with text; moderation rejection is HTTP 422
- `POST /api/matches/:id/ask` with question → `{ "answer": "..." }`
- `POST /api/matches/:id/simulate` is admin-only

The brief does not define every response field, chat event, scorecard endpoint, or history pagination shape. Those remain contract decisions to settle before implementation; do not silently expand or rename mandatory contracts.

## Ball lifecycle and failure boundaries

1. Single-owner simulator generates a delivery for match `demo`.
2. Deterministic scoring domain validates the input and computes legal-ball, run, wicket, and innings effects.
3. A database transaction persists the delivery and sequence, with consistent state changes. Sequence uniqueness is enforced durably.
4. After commit, publish the persisted event to local clients and/or cross-instance transport.
5. WebSocket nodes fan out to match subscribers in sequence order.
6. Client immediately updates score and feed from the event, deduplicating by match/sequence.
7. AI commentary is scheduled asynchronously with only delivery-grounded context. Its completion may arrive later and attaches to the corresponding delivery.

Never wait for AI before committing or broadcasting a ball. Publishing before commit risks clients seeing a non-durable event. Publishing after commit has a crash window between commit and notification; replay repairs it. A transactional outbox is a later reliability option if a durable cross-process handoff is needed. Simulator ownership must be coordinated if multiple replicas can run it.

## Replay and reconnect UX

The client remembers its highest contiguous applied sequence. On connect it sends `since`. Server reads durable balls with `seq > since` in ascending order. To prevent live events overtaking replay, subscribe and buffer live events, establish a committed high-water sequence, replay through it, then drain the buffer in order and continue live. Client deduplicates repeats, detects any missing sequence, pauses application past the gap, and requests replay again. Large recovery windows may be paginated while preserving sequence continuity.

UI states: connected; reconnecting; catching up/replaying; live after recovery; stale while disconnected; and unrecoverable error with retry guidance. Keep the latest known score visible but mark it stale. A ball event updates score and feed immediately. AI commentary may attach later. Avoid rapidly animating a large replay backlog.

## Prediction lifecycle

Server checks authenticated user, match/innings/over, whether the over has started, and uniqueness for the user+match+innings+over. Submission is persisted atomically to prevent concurrent duplicates. At over start the prediction locks. At over completion, runs are bucketed and persisted result points are computed: exact 10, one adjacent bucket 3, otherwise 0. Leaderboard derives from persisted outcomes. Client state is a representation, never the authority for open/locked eligibility.

The contract leaves treatment of penalty runs, future-over submissions, innings transition boundaries, and prediction result response details unresolved. Settle these before Phase 4/9 implementation.

## Chat lifecycle

Authenticate and apply the 5-per-10-second server limit; invoke moderation; only accepted text is persisted and broadcast. Rejection returns HTTP 422 and is not presented as a published message. Provider failure policy must be chosen explicitly; fail-open risks abusive publication, while fail-closed reduces chat availability. Expose a clear temporary-unavailable state if safe policy blocks submission. Keep moderation outside the scoring path.

## AI grounding and failure behavior

- **Commentary:** enqueue after ball persistence; context contains the delivery and only verified associated match facts. Generate one concise line per ball where service is available. Label it AI-generated, associate it with sequence, validate output against known event facts where practical, and tolerate late/missing output.
- **Ask:** retrieve stored match facts first. Compute numeric answers in application/domain logic where possible. The model phrases only supplied facts; missing data yields explicit unavailability. Validate numerical claims or return computed result directly. Preserve `{ "answer": "..." }` contract.
- **Moderation:** synchronous to acceptance decision, but bounded by timeout and safe provider-failure policy.
- **Innings summary (good-to-have):** trigger an asynchronous job after committed innings completion; summarize three supported highlights from stored data. Never hold up scoring.

## Redis and deployment evolution

Redis Pub/Sub can inform each WebSocket instance of a committed live event and support ephemeral coordination/rate limits. It does not retain messages for disconnected subscribers, guarantee durable delivery, or replace PostgreSQL replay. Every event has durable sequence history. At two or more nodes, clients connected to either node receive cross-node notifications; reconnect gaps are repaired from database. Add an outbox/durable stream if measured publication-loss risk warrants it.

Deploy the web client separately if useful, but place API, simulator ownership, and realtime processes on persistent runtime. Database and Redis are managed/operated dependencies to be selected later. Do not assume serverless request hosting can sustain the required simulator and WebSocket connections without an appropriate persistent component.

## 100,000-fan risk model

Likely first constraints: socket connection capacity, fan-out bandwidth and CPU, replay query amplification, and synchronized reconnect bursts. Evolve through measured horizontal WebSocket scaling, Redis live distribution, indexed match/sequence access, paginated replay, bounded outbound queues/backpressure, reconnect jitter, and read caching only where freshness is explicit. Track connected sockets, fan-out latency percentiles, sequence gaps, replay duration, publish failures, database saturation, and reconnect rates. Load-test both steady delivery and burst recovery, including the 50-client evaluation case.

## Unresolved decisions carried forward

1. Final stack choices: frontend/backend framework, ORM, WebSocket library, Redis use, hosting, and AI provider.
2. Full match, scorecard, ball, chat, and leaderboard response/event fields; only specified contracts are fixed.
3. Cricket edge rules: illegal deliveries, penalty runs, innings transitions, over completion, and supported scorecard derivations.
4. Admin bootstrap and token expiry/refresh/logout policy.
5. Moderation timeout/failure behavior and provider latency/cost constraints.
6. Prediction timing for future overs and exact bucket treatment.
7. Demo teams/player seed content, if any, and how every seeded fact is labeled.
8. Realtime service target (including what “within one second” measures) and operational alert thresholds.

## Phase 1 completion checklist

- [x] Product vision, principles, users, and feature boundaries documented.
- [x] Dark-first visual tokens, typography, spacing, responsive grid, component behavior, accessibility, and motion documented.
- [x] Discovery, match centre, scorecard, predictions, leaderboard, chat, Ask, auth, and profile specified.
- [x] Mobile and desktop behaviors and breakpoints documented.
- [x] Demo honesty and realtime/replay states documented.
- [x] Phase 0 architecture findings preserved, with assumptions still marked undecided.
- [x] Required API contracts retained without renaming.
- [x] Documentation only; no application code or dependencies changed.

**Phase 2 gate:** review and accept the product/visual specifications, then implement only the frontend shell, navigation, layouts, and foundational UI components against this system.


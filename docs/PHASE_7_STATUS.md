# Krikbuzz Live — Phase 7 Status

**Phase:** Over predictions and live leaderboard  
**Status:** Implemented; build and application tests pass; PostgreSQL integration remains unverified in this environment  
**Date:** 2026-12-29

## Prediction lifecycle

The public buckets are `0-5`, `6-10`, and `11+`. One signed-in user can create one prediction for a `(user, match, innings, over)` key. The existing unique constraint enforces this in PostgreSQL; the API does not expose an edit or replacement operation.

The durable over window progresses through `OPEN → LOCKED → COMPLETED → SCORED`. `ABANDONED` is used when a match is marked completed while a window is still open or locked. A completed innings during an over (for example, target reached or all out) is an authoritative cricket result: the partial over is scored. An interrupted live over remains locked and unscored; restarting the simulator continues from the persisted innings state.

Window state is generated from server state. With no over delivery yet, the next over is open. A window is locked by the first delivery, not by a browser timer or by six generated deliveries. The prediction API rejects an innings/over that is not the active upcoming over. Anonymous GET returns public state and participation count but never another user's prediction. An authenticated GET includes only that caller's prediction.

## Locking and race prevention

Both `PrismaPredictionRepository.submit()` and `PrismaMatchRepository.generateAndPersistNext()` lock the match row with `SELECT … FOR UPDATE` before reading or changing prediction/innings state. They use the same lock order. If submit acquires the lock first, its valid prediction commits and the delivery transaction then locks it. If scoring acquires the lock first, it persists the first delivery and window lock; submit then observes the delivery/locked window and returns `409 PREDICTION_WINDOW_CLOSED`. No request can commit after the first delivery because it saw stale browser state.

The score transaction writes the delivery, innings state, window lock/result, prediction awards and realtime outbox rows together. A rollback removes all of those changes. Database uniqueness protects one prediction per user/over and deterministic unique event IDs prevent duplicate result notifications. Only rows still in `LOCKED` state are scored.

## Scoring rules

Over runs are summed from persisted `Delivery.totalRuns` rows for the match, innings ID and over number. This includes wides, no-balls and other recorded extras. The over finishes when the scoring reducer completes six legal balls, or when the reducer explicitly marks the innings complete. Wides and no-balls do not count toward the six legal deliveries.

Actual totals map to `0-5` for 0–5 runs, `6-10` for 6–10, and `11+` for 11 or more. Exact bucket earns 10 points, adjacent bucket earns 3, and the non-adjacent pair (`0-5` vs `11+`) earns 0. The pure `bucketForRuns` and `scorePrediction` functions are deterministic and independently tested.

## Database and migrations

The Phase 4 `Prediction` model is retained. Its existing unique user/match/innings/over key, `actualRuns`, `actualBucket`, `points`, `createdAt`, and `settledAt` fields support submission and results. The `PredictionStatus` enum now includes `OPEN`, `LOCKED`, `COMPLETED`, `SCORED` and `ABANDONED` (`SETTLED` is renamed to `SCORED`).

Migration `20261229000000_predictions_realtime` adds `PredictionWindow`, unique per match/innings/over, and `RealtimeEventOutbox`, with event ID uniqueness, match foreign key, publication retry fields and indexes. The existing delivery outbox and ball sequence are unchanged. Prediction notification IDs are independent of ball sequence numbers.

Leaderboard totals are queried from scored Prediction rows. There is no cached points total to invalidate. Entries sort by points descending, exact prediction count descending, completed prediction count descending, display name ascending, then user ID ascending. Rank is the resulting stable row position, so tied point totals have deterministic ranks.

## API

- `POST /api/matches/:id/predictions` accepts `{ "innings": 1, "over": 5, "bucket": "6-10" }`. It requires a valid bearer token and rejects extra scoring/points fields, invalid buckets, inactive or nonexistent innings/overs, closed windows and duplicates. Successful submissions return `201` and the caller's prediction.
- `GET /api/matches/:id/predictions` returns the current upcoming window, state, participation count and the caller's prediction only when a valid bearer token is supplied. Optional `innings` and `over` must be provided together. The default response includes the latest scored over and the caller's result for it as `recentResult`.
- `GET /api/matches/:id/leaderboard` returns `{ matchId, entries }` with rank, user ID, display name, points and completed/exact counts.

The server rejects requests after an over starts even if the client still displays an enabled control. No client request field can set actual runs, points, status or another user's ID.

## Realtime integration

Ball frames remain `{ type: "ball", seq, ... }` and continue through the Phase 6 contiguous sequence/replay path. Prediction messages use their own `eventId` and are sent as typed `prediction-window-open`, `prediction-window-locked`, `prediction-window-abandoned`, `over-completed`, `prediction-results` and `leaderboard-updated` events. These messages do not consume or alter `seq`.

Prediction changes write to `RealtimeEventOutbox` inside the same transaction as their authoritative state. The outbox publisher sends only committed rows and marks them after fan-out; retry can duplicate a notification, so clients deduplicate by `eventId`. Prediction events are not replayed as ball history. On WebSocket `ready` or a prediction notification, the frontend re-queries prediction state and leaderboard APIs. Those APIs remain authoritative after reconnect.

As with Phase 6, the publisher and fan-out hub are process-local. A multi-instance deployment needs shared transport or coordination for immediate cross-instance notification. Persisted state remains recoverable through HTTP queries.

## Frontend

The match centre's overview sidebar now links directly to **Predictions** and **Leaderboard**. The Predictions tab shows the upcoming innings/over, exact bucket choices, the one-time selection, accurate status labels for all server states (`OPEN`, `LOCKED`, `COMPLETED`, `SCORED`, `ABANDONED`), per-over legal-ball progress (`legalBalls % 6 / 6`), and honest pending/scored/abandoned states. Results display server-provided `actualRuns`, `actualBucket`, and authoritative `points` without client-side scoring or duplicate points text, plus leaderboard links on both current and recent completed results.

Expired/invalid bearer tokens (`401`) are cleared from local storage and fall back cleanly to the public prediction window with a re-authentication notice, while public match/scorecard/ball/leaderboard GET requests no longer send bearer tokens. Submission errors (such as `409 PREDICTION_WINDOW_CLOSED` or `409 PREDICTION_EXISTS`) immediately re-fetch authoritative server state.

The WebSocket client strictly validates incoming prediction notification `type` against the six typed prediction event names and requires a string `eventId` before deduplicating and dispatching. The Leaderboard tab renders only backend entries and has loading, empty and error states. Chat and AI features remain unimplemented.

## Verification

- `npm.cmd run build` passed (Prisma Client generation, frontend/backend TypeScript checks, and Vite production build).
- `npm.cmd test` passed **43 tests** with **0 failures** and **5 PostgreSQL tests skipped**. Coverage includes API auth/validation/method rejection (`PUT`/`PATCH`/`DELETE` return `404`), partial query validation, invalid bearer token `401`, privacy, bucket boundaries, score adjacency, repository `currentInnings` + completed final-over resolution, late-submission rejection when a delivery exists, deterministic leaderboard sorting/tie-breakers, post-commit event publication, strict prediction event type validation on the WebSocket client, prediction notification fan-out without ball sequence changes, event deduplication and existing ball replay tests.
- `npm.cmd run test:db` tests (5 total, including multi-user leaderboard scoring and late submission rejection after over start) remain skipped because `TEST_DATABASE_URL` is not configured in this environment. Therefore PostgreSQL migration execution, row-lock race serialization, real transaction rollback, outbox retry and persisted leaderboard queries remain unverified here.

## Local walkthrough

1. Copy `.env.example` to `.env`, configure `DATABASE_URL` and a unique `JWT_SECRET`, then run `npm.cmd run db:up`, `npm.cmd run db:deploy`, and `npm.cmd run db:seed`.
2. Run `npm.cmd run dev`, open `http://127.0.0.1:5173/matches/demo`, and select **Predict**. Sign up or log in, then select one bucket while the next over is open.
3. Watch the status switch to locked at the first delivery. Leave the page open; it shows legal-ball progress and does not award points while the over remains incomplete.
4. When the over ends, the actual runs/bucket and your score appear. Open **Leaderboard** to see the database-backed totals. Disconnect/reconnect the browser and verify state refreshes from the prediction/leaderboard APIs while ball replay continues independently.

The simulator starts immediately on API startup. For a first-over walkthrough, open the page promptly; otherwise predict the next over during the pause after a completed over and before the next delivery.

## Known limits

- Real PostgreSQL migration, row-lock race, over aggregation, outbox retry and leaderboard queries were not executed here.
- The simulator-driven demo has no dedicated match-abandon admin control. If a match is marked `COMPLETED` in persisted state, the next prediction-state request atomically marks remaining open/locked windows abandoned and writes notifications.
- No cross-process fan-out coordination or load test is included. Chat, moderation, AI, Ask the Match, push notifications and PWA work remain out of scope.

## Checklist

- [x] Server-enforced one-time prediction API and private own-prediction read
- [x] Match-row locking shared with delivery start
- [x] Persisted window lifecycle and first-delivery lock
- [x] Actual over totals from persisted delivery rows, extras included
- [x] Exact/adjacent scoring and one-way scored persistence
- [x] Persistent leaderboard with deterministic order
- [x] Separate transactional realtime event outbox and typed notifications
- [x] Match centre prediction/leaderboard UI and auth path
- [x] Fix current-innings lookup, completed final-over resolution, strict WS prediction frame validation, API error/session handling and match centre UI integration
- [x] API, scoring, repository, fan-out and frontend stream tests (43 passing, 5 DB skipped)
- [ ] Execute migration and PostgreSQL integration tests with a dedicated database
- [ ] Add shared transport before multi-instance realtime deployment

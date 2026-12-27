# Krikbuzz Live — Phase 5 Status

**Phase:** Cricket scoring engine and persistent demo simulator  
**Status:** Implemented; review ready  
**Date:** 2026-12-27

## Architecture

`backend/src/modules/cricket/scoring.ts` is a pure domain reducer. It receives an immutable `InningsState` and a structured `DeliveryEvent`, validates the event, and returns a new state plus the derived delivery facts. HTTP, Prisma, UI and simulator scheduling do not implement scoring rules themselves.

`PrismaMatchRepository` is the persistence boundary. It locks the match row and simulator lease row, reads the current persisted innings snapshot, generates an event from that snapshot, applies the reducer, allocates the next match-wide sequence, writes the delivery and resulting innings state in one PostgreSQL transaction, and starts the next innings in that same transaction when the current one ends.

The demo format is a fictional T5 match with two sides and an 11-player batting order. Innings alternate sides, the second innings has a target of first-innings runs plus one, and reaching a target, the five-over limit or ten wickets ends an innings. After each completed innings the next numbered innings starts, alternating teams again, so the always-live demo can continue without deleting or resetting history.

## Delivery event and rules

The event records striker, non-striker, bowler, batter runs, a typed map of wide/no-ball/bye/leg-bye extras, completed runs, optional wicket (dismissed batter, dismissal kind and explicit bowler credit), optional incoming batter, and timestamp. Team total is always batter runs plus extras. Illegal ball status derives from wide/no-ball extras.

- Legal-ball count is an integer. Wides and no-balls do not increment it; byes and leg-byes do.
- Overs display as `overs.legalBallsInCurrentOver`; calculations never use decimal overs.
- Batter run rotation uses odd/even batter runs; bye/leg-bye runs and completed wide runs rotate ends; a completed legal over switches ends once more.
- A wicket names the dismissed batter and exact bowler-credit decision. Run outs do not credit the bowler. The next batter must match the persisted batting order; all out has no incoming batter.
- Batter figures include runs, balls, fours, sixes, strike rate, dismissal and status. Bowler figures include runs charged, legal balls, wickets, maidens, wides, no-balls and economy. Byes and leg-byes do not count as bowler-conceded runs.
- Run rate, strike rate and economy return zero before a denominator exists, preventing NaN or Infinity in JSON.
- Dismissal types supported: bowled, caught, lbw, run out, stumped and hit wicket. The event model currently records one dismissal per delivery and does not record fielder identity or completed-run crossing position. Its `completedRuns` value is validated against the supported scoring forms.

## Persistence and sequence safety

Migration `20261227000000_scoring_state_and_simulator_lease` adds the match over limit, player batting order, innings target and JSON score snapshot, full delivery event JSON, and a `SimulatorLease` row per match. The existing unique `(matchId, sequence)` constraint remains authoritative.

The simulator takes a short database-backed lease (default 10 seconds, renewed each tick). A delivery transaction locks the match and lease rows, checks the current owner, then reads the latest sequence while holding the match lock. Concurrent requests therefore cannot reuse a sequence or apply an event to a stale innings snapshot. The delivery and score update commit or roll back together. The seed is repeatable and never deletes delivery history or resets a persisted score.

Multiple backend instances can run: only the lease owner generates deliveries. A process that loses PostgreSQL access reports the error and retries on later ticks. The local `npm run dev` command starts one API process, and the database lease also protects against an accidental second API process.

## Simulator lifecycle

The service exposes `start()`, `stop()` and `status()`. The API server starts it once during process startup and stops it before disconnecting Prisma on shutdown. Each active owner attempts one persisted delivery immediately, then ticks every 3 seconds by default. The interval is configurable from 250 to 3000 ms; the lease must exceed twice that interval.

Outcome generation is injectable with a random source and clock for deterministic tests. The weighted outcomes include dots, singles, twos, threes, fours, sixes, wides, no-balls, byes, leg-byes and wickets. Wickets are intentionally less frequent than scoring deliveries. `POST /api/matches/:id/simulate` is admin-only and accepts `{ "action": "start" }` or `{ "action": "stop" }`; it controls the current process service and reports its lifecycle state.

## API contracts

- `GET /api/matches` retains the Phase 3 `{ "matches": [...] }` contract and now includes persisted scores, wickets, overs, run rate and current innings label.
- `GET /api/matches/demo` returns match details and the latest persisted match-wide delivery sequence.
- `GET /api/matches/demo/balls?since=<seq>` remains strictly ascending and exclusive (`seq > since`); each saved item includes a typed event projection.
- `GET /api/matches/demo/scorecard` returns `{ matchId, maxOvers, currentInnings, innings }`. Each innings contains totals, target/status, crease IDs, batter lines and bowler lines.
- `POST /api/matches/:id/simulate` requires a valid admin bearer token.

The database history is authoritative; no score is produced independently in the browser.

## Frontend integration

The existing demo match centre now reads the match, scorecard and delivery history from the API. It refreshes those resources every three seconds, requests ball history using its last seen sequence, and retains the latest 24 persisted deliveries for the feed. The existing scorecard route renders persisted batting and bowling tables. The overview shows score, overs, run rate, crease batters, current bowler and recent saved deliveries. On API failure it retains the last loaded state, shows an unavailable/retrying message and retries; it does not create scores or scorecard rows.

## Tests and evidence

- Pure scoring tests cover dots, one/two/four/six, wide, no-ball, bye, leg-bye, legality, over completion and strike change, bowler maiden, wickets and run-out credit, batter replacement, all out, overs limit, target reached, rates, stats, zero-ball cases and invalid events.
- Simulator tests cover deterministic event generation, reducer integration, idempotent start/stop, restart continuity using a persistent fake repository, exclusive lease ownership and error reporting.
- API injection tests cover the scorecard projection and fan denial of the admin simulator route as well as the existing health/auth/match/history contracts.
- Optional PostgreSQL integration tests cover persisted event and score snapshots, sequence order/uniqueness, `since` history, restart sequence continuity and transaction rollback. They are skipped unless `TEST_DATABASE_URL` is set to a dedicated migrated database.
- `npm.cmd run build` passed after integration. `npm.cmd test` passed all available in-memory tests; PostgreSQL tests skipped because no test database URL is configured.
- The environment has no Docker or PostgreSQL service. Therefore the migration, actual persisted simulator deliveries, DB rollback, cross-process lease behavior and restart continuity against PostgreSQL could not be executed in this run. Those checks are present but remain unverified here.

## Run the demo

1. Copy `.env.example` to `.env` and set a unique `JWT_SECRET` of at least 32 characters.
2. Apply the schema and seed the non-resetting demo fixture:

   ```powershell
   npm.cmd run db:up
   npm.cmd run db:deploy
   npm.cmd run db:seed
   ```

3. Run `npm.cmd run dev`. Open `http://127.0.0.1:5173/matches/demo`. The API listens on port 3001 and the demo simulator starts with it.
4. Verify `http://127.0.0.1:3001/api/matches/demo`, `/api/matches/demo/scorecard`, and `/api/matches/demo/balls?since=0`.
5. Run `npm.cmd run build` and `npm.cmd test`. To run database integration tests, point `TEST_DATABASE_URL` to a dedicated migrated PostgreSQL database and run `npm.cmd run test:db`.

## Scope boundary and pending work

No WebSockets, Redis, predictions, chat, moderation, AI commentary, Ask the Match, push notifications, PWA work or load testing were added. The UI uses temporary polling as the Phase 6 replacement point. Multi-instance correctness depends on PostgreSQL transaction and row-lock behavior and still needs execution against a real local database.

## Checklist

- [x] Pure typed scoring reducer and deterministic outcome generator
- [x] Extras, legal-ball/over, strike, dismissal and scorecard calculations
- [x] Atomic persisted delivery/state write and match-locked sequence allocation
- [x] Repeatable fictional T5 demo teams, batting order and innings progression
- [x] Persistent simulator lifecycle and database lease ownership
- [x] Match, ball history, scorecard and admin simulator API integration
- [x] Three-second score/ball polling in the existing match centre
- [x] Scoring and simulator tests; PostgreSQL integration tests provided
- [ ] Execute database migration and PostgreSQL integration/restart tests locally
- [ ] Review and approve Phase 5 before Phase 6

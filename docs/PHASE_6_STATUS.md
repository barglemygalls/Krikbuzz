# Krikbuzz Live — Phase 6 Status

**Phase:** WebSocket infrastructure, realtime fan-out and gapless replay  
**Status:** Implemented; local verification complete except PostgreSQL integration  
**Date:** 2026-12-28

## Architecture

`PrismaMatchRepository.generateAndPersistNext()` remains the only delivery generator and scoring boundary. It validates and reduces the delivery, allocates the next match-wide sequence while holding the existing match lock, then writes the delivery, innings state and typed `OutboxEvent` in one PostgreSQL transaction. The outbox row cannot be visible before that transaction commits.

`createOutboxPublisher()` polls committed, unpublished outbox rows after startup and fans them out through `RealtimeHub`. It marks each row published after fan-out enqueue. A crash after enqueue and before the marker can repeat the event; the sequence-aware clients ignore duplicates. A replay always reads authoritative persisted deliveries, so an unmarked outbox row is not the only recovery source.

The outbox is a durable publish-after-commit handoff, not a network acknowledgement. A successful `ws.send` enqueue does not prove the browser received the frame. Clients retain a contiguous sequence cursor and recover from `GET /api/matches/:id/balls` after reconnect or any sequence gap.

## WebSocket contract and replay

The anonymous read-only endpoint is `/ws?matchId=<id>&since=<seq>`. It rejects malformed parameters, unknown matches and a cursor above the latest persisted sequence. Client messages are not accepted. The endpoint uses `@fastify/websocket` with a 16 KiB inbound frame limit.

Every ball frame is a typed persisted event: `{ "type": "ball", "seq": 123, ... }`. It contains the delivery fields, match ID, innings context, and the authoritative score projection when the outbox row was created. `seq` is the existing database delivery sequence; the WebSocket layer never allocates one. Scorecards also return `lastSequence` so score state and cursor can be reconciled.

On connection the hub registers the client before reading a database high-water sequence. It pages persisted deliveries through that high-water mark, buffers concurrently published live events, removes overlaps, drains buffered events in ascending contiguous order, then sends `{ "type": "ready", "matchId": ..., "lastSequence": ... }`. This registration/high-water/replay handoff closes the reconnect race. A persisted gap, live gap, failed replay or slow client closes the connection so it can reconnect from the last contiguous client cursor.

The hub caps global and per-match connections, replay/live buffers, message size and send queues. Ping/pong detects dead connections, and close/error handlers remove subscriptions. Per-match sets avoid broadcasting unrelated events. The current in-process hub provides fan-out to connections attached to that API process.

## Frontend behavior

The match centre loads its initial match and scorecard through the existing APIs, then uses a single `MatchStreamClient` per mounted match view instead of interval polling for delivery updates. It applies only the next contiguous ball, ignores duplicates, fetches missing history in ordered pages on a gap, and reconciles the scorecard snapshot. Reconnect uses exponential backoff with jitter and resumes from the contiguous cursor. Offline/visibility events and cleanup are handled by the client lifecycle.

Legacy delivery rows without outbox score projections still replay as ball events; the `ready` handshake triggers an authoritative scorecard reconciliation. No score is computed in the browser.

## Deployment limits

The publisher currently polls the database without distributed row claiming, and the hub is local to one process. With multiple API instances, a publisher on one instance can mark an event published while fans are connected to another instance. Those clients can recover on reconnect from persisted history, but cross-instance live fan-out under one second is not guaranteed. A shared pub/sub transport or per-instance delivery coordination is required before claiming multi-instance live latency guarantees. The current setup is suitable for the local single-process demo and documents this deployment boundary.

Outbox rows are retained with delivery history. There is no outbox cleanup job yet. Metrics log replay duration/count, gap closes, connection closes, fan count, outbox age and fan-out enqueue time.

## Tests and evidence

- Backend tests cover endpoint validation, anonymous connection, ordered replay, match isolation, multiple fans, replay/live race, gap-triggered disconnect, publish-after-commit behavior and duplicate retry after a publisher crash.
- Frontend processor/client tests cover duplicate suppression, ordered gap recovery, recovery failure, reconnect cursor and lifecycle cleanup.
- PostgreSQL integration coverage asserts outbox atomicity with delivery/state and rollback behavior. It is skipped unless `TEST_DATABASE_URL` points at a dedicated migrated PostgreSQL database.
- Run `npm.cmd run build` to generate Prisma Client, typecheck backend/frontend and build Vite assets.
- Run `npm.cmd test` for backend and frontend in-memory tests, or `npm.cmd run test:db` for optional PostgreSQL integration.
- In this environment, `npm.cmd run test:db` completed with both tests skipped because `TEST_DATABASE_URL` is not configured. Therefore PostgreSQL migration execution, real transaction rollback and persisted outbox recovery remain unverified here.

## Run and manually verify

1. Copy `.env.example` to `.env`, set a unique `JWT_SECRET`, then run `npm.cmd run db:up`, `npm.cmd run db:deploy`, and `npm.cmd run db:seed`.
2. Start `npm.cmd run dev` and open `http://127.0.0.1:5173/matches/demo`.
3. In browser developer tools, observe the `/ws?matchId=demo&since=...` connection and increasing ball sequence. Take the browser offline for several simulator deliveries, then return online. The client should reconnect, recover the missing sequence range, and return to live status without duplicate feed entries.
4. Open the same match in two tabs and verify both update. This validates one-process fan-out only.

## Scope boundary

Phase 6 adds no predictions, chat, AI commentary, AI features or scoring logic in the WebSocket layer.

## Checklist

- [x] Typed WebSocket delivery and ready contracts
- [x] Parameter validation and anonymous read-only match viewing
- [x] Atomic delivery, score state and outbox persistence
- [x] Post-commit outbox publisher with retry-safe duplicate behavior
- [x] High-water replay and buffered live handoff
- [x] Frontend contiguous cursor, dedupe, gap recovery and reconnect
- [x] Backpressure limits and connection cleanup
- [x] Backend and frontend test coverage
- [ ] Run migration and PostgreSQL integration tests against a local database
- [ ] Add shared transport/coordination before multi-instance live fan-out

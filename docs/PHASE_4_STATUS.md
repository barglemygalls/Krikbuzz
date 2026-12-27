# Krikbuzz Live — Phase 4 Status

**Phase:** Backend foundation, database and core API  
**Status:** Implemented; review ready  
**Date:** 2026-12-26

## Delivered

- Added a TypeScript Fastify modular monolith with configuration validation, structured errors, a Prisma repository boundary, and separate auth and match modules.
- Added a PostgreSQL Prisma schema and initial migration for users, teams, matches, match teams, players, innings, deliveries, predictions and moderated chat messages. Delivery sequence is unique per match. Composite relations keep deliveries and predictions attached to an innings in the same match.
- Added the exact `GET /api/health` response, a separate database readiness check, match list/detail routes, and ascending ball history with an exclusive `since` cursor.
- Added signup, login and bearer identity routes. Passwords use salted scrypt hashes; the public user projection never includes the hash. Admin accounts are only seeded when explicit seed environment variables are provided.
- Integrated the existing frontend through Vite’s `/api` proxy. The API returns the Phase 3 `{ matches: [...] }` contract. Official fixtures stay empty unless recorded; the seed adds one explicitly labeled `demo` record only.
- Added a local PostgreSQL Compose service, `.env.example`, database scripts, API tests and an optional PostgreSQL integrity test.

## API contracts

- `GET /api/health` → `{ "status": "ok" }`
- `GET /api/health/ready` → `{ "status": "ready" }`, or HTTP 503 when the database check fails.
- `GET /api/matches` → `{ "matches": MatchSummary[] }`; an empty official listing is a valid response. Demo records include `isDemo: true`.
- `GET /api/matches/:id` → a match summary plus detail metadata, or a stable 404 error.
- `GET /api/matches/:id/balls?since=0` → `{ "balls": BallDelivery[] }`, ascending by `seq`, with `seq > since`.
- `POST /api/auth/signup`, `POST /api/auth/login`, and `GET /api/auth/me` provide the challenge auth contract. Tokens are signed HS256 JWTs with a 12-hour expiry.
- Validation errors use HTTP 400 and `{ "error": { "code", "message", "details" } }`. Database uniqueness conflicts use HTTP 409.

## Local setup

1. Copy `.env.example` to `.env` and replace `JWT_SECRET` with a random value of at least 32 characters.
2. Start PostgreSQL and initialize the schema:

   ```powershell
   npm.cmd run db:up
   npm.cmd run db:deploy
   npm.cmd run db:seed
   ```

3. Start the API and frontend together with `npm.cmd run dev`, or use `npm.cmd run dev:api` and `npm.cmd run dev:web` in separate terminals.
4. Check `http://127.0.0.1:3001/api/health` and `http://127.0.0.1:3001/api/health/ready`.
5. Run `npm.cmd run build` and `npm.cmd test`. For the database integrity check, set `TEST_DATABASE_URL` to a disposable migrated PostgreSQL database and run `npm.cmd run test:db`.

The Compose database is development-only and binds to loopback. Do not use its sample password outside local development.

## Verification and limits

- Prisma schema validation passed.
- `npm.cmd test` passed: 9 tests passed; the PostgreSQL test skipped because `TEST_DATABASE_URL` is unset.
- Prisma Client generation succeeded after allowing the engine download.
- `npm.cmd run build` passed: Prisma Client generation, frontend and backend TypeScript compilation, and the Vite production bundle completed.
- PostgreSQL is not installed in this environment and Docker/psql are unavailable, so migrations, seeded database responses, and the PostgreSQL constraint test have not been executed here.
- `npm.cmd audit --omit=dev` could not reach `registry.npmjs.org`; dependency advisories could not be refreshed in this environment.
- No official match data is supplied. The API intentionally returns only the demo record after seed and does not invent real fixtures or scores.

## Scope boundary

This phase does not implement a scoring engine, simulator, WebSockets, predictions behavior, chat behavior, or AI features. The next phase has not started.

## Checklist

- [x] Backend foundation, configuration and modular services
- [x] PostgreSQL data model and initial migration
- [x] Core health, match and ball-history APIs
- [x] Challenge signup/login/bearer auth contracts
- [x] Phase 3 match API integration
- [x] Environment example, local database and operator commands
- [x] API unit/injection tests and optional database integrity test
- [ ] Execute migration and integration test against PostgreSQL
- [ ] Review and approve Phase 4 before Phase 5

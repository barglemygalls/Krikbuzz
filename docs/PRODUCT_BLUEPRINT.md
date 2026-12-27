# Krikbuzz Live — Product Blueprint

**Phase:** 1 — product and design specification  
**Status:** Ready for review; no application implementation  
**Source of truth:** Challenge brief supplied for Phase 0. Required external API contracts remain authoritative.

## Product vision

Krikbuzz Live is a premium cricket match companion centered on a fast, trustworthy live match centre. Fans should be able to identify the match situation at a glance, follow each delivery without losing context, and then move naturally into scorecards, predictions, leaderboard, chat, and grounded match questions. It should feel energetic because the match is changing, not because the interface is constantly moving.

The core promise is: **the score and ball feed are authoritative, immediate, and recoverable; engagement and AI enrich that experience without obscuring it.** The demo match is visibly labeled as a simulated demo so no invented fixture is mistaken for official live cricket.

## Product principles

1. **Score clarity first.** Match identity, innings, runs/wickets, overs, status, and immediate context form the strongest hierarchy.
2. **Every fact has a source.** Match facts come from persisted delivery and match data. Generated commentary and answers are labeled as AI language and cannot become the factual source of truth.
3. **Live does not mean noisy.** Use concise event emphasis and persistent connection state; avoid constant animation and excessive notifications.
4. **Dense data remains readable.** Prefer aligned columns, stable labels, compact rows, and progressive detail over decorative cards.
5. **Mobile and desktop are designed separately.** Mobile prioritizes one-handed access and a clear score; desktop uses available width for adjacent context.
6. **Predictable actions.** State and timing are explicit for predictions, chat, sign-in, and reconnect recovery.
7. **Honest empty and demo states.** Never fill gaps with fabricated statistics or imply simulated data is an official fixture.

## Audience and primary jobs

- A fan opening the app during a live match wants to understand the score and latest event immediately.
- A fan returning after network loss wants every missed delivery restored in order.
- A fan checking detail wants batting, bowling, innings, and available match statistics without losing match context.
- A signed-in fan wants to predict the next over, see the locked/result state, and compare points on a leaderboard.
- A fan wants to react in chat and understand when a message is sending, rejected, or delayed.
- A fan wants a match question answered from recorded facts, with a clear unavailable response when the data cannot answer it.

## Information architecture

- **Home / Matches:** Live, upcoming, and completed match discovery; each match row/card opens its match centre.
- **Match centre (`/matches/:id`):** Persistent match identity and score summary, followed by focused Match, Scorecard, Predictions, Leaderboard, and Chat experiences. Ask the Match is reachable as a distinct assistant panel or drawer.
- **Authentication:** Signup and login routes or focused dialogs, with return to the originating match after success.
- **Profile:** Minimal identity and prediction performance entry point. Avoid broad account settings until required.
- **Admin controls:** No ordinary fan navigation. Simulator control is server-authorized and only exposed in an explicitly admin context.

Exact route naming is a frontend choice and does not alter API paths.

## Core match-centre hierarchy

1. Match and competition/series context, status, and demo label where relevant.
2. Team identities and dominant current innings score, wickets, and overs.
3. Match situation: target/required context only when supported by actual match data; run rate and other available figures.
4. Current batters/bowler and last delivery when present in stored data.
5. Latest ball-by-ball feed and live/reconnect state.
6. Deeper scorecard and statistics.
7. Prediction, leaderboard, chat, and Ask the Match as focused destinations.

The required brief does not fully define a match summary response or the fields available for players, target, partnerships, or statistics. UI must gracefully omit unsupported fields rather than synthesize them.

## Feature behavior and success criteria

### Discovery

Group matches by live, upcoming, and completed status. A compact match presentation includes tournament/series context when supplied, teams, scores only when available, and clear status. Live matches precede other groups. Empty, loading, and retryable error states must preserve the page structure and explain what happened. When there are no live matches, the demo is clearly identified in its own demo presentation rather than presented as a real fixture.

### Match centre and scorecard

The score summary remains the visual anchor across match-centre sections. A delivery updates score and feed from the authoritative event immediately. Scorecard details are grouped by innings and use aligned batting and bowling figures; extras, fall of wickets, and partnerships appear only when supported. On narrow screens, wide tables become stacked player rows or horizontally scrollable tables with clear column labels and a visible scroll affordance. Do not invent advanced statistics.

### Predictions

Show the target innings/over and the three exact contract buckets: `0-5`, `6-10`, `11+`. Before the over starts, explain that one prediction is available. After submission, show the chosen bucket and disable resubmission. At over start, show a locked state. After completion, show actual runs if available, bucket result, and points (10 exact, 3 adjacent, otherwise 0) only after authoritative scoring data arrives. The server is authoritative for timing and duplicate prevention; client countdowns are explanatory only.

### Leaderboard

Rank, user identity, and points are primary; prediction performance may be shown only if returned by API. Emphasize the current user's row without disrupting rank order. Loading and no-prediction states explain why the board is empty. Mobile rows retain rank, identity, and points first.

### Fan chat

Messages display author, content, and time if provided. The composer communicates sending, sent, offline/retrying, rate-limited, and rejected states. A rejected message is not inserted into the conversation as if published; HTTP 422 moderation feedback is attached to the composer and the user's draft remains available for editing. Connection and rate-limit feedback is concise. The 5 messages per 10 seconds limit is enforced by the server.

### Ask the Match

Use a distinct panel/drawer with a short explanation that answers use recorded match data. Suggested questions must be answerable from known data and are examples, not fabricated capabilities. Show loading, grounded answer, unavailable-data response, and provider/system error states distinctly. Label generated prose while identifying supplied statistics as match facts. Never imply an answer is official commentary.

### Authentication and profile

Signup/login have associated labels, inline validation, submit loading, and actionable errors. Preserve the intended destination after authentication. The profile stays minimal: identity, relevant prediction performance, and the user's leaderboard details where available. Admin role presentation is discreet and never grants capability by client-side appearance alone.

## Demo honesty

The `demo` match is a simulator-driven experience, not an official fixture. Show a persistent `DEMO` or `SIMULATED` label near match identity and in discovery. Keep the label visible on mobile and in shared match-centre context. Seeded teams/players, if later chosen, must be explicitly identified as demo data. Do not invent real names, tournament affiliation, or statistics. Simulator control is admin-only on the server.

## Product quality and accessibility baseline

- Use semantic landmarks, heading order, explicit form labels, keyboard-operable controls, and visible focus.
- Maintain readable contrast for text, state, borders, and focus; never communicate wicket, error, or live status by color alone.
- Provide touch targets of approximately 44 CSS px where practical.
- Respect reduced-motion preferences.
- Announce meaningful score changes and wickets with a polite live region; do not announce every routine numeric repaint or every chat event to all users.
- Associate validation and moderation errors with their input and expose them to assistive technology.
- Include skeletons, empty states, stale/reconnecting states, and recoverable errors in design and implementation plans.

## Product boundaries

Phase 1 specifies product and design intent. It does not select a final provider, hosting platform, exact database schema, WebSocket library, detailed match payload, or player/statistic dataset. Required API paths and shapes remain unchanged. Any richer internal model or response must preserve those contracts.


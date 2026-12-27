# Krikbuzz Live — Phase 3 Status

**Phase:** Match discovery and homepage  
**Status:** Implemented; ready for review  
**Date:** 2026-12-26

## Repository and baseline review

Reviewed the Phase 1 product blueprint, design system, page specifications, realtime/architecture document, Phase 2 status, and current React shell. The existing Vite/React/TypeScript foundation and visual tokens were preserved. Before changes, the homepage was inspected in the browser: it contained a no-fixtures message, one demo link, and an editorial side column, with no match filters or data boundary.

## Files created or changed

- Created `src/features/matches/model.ts` — normalized match projection, statuses, filter, and load state types.
- Created `src/features/matches/api.ts` — `GET /api/matches` retrieval, response validation, and user-facing error mapping.
- Created `src/features/matches/demoEntry.ts` — clearly separated demo navigation metadata.
- Created `src/features/matches/MatchCard.tsx` — accessible match card and loading skeleton.
- Created `src/features/matches/MatchDiscovery.tsx` — homepage discovery, status filters, search, loading/error/empty states, and demo feature.
- Updated `src/ui/App.tsx` — mounted match discovery and preserved existing routes, with a clear later-phase state for other discovered match IDs.
- Updated `src/ui/styles.css` — discovery layout, match card hierarchy, filters, error/empty states, and responsive rules using the existing design tokens.
- Created this status report.

No package or dependency changes were needed.

## Homepage structure

The homepage now uses a compact product heading and overview, followed by actual filter controls and a team/series search. The primary content column presents Live now, Coming up, and Recently completed in that order. The secondary desktop column presents a distinct demo match entry. On mobile the columns stack, filters can scroll horizontally, search uses the available width, and the demo entry moves below match listings.

Each official match is a full keyboard-accessible link. Its card presents status, series/format, both teams, supplied score/wickets/overs, supplied match situation or result, and a clear route into that match centre. Missing values are omitted. Upcoming fixtures show the supplied local start time when available. Completed matches receive a quieter treatment.

## Match states

- **Live:** explicit live label and accent marker; supplied score and over values are prominent.
- **Upcoming:** status and supplied start time; no invented score.
- **Completed:** subdued status treatment and supplied result/score only.
- **Demo:** separate panel with persistent demo label. If `/api/matches` returns match ID `demo`, its actual supplied teams/scores can appear inside that panel; it is excluded from official category counts and lists. Without match data, the panel remains a clearly labeled route into the demo centre and shows no score.
- **Loading:** stable card skeletons with busy semantics.
- **Error:** an alert with retry and unavailable category states. The demo panel remains accessible.
- **Empty/incomplete:** category-specific empty copy; cards omit unavailable optional fields rather than filling them with guesses.

## Filters and interactions

All, Live, Upcoming, and Completed controls filter only the normalized API match collection. Counts are based on official listed matches and exclude the special demo ID. Search matches team names, series, and format and includes a clear-search action. When a search has no results, the page gives one concise no-match state. Retry reruns the API request. Match cards and the demo CTA navigate through the existing client route handler.

## Data model and API boundary

The challenge mandates `GET /api/matches` but does not specify its response fields. The frontend therefore documents and validates a narrow assumed projection: either a `MatchSummary[]` response or `{ "matches": MatchSummary[] }`. A match has `id`, `status` (`live`, `upcoming`, or `completed`), exactly two teams (`id`, `name`, optional `shortName` and optional score), and optional series, format, start time, status text, innings label, situation, and result text. A score contains `runs` plus optional `wickets` and displayable `overs`.

This is a frontend normalization assumption, not a change to the required API contract. When the backend shape is agreed, only `api.ts` should need a mapping update; match cards and discovery state consume the normalized model. The demo entry is maintained separately and a real `id: "demo"` API result is routed to that panel, never misrepresented as an official fixture.

## Responsive and accessibility behavior

The page uses the Phase 1 1280 px content width and established 380/600/768/1024 px transitions. Desktop keeps a scan-friendly primary listing and a narrower demo rail. Tablet narrows the columns; mobile stacks content, preserves readable scores and labels, and provides a full-width search field. Team names use truncation within flexible columns, scores remain non-shrinking, and the smallest rule removes decorative monograms before compressing the score.

Filters expose pressed state, search has an accessible label, error feedback uses an alert, headings and sections are semantic, and whole-card links remain keyboard reachable with focus styling. Loading cards are inert. Existing reduced-motion behavior and mobile safe-area navigation remain unchanged.

## Verification

- `npm.cmd run build` passed after implementation (TypeScript and Vite production bundle).
- Inspected the current homepage before changes and the updated rendered homepage after changes.
- Confirmed the no-backend case renders the API error/retry state without fabricated fixtures or scores.
- Click-tested All, Live, Upcoming, and Completed filter transitions; the active selection and matching category view changed correctly. With no backend fixtures available, populated results could not be exercised.
- Click-tested the demo CTA; it opened `/matches/demo` and retained the existing match-centre shell.
- The app was inspected at the browser’s available desktop viewport. This browser interface did not provide an explicit viewport override, so small-mobile, standard-mobile, and tablet screenshots and automated overflow measurements were not available in this run. Responsive behavior was reviewed against the implemented CSS; those sizes are not claimed as browser-verified.
- No browser-console log inspection was available through the current browser interface. The production build completed without TypeScript or bundler errors.

## Limitations and unresolved decisions

- The backend is not implemented, so `/api/matches` currently returns an unavailable response in this workspace. Live/upcoming/completed populated cards and loading duration cannot be observed against real data yet.
- The API response schema is unspecified by the challenge; the projection above must be reconciled with the backend implementation before integration.
- Start times are formatted in the viewer’s local timezone; the product has not specified a timezone display policy.
- Real match detail routes for IDs other than `demo` show a clear later-phase message. This phase does not implement match centres or match data views.
- Exact search ranking, fixture pagination, and stale-cache behavior remain for later phases because no pagination or cache contract exists.

## Integration outlook

The homepage reads through a dedicated API adapter and renders a normalized match model. Backend integration can provide the documented projection or add a mapper in one place without rewriting the homepage, filters, or card components. Score display is presentation only; scoring authority, match state, and demo simulation remain backend responsibilities.

## Phase 3 checklist

- [x] Reused the Phase 2 app and Phase 1 design system.
- [x] Implemented live, upcoming, and completed sections.
- [x] Added reusable data-driven match cards and category controls.
- [x] Added working category filters and team/series search.
- [x] Kept demo navigation and any supplied demo match data separate from official fixtures.
- [x] Added loading, error, empty, and incomplete-data behavior.
- [x] Added frontend types and an isolated `/api/matches` adapter.
- [x] Preserved the demo match-centre route and other existing routes.
- [x] Production build passes and browser interactions were checked.
- [ ] Review and approve Phase 3 before proceeding to Phase 4.

**Next gate:** Phase 3 is ready for review. Do not begin Phase 4 until instructed.


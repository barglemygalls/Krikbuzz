# Krikbuzz Live — Page and Responsive Specifications

## Shared shell

The shell uses a compact wordmark and a clear route to match discovery. Desktop navigation is horizontal, with content constrained to the design-system max width. Mobile uses a compact top bar and labeled bottom navigation for primary destinations; navigation must not obscure a chat composer or keyboard. Authentication state changes the profile entry, not the whole information architecture. The `demo` badge remains visible wherever the demo match is presented.

## Home / match discovery

### Desktop

Begin with a compact page heading and, when useful, a concise live count derived from API data. The first content section is Live Matches, using a strong but compact match row: series context, live state, teams and aligned score/status. Upcoming and completed sections follow with less visual weight. A side rail is unnecessary unless real, useful content exists; do not add promotional filler.

### Mobile

Show the live section first. Match rows stack team names and scores with status in a clear edge/label; keep series context small but readable. Navigation is reachable without a large hero. Upcoming/completed can use compact section headings and optional filters only if the data warrants them.

### States

- Loading: several realistic row skeletons.
- No live matches: say there are no live fixtures; show upcoming/completed if present and separately identify demo mode if available.
- Empty overall: concise no-match state, no fake cards.
- Error: explain discovery could not load and provide retry; retain known cached content as stale only if an actual cache exists.

## Match centre

### Shared top region

Competition/series context and status appear above or beside the teams. Teams, score, wickets, overs, innings, and current match situation form the dominant block. Keep `DEMO` visible for match ID `demo`. Secondary context includes supplied run rate and current batter/bowler details where present. Show the last delivery in the latest feed row rather than duplicating an unsupported fact in the header.

### Desktop organization

Use a primary column around 8/12 grid columns for score, match feed, and active section. A secondary column around 4/12 can host the next useful task (prediction while open, leaderboard summary, or chat/Ask entry) only when content is available. Keep tabs/section navigation directly below the match summary. Avoid showing all secondary features as simultaneous equal-weight cards. The core score remains visible at the top while changing sections; sticky behavior must not consume excessive vertical space.

### Mobile organization

Order: match identity/status, dominant score, compact innings metrics, section navigation, then the selected section. The first viewport should include who is playing, score, over, match state, and live/connection status. Tabs may horizontally scroll with clear active indicator. Use one section at a time; predictions and chat can open focused views. Scorecard remains accessible in one tap. Do not pin an oversized score header that leaves too little content area.

### Match section

Show current batters/bowler only when available, the newest delivery, then chronological ball feed. Feed rows include over/ball context, result, concise delivery text, and optional AI commentary. Load older history above the current feed with a clear boundary. A sequence gap displays `Catching up` and triggers replay; it does not fabricate a placeholder ball.

### Scorecard section

Group by innings. Batting list includes only available fields; bowling figures use supplied fields. Show innings total and extras if supported, then fall of wickets and partnerships only if supplied/computable from stored data. On mobile, each batter/bowler becomes a compact labeled row with name and key figures; avoid clipped wide tables. A data-unavailable label is preferable to invented metrics.

### Predictions and leaderboard sections

Prediction panel leads with innings/over and open/locked/result status; leaderboard is a separate section or adjacent desktop panel. Keep the selected bucket visible after submit. Result feedback appears after over completion and authoritative score. Leaderboard rank and points are stable, and current-user location is indicated without breaking reading order.

### Chat and Ask sections

Chat gets a dedicated message viewport and persistent composer. Ask the Match is a distinct assistant view/drawer, not mixed into the public chat stream. On desktop, Ask may sit alongside match context; on mobile it uses a focused screen/drawer with clear return to the match.

## Authentication and profile

Signup/login use a narrow form column with a short product identifier, labeled fields, password manager-compatible autocomplete, inline validation, and one primary submit. Preserve destination after success. Profile is a small page/popover with user identity and available prediction performance/leaderboard information. Do not expose admin controls to fans; server authorization remains decisive.

## Breakpoint behavior

| Range | Layout intent |
|---|---|
| 360–599 px small/standard mobile | 16 px gutters (12 px at tight widths); one-column flow; compact top bar and labeled bottom nav; score is primary; section-focused views; no essential horizontal overflow. |
| 600–767 px large mobile/small tablet | Maintain one primary column; increase match row density and allow paired metrics where legible; navigation may transition to a top row. |
| 768–1023 px tablet | Wider score summary, 8-column grid, two-column detail only where both columns remain useful; tabs remain visible. |
| 1024–1279 px desktop | 12-column grid; primary 8-column match content with optional 4-column contextual rail; horizontal primary nav. |
| 1280 px+ wide desktop | Center within 1280 px max width; preserve text/table measure and do not stretch scoreboard or paragraphs across full viewport. |

These are layout transitions, not fixed device categories. Test at intermediate widths and browser zoom.

## Interaction states

Every page defines loading, empty, error, and populated states. Mutations additionally define pending, accepted, and rejected states. Preserve known score during temporary reconnect where possible and label it stale/reconnecting; do not make stale data look live. Use retry only for idempotent or safely repeatable actions. Keep focus in a submitted form and report the result inline; do not steal focus for incoming balls.


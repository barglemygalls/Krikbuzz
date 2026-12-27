# Krikbuzz Live — Design System

**Phase:** 1  
**Purpose:** Shared visual and interaction rules for all subsequent UI phases. Tokens are design specifications, not implemented CSS.

## Design language

Use a charcoal canvas, quiet forest-green surfaces, warm off-white type, and a restrained lime accent. The experience should feel like a modern cricket publication and live scoring instrument: precise, editorial, and functional. Separate information with alignment, spacing, and thin rules before reaching for containers. Cards are useful for match discovery and distinct interactive modules, but should not wrap every piece of content.

## Color tokens

| Token | Value | Use |
|---|---|---|
| `canvas` | `#101210` | App background |
| `surface-1` | `#171A17` | Primary navigation and base panels |
| `surface-2` | `#1C211D` | Raised interactive areas |
| `surface-3` | `#222722` | Selected/hovered rows and nested surfaces |
| `text-primary` | `#F1F2EA` | Main content and score |
| `text-secondary` | `#A5AAA0` | Supporting labels and metadata |
| `text-muted` | `#858B81` | Tertiary metadata; must remain readable |
| `accent` | `#B9F36A` | Primary action, selected state, live signal |
| `accent-quiet` | `#8DAF59` | Secondary accent, charts only when needed |
| `border` | `#30362F` | Outlines and table rules |
| `divider` | `#262B25` | Low-emphasis separators |
| `success` | `#86D99A` | Confirmed success |
| `warning` | `#E8B95E` | Caution and pending states |
| `danger` | `#F07870` | Error/rejection and wicket emphasis |
| `info` | `#82B9E8` | Informational state |

Status colors always pair with text/icon/shape. Lime is not a general decoration color and is not the sole live-state signal. Team colors may appear in small identity marks or a narrow edge, never as uncontrolled full-panel fills; provided team colors need contrast-safe treatment.

### State treatment

- **Hover:** slightly raise surface or brighten border; no color flash.
- **Focus-visible:** clear 2 px accent outline with offset and sufficient contrast.
- **Active/selected:** accent text or compact underline/edge plus semantic selected state.
- **Disabled:** muted text/surface and disabled semantics; retain legibility.
- **Loading:** stable skeleton geometry or inline progress; avoid shimmer where reduced motion is requested.
- **Success/warning/error:** corresponding token plus explicit label/icon and concise explanation.
- **Live:** small dot/label and connection status; never use pulsing continuously.

## Typography

- **Display and sports figures:** Barlow Condensed, weights 500–700. Use for primary score, wickets, over figures, and selected section headings.
- **Interface and body:** Manrope, weights 400–700. Use for navigation, labels, content, buttons, forms, and tables.
- **Editorial serif:** none in the baseline system. Add a serif only if a later content need justifies it; do not mix fonts decoratively.
- **Fallback:** `Arial Narrow`/`Arial` for condensed display and system sans-serif for UI. Font loading must use swap behavior and preserve tabular figure alignment while the web font loads.

| Style | Desktop | Mobile | Weight / line height |
|---|---:|---:|---|
| Display score | 56–72 px | 44–56 px | Barlow 600–700 / 0.95 |
| Page title | 32–40 px | 28–32 px | Manrope 650 / 1.15 |
| Section title | 20–24 px | 18–22 px | Manrope 650 / 1.25 |
| Match figure | 28–36 px | 24–32 px | Barlow 600, tabular / 1 |
| Body | 15–16 px | 15–16 px | Manrope 400–500 / 1.5 |
| Compact body/table | 13–14 px | 13–14 px | Manrope 400–600 / 1.4 |
| Label/caption | 11–12 px | 11–12 px | Manrope 600; modest tracking |

Use tabular numerals for scores, overs, and aligned statistics. Keep labels with values; do not truncate scores or wickets. Truncate long competition/user names with an accessible full-name title or equivalent. Wrap question and chat text. Avoid all-caps for long labels.

## Layout and spacing

- Base spacing unit: 4 px. Core scale: 4, 8, 12, 16, 20, 24, 32, 40, 48, 64 px.
- Content max width: 1280 px for primary pages; reading/task columns generally 760–920 px.
- Desktop page gutters: 32–48 px; tablet: 24 px; mobile: 16 px (small mobile 12–16 px).
- Desktop grid: 12 columns with 24 px gutters. Tablet: 8 columns with 20 px gutters. Mobile: 4 columns with 12–16 px gutters.
- Breakpoints: 360 px (small mobile baseline), 600 px (large mobile/small tablet), 768 px (tablet), 1024 px (desktop layout), 1280 px (wide content). Adapt continuously between breakpoints; never hide critical score context.
- Radius: 4 px for controls, 8 px for panels/cards, 12 px maximum for larger match surfaces. Pills only for compact status/bucket labels. Avoid defaulting to rounded-xl everywhere.
- Borders: 1 px solid token border; use dividers inside tables and editorial sections. Shadows are rare and reserved for overlay separation, low blur and low opacity.

## Iconography

Use one consistent, simple outline icon family with consistent stroke and optical size. Icons support labels; critical actions have text or accessible names. No emoji as interface icons. Avoid bespoke icons unless needed for cricket-specific meaning and documented with text equivalents.

## Motion

- Short transitions: 120–180 ms for hover, selection, and panel changes; ease-out.
- New delivery: brief background/edge emphasis (about 500–700 ms) on the feed row and a restrained score change. No full-page flash.
- Wicket: short danger edge/label emphasis and accessible announcement; no shake or prolonged animation.
- Replay: show a stable `Catching up` indicator and progress when meaningful; do not replay a rapid cascade of celebratory animations.
- Respect `prefers-reduced-motion`: remove transforms and count-up effects, retain state change through text/color/shape.

## Component specifications

| Component | Purpose and visual composition | Behavior, responsive rules, accessibility, and limits |
|---|---|---|
| Primary navigation | Brand wordmark, Matches entry, auth/profile; compact and low contrast against canvas. | Desktop horizontal; mobile compact top bar plus bottom navigation for key destinations. Current page has semantic selected state. No admin control for fans. |
| Mobile navigation | Persistent access to Matches and match-centre destinations. | Keep four or fewer primary destinations; label icons. Respect safe areas and keyboard viewport. Do not cover chat composer or content. |
| Match card | Editorial row/panel: series, status, two teams, aligned scores, concise result/schedule. | Whole card is keyboard-operable link; distinct demo label. Stack on mobile; no unsupported fields. Loading skeleton preserves shape. |
| Live indicator | Dot + `LIVE` label and optional connection state. | Dot does not pulse continuously; label remains visible; distinguish match live from client connected. |
| Team identity | Team mark/name and optional supplied color. | Name is always present; fallback initials only from actual name. Keep compact without relying on color. |
| Score display | Dominant runs/wickets with overs and innings label nearby. | Update directly from ball event. Tabular figures; avoid count animation that delays or misstates the value. Never truncate. |
| Innings summary | Runs, wickets, overs, run rate, and supplied status in aligned metrics. | Hide absent data rather than show zero. Stack on mobile. Labels remain attached to values. |
| Tabs/section navigation | Match, Scorecard, Predictions, Leaderboard, Chat. | Keyboard arrow/tab behavior appropriate to chosen pattern; selected tab announced. On mobile use horizontally scrollable labeled tabs or destination navigation, with visible current section. |
| Button/icon button | Primary lime action, quiet secondary action, or destructive/error action. | Visible focus, loading label/state, disabled reason where needed. Icon-only requires accessible name and adequate touch target. |
| Dropdown/tooltip | Secondary selection and brief contextual help. | Keyboard operable; do not place essential information only in hover tooltip. Use dialog/sheet treatment on touch where appropriate. |
| Badge/status | Compact demo, innings, locked, result, or connection label. | Short text plus shape/color. Never imply official live status for demo. |
| Tables/scorecard | Stable labeled columns, aligned numerical values, subtle row dividers. | Semantic table on wide screens. On small screens use labeled stacked rows or horizontal scrolling with header context; maintain readable numeric columns. |
| Ball feed item | Sequence/event row with over.ball, outcome, delivery detail, and later commentary slot. | Latest row may receive brief emphasis. Commentary appears asynchronously in a subordinate line. Duplicate sequence does not create a second row. |
| Prediction control | Over context and three equal bucket choices with open/locked/result status. | One selection then submit; after acceptance show choice, prevent repeat. Touch-friendly; disabled state announced. Results show points only from authoritative result. |
| Leaderboard row | Rank, identity, points, optional supplied performance. | Current user gets a quiet highlight. Stable rank ordering; mobile preserves rank/name/points. |
| Chat message/composer | Compact author and message stream plus anchored composer. | Composer remains above mobile keyboard. Sending/rejected/rate-limited/offline states are distinct. Rejected text is not displayed as published. Respect message list reading position. |
| AI commentary block | Visually subordinate generated line attached to its ball. | Label as AI commentary; late arrival does not reorder ball. Show no placeholder that implies missing ball data. |
| Ask the Match | Question input, grounded answer thread, factual context label. | Loading and unavailable/error states; suggestions use available data. Generated answer is distinguished from recorded facts. |
| Skeleton/empty/error | Preserve layout while explaining no data, loading, or failure. | Skeletons are non-interactive and marked busy. Empty state offers a relevant next action. Error state offers retry when safe and does not erase known stale score silently. |
| Toast/notification | Brief confirmation or recoverable status. | Do not use for essential moderation or connection explanation alone; accessible live region, dismissible, no focus theft. |
| Modal/drawer | Focused auth or Ask interaction. | Trap/restore focus, close affordance, escape behavior. On mobile use full-height sheet where keyboard and content need room. |
| Form input/auth form | Labeled fields, helper/error text, submit action. | Error associated via description; preserve input where safe; prevent duplicate submission; use password manager-compatible autocomplete. |


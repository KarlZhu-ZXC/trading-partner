# Console implementation rules

Maintained agent-facing detail owned by the root `AGENTS.md`. Read the sections
relevant to the affected behavior; paths in this document are repository-relative.

## Console heading and control language

Console sections must use one consistent information hierarchy. A card header has **at most two
text levels** and uses exactly one of these modes: **kicker → title** for a functional section, or
**title → object subtitle** for an object overview such as `THEME` followed by the specific Theme
name. Never render kicker, title, subtitle, and description together in one header. The rendered
header keeps a divider between the heading and the card body.

- **Kicker** names the functional domain, workflow stage, or operating constraint. It is short,
  uppercase, and must not repeat the title with different capitalization. Examples:
  `EVENT COVERAGE`, `DECISION WORKFLOW`, `RESEARCH HEALTH`, `APPEND-ONLY EDITING`.
- **Title** names the stable object or section the user is viewing. Use concise Title Case for
  ordinary sections. For a Research Subject overview, the subject type is the title (for example,
  `THEME`) and the specific Research Subject title is the subtitle.
- **Object subtitle** is reserved for the specific identity beneath an object-type title. It must
  not be combined with a kicker.
- **Description** is an optional single, concise intro paragraph below the header divider. It may
  explain scope, behavior, provenance, or a safety boundary, but is never another header level.
  Do not use a metric list such as `Next 7D / upcoming / overdue` as a title; render metrics in the
  card body.

Avoid synonymous pairs such as `TODAY` / `Decision Inbox`, `CATALYST AGENDA` /
`Catalyst Agenda pulse`, or `RESEARCH SUBJECTS` / `All Research Subjects`. Prefer distinct
relationships such as `DECISION WORKFLOW` / `Today’s Inbox` and `EVENT COVERAGE` /
`Catalyst Pulse`; put any further explanation below the divider. A section should make sense from
its two header levels alone.

Passive labels and interactive controls must also read differently. Statuses use a passive
dot-plus-text treatment without border, fill, hover, or button-like padding. Tags describe nouns
or classification values and use the passive tag treatment. Buttons use an action verb, retain an
obvious border/fill plus hover/focus/disabled states, and must not be styled like tags. Description
Lists across pages use the shared component and top-rule treatment rather than page-specific
boxed variants. Primary, destructive, and secondary actions must be spatially and visually
distinct. Shared component tests own heading structure; ordinary title/copy changes
do not require new string-matching tests. Test changed semantics or accessibility
at the component or browser layer that can actually verify the behavior.

Every editable Console field that is required for the current action must show a red leading
asterisk in its visible label and expose matching native `required` or `aria-required="true"`
semantics. Conditional requirements show the asterisk only while the condition applies; an
either/or requirement marks the field group rather than incorrectly marking every member.
Placeholders, helper text, validation errors, and a `(Required)` suffix never replace the
asterisk. Optional fields receive no asterisk and do not need an `(Optional)` suffix. Immutable
disabled metadata is not marked required in edit mode. Run the existing shared
UI-convention checks for form changes; extend them only for a new invariant that
they do not already cover.

## Console design-system implementation

The Console uses `console/app/tokens.css` for the **Private Wealth Studio** light/dark
themes (light default: ivory-parchment `#FAF8F4` canvas, warm sand `#F2EFE7` sidebar,
white elevated cards, deep forest green `#163A32` accent, serif display headings via
`--font-display`, tabular monospace figures, 12px panel / 8px control radii, moderate
density; dark: deep pine `#0D1311` canvas with `#73BFA6` jade accent). Both themes must
preserve >= 4.5:1 WCAG AA contrast for `--ink`, `--muted`, and `--dim` on `--canvas` and
`--panel`.

Desktop navigation starts expanded with three-tier semantic grouping — **Core Workspace**
(Notes, Journal, Research, Portfolio), **Analysis & Signals** (Charts, Monitors, Catalyst
Agenda) + **Discipline** (Playbook, Trade Retro, Scorecards), and bottom-grounded
**System** (System, Capabilities) — and persists desktop collapse state via
`trading-partner-sidebar-collapsed`. Narrow viewports (`<= 1100px`) use a closed drawer.

Ordinary controls must come from `console/app/components/ui/`; `components/ui.tsx`
is a compatibility export, not a second visual implementation. Page CSS Modules own
layout and domain content, never a competing button/input/select/status skin. Add
component variants centrally. Navigation uses LinkButton/TextLink; actions use Button;
status dots, noun Tags, removable FilterChips and SelectableRows are distinct.
Single-destination reading cards use shared CardTrigger/CardLink with the object
identity as visible text and an accessible opening action. Their complete summary
is the hit target; expanded content and write controls stay outside that trigger.

All Console routes and the Copilot rail have migrated. Ordinary native controls are
forbidden outside the shared primitive/widget layer; there is no page allowlist.
Run the component-conventions check when controls, structure or styling change;
copy-only edits need a diff review. Module-owned surface styles live
under `console/app/styles/`, and `globals.css` contains only resets/document rules.
Do not create new page-specific control skins. Synthetic previews use their own build
directory and loopback port; never put private notes or account values in fixtures.
For frontend-only deployment, restart Console Web after building and verifying it;
do not unnecessarily restart the data API or scheduled jobs.

Current component usage and preview instructions: `docs/guide/console-design-system.md`.

The Market & Technical Lens uses KLineChart only inside a mounted client component.
Fetch bars through the validated technical snapshot with complete Console result
mode. Keep `derived:smc` overlays locked and `user:drawing` overlays editable and
session-only in the capability workbench. Charts can explicitly save immutable drawing
versions together with their server-held source snapshot; historical replay reads
that stored snapshot, never silently reapplies drawings to a new price basis. Built-in
chart indicators are visual aids; backend technical DTOs remain
the authoritative facts. Retain the Matplotlib PNG path for MCP/Agent artifacts.

Decision replay offers instrument-only archives for additional observation Instruments
in the exact saved Plan conditions. The API verifies the pinned Plan, its cutoff,
the requested archive scope and the snapshot's saved price basis. Cross-Instrument
fills retain their original price and currency in the list without a chart marker.

Decision-time replay uses original source availability, recorded time and exact versions. Follow-up confirmations and retractions use only assumption identities visible at that cutoff. The archive reader returns saved bars and drawings without staging an editable chart. Place time-only labels on unambiguous exchange days and keep execution prices in their native-currency records.

Execution review may compare a fill with the Decision's pinned original Plan
reference when the Plan and reference predate the fill and the instrument,
currency, direction and active window match. A conflicting explicit activity Plan
version withholds the comparison. Use recorded decimal values and the reference
as the basis-point denominator. Keep fees and market slippage separate.

Research/Monitor link to `/charts` with exact Instrument/Subject IDs. Explicit chart
retrieval binds responses to the active selection; no Provider work on page load.
Probability Calibration links to the exact Question within the same Research
Subject and identifies any difference between its reported and current versions.
Opening or restoring this link leaves the Question editor and Candidate untouched.
SMC cutoff filters confirmation time, not historical invalidation status. For
futures with date-only source labels and unknown completion, historical cutoff
is disabled and cutoff-based handoffs fail closed. Current snapshots remain
reviewable with explicit occurrence/confirmation label wording and caveats. Session
handoffs expire, preserve snapshot/algorithm/price basis, and carry only opaque IDs
in URLs. Accepting them prefills an editable DRAFT Thesis or Plan notes; it must not
replace an open editor or infer numerical execution fields. The formal Plan panel
remains separate because Plan has no comparable adjustment-basis contract.

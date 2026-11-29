# Console design system

Console uses a navy workspace with cyan accents and complete light/dark themes.
The brand mark remains unchanged. Body text is 14px and supporting labels are
12px; tabular numbers and code use the monospace family. A saved theme wins over
the default light theme. Reduced-motion preferences suppress decorative animation.

## Brand mark

`console/public/assets/trading-partner-brand/logo.png` is the 256 × 256 navigation
mark, derived from `docs/assets/readme/hero.png`. Use the complete mark at least
32 × 32 px, without recoloring, cropping, an extra border or enclosing tile. Pair
it with the Trading Partner wordmark in expanded navigation; use it alone when
collapsed. Theme, typography and spacing remain owned by `console/app/tokens.css`.

## Ownership and composition

- `console/app/tokens.css` owns colors, typography, spacing, radii, surfaces and motion.
- `console/app/components/ui/` owns ordinary controls and their CSS Modules.
  `components/ui.tsx` remains the compatibility export for existing callers.
- Use `Button` (primary/secondary/danger, sm/md), `LinkButton`, `TextLink` and
  accessible `IconButton`. Navigation uses links; mutations use buttons.
  Use the shared `wrap` option for reading actions inside narrow nested panels.
- Use `Input`, `Select`, `Textarea`, `DateRange`, `FormField`, `FilterBar` and
  `MultiSelectAutosuggest`. The latter owns its embedded, borderless input variant.
- Use `Card`/`SectionHeader`, `Metric`, `DescriptionList`, `Table`, `Tabs`, `Dialog`,
  `Disclosure`, `Paginator`, `DataBoundary`, `Empty` and `ErrorNote` for shared patterns.
- `Badge` is a passive dot and status. `Tag` names a classification. `FilterChip`
  represents a removable filter. `SelectableRow` owns row interaction and selection.
- Page modules compose layouts and domain content. They must not paint new button,
  input, select or status styles, redefine primitive borders/fonts, or use literal
  colors. Add intentional variants to the owning component instead.

## Journal filter ownership

Journal owns filter state. Notes uses the page Instrument and Search Notes controls;
ObservationInbox receives the resulting items and never adds a second query/scope.
Account and date controls are hidden on Notes/Reviews; saved trade filters continue
on relevant tabs. Cycle quality/status controls are absent from Behavior, whose
exclusions remain authoritative. Text search covers note title and summary only.

## Enforcement across Console

All Console routes and the Copilot rail use the shared control layer. There is no
raw-control migration allowance. `node --test tests/component-conventions.test.mjs`
checks every surface, competing control styles, literal colors and CSS variables.
Native interactive elements belong only to the shared primitive/widget layer.

Surface and workspace styles are owned by the modules under `console/app/styles/`;
`globals.css` contains resets and document-wide accessibility behavior only. Their
scopes are activated at the Console boundary because domain widgets may be used on
more than one route. Primitives own control skins; surface modules own arrangement
and domain-content presentation. Add variants centrally rather than reviving old
page-specific control selectors.

The only runtime-owned CSS properties are the Copilot rail width and entity page size.
The layout smoke tests use synthetic data across the primary and auxiliary routes
in both themes at 390, 1440 and 1920px. Existing Journal/Research/Agent tests retain
confirmation, account filtering and durable reconnect coverage.

## Isolated, synthetic preview

Build separately so visual work cannot replace the running Console build:

```sh
cd console
CONSOLE_BUILD_DIR=.next-design-preview CONSOLE_DESIGN_PREVIEW=1 \
NEXT_PUBLIC_CONSOLE_DESIGN_PREVIEW=1 NEXT_PUBLIC_TRADING_PARTNER_API=/api/design-preview \
npm run build
CONSOLE_BUILD_DIR=.next-design-preview CONSOLE_DESIGN_PREVIEW=1 \
node node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port 3101
```

Journal is `/decision-workbench`; the component gallery is `/design-system`.
The preview displays an explicit synthetic-data notice. Its API never calls the
business backend and rejects operational writes. Empty/error sample states are
selected in its banner. In ordinary production, the gallery is not in navigation
and the preview API returns 404 unless explicitly enabled. Real notes and account
values must never enter fixtures, screenshots, source code or documentation.

Production uses an ordinary build with preview flags disabled. Build in a separate
`CONSOLE_BUILD_DIR`, verify that artifact, then promote it to `console/.next` while
retaining the previous build for rollback. Restart only Console Web for a
frontend-only release; the data API and scheduled jobs do not need a restart.

### Journal query and recovery semantics

Journal activity filtering runs against complete local durable history. The public
MCP read limits remain unchanged. Cycle reconstruction retains earlier opening
activity; only then does account/instrument/date selection apply. Closed Cycles use
their closing timestamp, open Cycles their opening timestamp, and activity rows their
occurrence timestamp, with inclusive endpoints. Behavior uses the same Cycle cohort.
The UI paginates the selected local result; transport cursor pagination is not added.
Local read completeness never implies complete broker activity or known cost basis.
Timeline reads saved annotations for the activities in its selected history by
broker, account, and transaction ID. If annotation coverage is unavailable,
the Timeline retains the transaction facts and marks the link status as unknown.
Open Saved Fill uses that same identity to open Investment Process. The saved
Decision and exact linked Plan version are available from that detail when the
activity has those relationships.

Notes do not inherit hidden account/date filters. Their source refresh status and
read-only context use shared Card, DescriptionList, Button and LinkButton components.
Progress survives browser reload through a saved opaque run identity; restoring the
view never resubmits the refresh. Historical note text and current confirmed context
are explicitly distinguished.

The Notes reader keeps the Codex handoff and saved discussions in a collapsed
Optional Discussion section. Owner-change visibility does not depend on discussion
receipts. Note Context and Trades and Holdings work independently. FULL notes can
open their exact revision in Journal for explicit independent review; an unavailable
revision never substitutes a newer note, and reading requires no Research Subject.
Copy Codex Request copies a static request and exact revision ID;
source titles, bodies and account facts are excluded. Clipboard failure offers a
read-only text field for manual copying. It never opens or sends to another chat.
Saved discussion text requires a separate explicit read and retains the Journal's
original note revision. Paging hides stale/mismatched responses, retry repeats only
the GET, and browser reload returns to metadata without recreating a saved entry.

## Page layout and interaction

Research answer fields use the host's typed presentation when it reconstructs the
stored text exactly. Render field values and material context using the existing
field view; use the legacy text adapter only when typed data is absent, compacted
or invalid. Copy Message always uses the original stored content. Missing values
remain distinct from numeric zero and from a literal string value named `null`.

Specialist pages share the Research workspace composition; Overview retains its dashboard composition. Agent conversations use the shared Rail, and `/chat` redirects to `/?agent=open`.

Desktop navigation starts as a compact icon rail. Notes, Journal, Research and
Portfolio are the primary destinations; specialist tools remain directly available
below them. Each icon has an accessible name, hover title and current-page state.
Expanding labels applies to the current view. Narrow screens use a closed drawer;
returning to desktop restores the compact rail. Theme choice persists independently.
Opening the narrow navigation drawer moves keyboard focus into it, keeps background
content inactive, and restores focus when it closes. A visible close action and
Escape both dismiss it.

Journal places its section tabs before the current section's filters. Notes use a
horizontal source selector and a full-width detail. The on-demand comparison places
exact source passages, interpretation drafts and current Thesis revisions side by
side; narrower screens stack these with explicit labels. Saved trades and holdings
follow with distinct provider/account identity, native currency and source times.

The shared `ActivityTimeline` groups Journal activity and note thinking history by
the viewer's calendar date. It preserves source ordering and every row, including
unavailable timestamps. Note history keeps private text behind explicit reads;
paging/reload clears the open entry. Dates do not imply that a note caused a trade.

The page header, note comparison, account ledger and diary respond to their actual
container width, including when Copilot is expanded. Nested historical readers keep
their observation time and all account facts readable inside the available column.

## Page hierarchy

1. One compact global header owns navigation collapse, the wordmark, current page,
   environment state, theme, and Agent rail controls.
2. The current page uses one canonical name from `CONSOLE_PAGE_LABELS`, with no
   kicker or explanatory paragraph and no second page-header band.
3. The main page entry (Create Subject, New Monitor, Create Agenda Item, Record
   Decision, Generate Scorecard) stays visible at the right of the page header.
   `PageActionMenu` marks it with `primary`; secondary operations such as Sync,
   Run Due and Refresh remain in the adjacent menu. Do not duplicate the main
   action inside that menu.
4. Search, status, date, and current-object selectors are view controls. Keep them in
   a compact `workspace-controls` bar adjacent to the content they filter; do not mix
   them with page-level actions.
5. Peer modules use the shared `HorizontalTabs`. Master collections use the shared
   `EntityBrowser`; the selected object's detail receives the full available width.

## Action placement

Use `ActionGroup` for contextual tools and row actions, and `FormActions` for
completion below the fields. Card/object actions align to the right of their
heading; reading tools align to the left of the content they affect. Form footers
align right with Cancel before the single primary submit in DOM and visual order.
Do not use CSS ordering to contradict keyboard order. Destructive operations use
the danger variant and remain separate from primary submission. On narrow screens
groups wrap within their own section; they never float across unrelated content.

Opening a Thesis editor selects its Thesis tab. A draft has an explicit Activate
Thesis action; it stages a reviewed Active revision, still requiring exact Candidate
confirmation. Pending Candidates remain accessible across Research tabs. Creating
a Thesis from a note does not require a Trade Plan or a position budget.

## Section and Card headers

Use one of two header patterns:

- category kicker + primary title; or
- primary title + object name.

Do not stack a category, title, subtitle, and description in the same header. A Card
header identifies the section; supporting or policy text belongs below its divider,
close to the data or action it qualifies. Status uses `Badge`; it must not imitate an
action button.

## Density and controls

- Spacing and control dimensions come from `tokens.css` and the owning shared primitive; align controls in a row without page-local size overrides.
- Required fields always show the shared red `RequiredMark`; optional fields do not
  need an “Optional” suffix unless omission has non-obvious semantics.
- Tags are passive metadata. Buttons use action styling and must remain visually
  distinct from tags and status badges.
- Long lists collapse, paginate, or use tabs rather than forcing unrelated page
  regions to grow with them.

## Disclosure and navigation primitives

- Content accordions use the shared `Disclosure` component. Use `panel` for a
  complete editor or workflow, `compact` for supporting detail, and `code` for
  receipts, schemas, or raw durable state. Do not add page-local `<details>` /
  `<summary>` styling, custom plus/minus glyphs, or a second chevron.
- A disclosure summary contains one action-oriented title, at most one short
  explanatory line, optional passive metadata, and the shared chevron. Form fields,
  policy paragraphs, and action buttons belong in the expanded body.
- Cross-page shortcuts use the shared `QuickLink` component. Do not ship naked
  route labels, improvised arrow characters, or card-specific “Open /path” buttons.
  Rich entity cards and links with custom navigation behavior may remain specialized.
- Compact menus and filter popovers are not content accordions. They may use native
  disclosure semantics only when their menu behavior and keyboard interaction are
  separately styled and tested.
- Multi-step corrections such as Cycle Split, Merge, or Relink must expose readable
  object choices and a guided preview flow. Never make users copy opaque IDs or use
  an unbounded native multi-select as the primary interaction.

## Interaction boundaries

Today Review exposes in-memory search and priority filters for active groups, with
unfiltered group counts and the digest timestamp. Matching a group retains all of
its reasons and exact Research Subject links; operational Other Actions and
deferred/reviewed sections stay outside those filters. A no-match result never
means the queue is clear. The first reason is visible before expanding details.
Overview retains loaded content and a retry action after refresh failures. Its
Today/Weekly selection uses the `review_window` URL parameter; search text is not
written to URLs or browser storage.

- A page load remains durable-only unless the product contract explicitly says
  otherwise.
- Console BFF page reads use the same validated capability schemas and handlers as
  MCP but retain the complete local result. The MCP 15 KiB transport projection is
  reserved for MCP/Agent transport and the explicit Capability Workbench; it must
  never decide which local objects, positions, Candidates, or history rows exist.
- Provider refreshes and state-changing actions remain explicit even when collected
  in the page action menu.
- Moving an action into a shared layout component never weakens its confirmation,
  actor, idempotency, or audit requirements.
- The specialist page owns domain editing; aggregate pages link to it rather than
  duplicating a second write path.

## Interactive technical chart

The Market & Technical Lens owns the client-only KLineChart workspace. Initialize it
after mount, give its container an explicit height, resize it with its stable parent,
and dispose it on unmount. Toolbar controls use the shared Button and Select skins.

Source bars and SMC come from one validated `technical_get_snapshot` read using
complete Console result mode. Derived overlays use the locked `derived:smc` group;
user drawings use the editable `user:drawing` group. Chart-library indicators are
visual aids and must not replace the sourced snapshot or create Monitor/Decision/order
facts. Charts offers explicit Journal-backed drawing versions bound to the original
server-held snapshot; only complete user drawings are serialized. Saved versions
replay their original bars and basis without provider access. The capability workbench
remains session-only. Preserve unsaved-change prompts and prevent edits while a
replacement snapshot is loading; failed reads leave the existing canvas available.
Keep the Matplotlib PNG path for Agent/MCP artifacts and portable export.


Review workflow interaction regressions exercise populated forms at 390px in both
themes, keyboard entry and focus order, control bounds and pointer hit visibility
above sticky actions. They also cover the narrow Research Question handoff and
Plan readiness action, not just empty route layouts. Tab-local review drafts retain
conflicted input for an explicit saved-versus-draft comparison; changing a local
basis never submits automatically.

### Reading cached notes

Clicking a note card or a historical note card is an explicit private-text read: opening the reader
loads that exact revision immediately, without a second read button. List loading
and browser reload do not open a reader automatically. The source edit time and sync
time remain separate. SUMMARY_ONLY displays available cached original text with
unverified completeness and attribution; it never substitutes an older full body
or enables full-source confirmation. Copy Codex Request for these notes authorizes
reading the cached text while retaining these limits.

### Whole-card reading and navigation

A card with one reading destination uses `CardTrigger` or `CardLink` across its
summary surface; do not append a redundant Open button. Notes, note-history entries,
saved drawing versions and individual review destinations share these primitives.
A reading trigger shows its object identity and an expansion indicator and supports
Enter/Space. Expanded readers and forms are siblings of the trigger: selecting text
or editing inside them must not collapse the card. Keep unsaved-draft checks and
exact revision scope. Saved-data writes retain separate explicit action buttons.

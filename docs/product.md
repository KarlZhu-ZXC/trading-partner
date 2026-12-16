# Trading Partner current product specification

This document describes the product that exists now. Version-specific changes
remain in `releases/`; exact MCP
schemas and operating procedures remain in their dedicated guides.

## Product loop

Trading Partner is a local-first investment companion. A Moomoo note or a recorded
execution can independently start a review. Discussion with Codex or another host is
optional. Research Subjects remain background archives.

**成交复盘** (Recent Activity) reconstructs saved fills in New York calendar windows. It
distinguishes order fragments, cash management, ambiguous sequences and same-day
or later re-entry, including positions still open. Context and reasons retain
their point-in-time versions. Console can compare adjacent saved valuations,
read original evidence, follow one instrument across accounts and review weekly
samples or monthly patterns. Confirmed process ratings remain separate from
verified cycle results. Comparisons separate account, provider and native currency.
Dismissing a prompt shares only a version-scoped choice with open same-origin tabs
and keeps it in session storage. A changed evidence version reopens the question.
Saving a fill reason creates a versioned Journal entry for one
exact fill. Repeated, explicitly adopted lessons can seed an editable Playbook
draft. Saving a rule requires its own confirmation. Reads never change a judgment,
call a model, refresh a provider or submit an order.
[Activity review](guide/note-decision-workflow.md#从成交开始复盘)

```text
Moomoo note revision → attributed reading / changes + available saved portfolio context
                     → optionally discuss with Codex and explicitly save a Journal conclusion
                     → optionally review a formal Thesis / Trade Plan / Decision
```

The owner can use notes directly without a conversation, model interpretation or
saved discussion. Formal review can start from a note in Console without a prior
conversation; exact user confirmation remains required. A missing discussion is
not an incomplete task or an unreviewed-judgment determination.

Reading or retaining an ordinary discussion requires neither a Research Subject,
model interpretation nor a live Thesis. A recorded conversation is not a formal
Decision, Observation adoption, order or instruction to update every archive.
Formal judgment and execution changes retain exact scope and separate confirmation.

The default Console tab is 我的笔记 (Your Notes). It shows changed owner text independently
of saved discussion receipts and folds unchanged/quoted-only text by default;
「显示本页全部」 retains those records. The pagination controls browse the
full saved archive.
Console pins the matching revision set when paging. A changed archive asks the owner to reload the first page.
Title/Instrument search is read-only and keeps search terms out of URLs and browser
storage. Discussions are an optional collapsed section. No automatic status writes
are made.
Risk/operational exceptions remain visible outside the collapsed background
workspace. Existing Today/Weekly and structured research workflows remain optional.

The separate [global search and Instrument workspace](guide/note-decision-workflow.md#全局搜索与标的工作区)
can match locally saved text across revisions, activity, experience, Decisions,
Plans and archives. It returns record metadata with on-demand source links.
An Instrument can be reviewed without a Subject. The [portfolio diagnostics](guide/note-decision-workflow.md#持仓重叠压力情景与资金占用)
use an exact saved account, comparable prior observations and explicit scenario
inputs. Owner-supplied fund constituents and FX assumptions stay outside
authoritative risk checks and order execution.

`view_get/notes` returns bounded synced metadata. `view_get/note` reads an exact
revision without an interpretation or Subject, with attributed, paginated text only
after explicit owner private-content authorization. Summary-only notes never supply
full text; secret and URL redaction happens before pagination. MCP text pages are
bounded separately from context metadata and retain accurate cursors after transport
compaction. Saved discussion previews
remain bounded, with exact Journal IDs for separately paginated reads. The built-in
Agent may read note metadata, but its raw-note-text path is blocked; external Codex
must follow the owner-directed host contract.

`external_state_sync/notes` is an explicit Moomoo-only sync with `analyze=false`:
it neither refreshes accounts nor calls a model. Reads never sync implicitly.
`research_memory_append/journal` can link `external_note_revision` without a Subject.
The source must be FULL and visible at write time; any optional Subject must match
the note Instrument. Existing actor, idempotency, indexing and audit gates apply.
No new table, migration, reminder scheduler or autonomous judgment is introduced.

## Note conversation context and default loading

Console's primary navigation contains Notes, Journal, Research and Portfolio.
Charts, Predictions, Monitors, Agenda, Retro, Capabilities and System remain available
in the specialist navigation. Access Scorecards from a specific review or calibration. Risk and unresolved operational actions remain visible.
Copilot defaults to closed for new preferences, is loaded on explicit opening, and
stays mounted after first use so collapsing does not discard a draft or active turn.
Existing explicit open preferences and `?agent=open` are respected. Question Research
waits for the rail listener before offering its exact prepared context; no auto-send.

The default Notes page reads durable note context, risk signals and unresolved
Agent/Broker actions. Background archive review scans and maintenance inventory
load only through their explicit views. Duplicate calendar, Monitor/run-history,
post-market and local-runtime home cards are replaced by links to their owning
Agenda, Monitors and System pages. Full Overview reads and explicit queue refresh
remain available; ordinary note discussion requires no queue or archive maintenance.

Note-list predecessor reads are batched for displayed rows. Missing and unreadable
previous content remain distinct; a failed comparison never labels a note as new.
Console browsing reads a lightweight latest-revision index and loads full revisions
and predecessors only for the displayed page. Search uses latest revision titles or
canonical Instrument IDs; it does not search private note bodies. The index remains
a linear metadata scan and pages may move when new notes are synced.
No additional cache or status maintenance is required.

The note reader offers a reference-only Codex request for the selected revision;
copying does not read private content or send a message. Console discussion history
loads only when 已存讨论 is expanded; note-text and account-page reads skip
that history, and history reads skip portfolio context. MCP read defaults are unchanged.
Saved discussion text is read only after an explicit selection, with paginated text tied to their original note
revision. Reloading does not reopen private discussion text or record another entry.
FULL notes also link directly to the exact revision in Journal, independent of the
latest inbox window and without requiring a Subject to read it. Journal's Notes scope
loads Subject choices, selected judgment and saved positions. Execution loads saved fills
and their review context. Other sections load the full Journal. Unloaded trade cycles
are labeled separately.
Missing or mismatched
revisions never fall back to the latest note. Record Independent Decision still
requires an exact matching active Subject, the owner's rationale and confirmation;
neither navigation nor reload invokes interpretation or adopts an Observation.

Metadata reads of `view_get/note` include `portfolio_context`: exact-Instrument
positions across saved accounts and symbol-related US option positions/transactions.
Saved Instrument Master relations take precedence over symbol hints. Recorded positive
multipliers retain their metadata version; they do not verify the complete deliverable.
The saved option code supplies its class, expiration, call/put and strike when it can be
decoded. Numeric-root US series require the fixed-width strike, plus an exact note
Instrument or a saved underlying relation for inclusion. An option-specific note
reads the exact contract's holdings and transactions. Broker P/L stays on its reported
basis. Share and cash deliverables, exercise and settlement require separate evidence.
Explicit conflicting underlying relations are excluded. A master lookup over its 500-row bound
withholds option associations rather than guessing across omitted metadata. Canonical
symbols are unverified fallback hints; Greeks are never invented. Other unmatched
option positions are disclosed. Broker cost/P&L mismatches remain warnings; no FX,
portfolio sizing or execution linkage is inferred.

Context pages contain at most six rows and use `context_cursor`. Position and ledger
failures degrade independently. A fingerprint invalidates continuation when the saved
context changes. Up to 1,000 matching transactions are readable; an overflow is explicit.
Historical ledger coverage remains UNVERIFIED, including empty results. Snapshot times,
age, native currencies and provider warnings stay attached. Account context reads have
no provider/model/write dependency. Private note pages remain separately authorized.
Transport compaction must not retain a continuation cursor after dropping financial rows;
when a page cannot fit, it reports an unavailable context and points to the full Console read.

Sync receipts with PARTIAL/authentication warnings appear as incomplete in Console;
configured credentials are not proof of current cloud access. Technical indicator/PNG
adapters defer numerical imports until first use. Installed extras and public operations
are preserved; this does not disable Monitor, broker, or scheduled-operation resources.

## Note analysis and position preview

FULL note readers offer optional C1 manual assumptions (at most three), B1 explicitly
requested daily/weekly technical facts, and A1 a single-account target-weight preview.
No Subject, Thesis, active Plan, interpretation or conversation is required. C1 retains
manual source attribution; B1 preserves source times, price basis, independent periods
and incomplete weekly boundaries. Neither promotes a formal judgment or fills trade prices.

A2 retains at most three independent previews on the same exact note, Instrument and
account snapshot. Each scenario keeps its own assumed price and revalued NAV; the user
chooses a preference or keeps the decision open. Numbered labels disambiguate repeated
names. Scenarios are alternatives, not sequential trades. Optional G responsibilities
record the user's long-term/tactical holding, adjustment and exit rationale as prose;
they do not split actual positions into a separate ledger.

A3 separately simulates one to three ordered stages on the original saved account.
Each stage revalues carried hypothetical shares and carries cash forward; conditions
are user prose, not evaluated triggers. Newly bought shares never replenish original
known sellability. An unknown action unit stops dependent stages. Source facts remain
immutable and all calculations use bounded high-precision Decimal contexts.

B2 explicitly compares a user-selected local stock/ETF benchmark in the same market
and currency. The last 20/60 completed session intervals require all 21/61 closes on
both sides; no filling, skipped sessions or shorter fallback window is allowed.
Fixed cutoff, endpoints, adjustments, source times and gaps remain visible. B3 only
offers selected B1/B2 text to an editable Copilot draft; a separate Send is required.
Occupied drafts and in-flight actions are preserved. No raw notes, account facts or
incidental page selection are attached. Existing conversation history still applies.
The supplied text is user context, not verified current-turn evidence or authority.

Portfolio → Budget previews one to three simultaneous buys from an exact saved account,
aggregates duplicate Instruments at one price, revalues selected holdings once and
debits total cash once. It shows residual book cash and same-NAV before/after weights;
unselected holdings retain snapshot values. Missing coverage, valuation or incompatible
currency/short holdings block dependent results. Book cash is not executable buying
power or a full portfolio risk verdict. The preview is ephemeral, with no broker read
or business-record write; A-share action units remain explicitly theoretical.

An explicit Budget calculation also compares the saved current risk-policy thresholds
before and after the buys. Single-security concentration uses each side's total
security market value, excluding cash; it is distinct from the existing NAV weights.
Gross security value and book cash use the common revalued NAV. Exact Decimal comparisons
precede display rounding; equality is within the threshold. Policy version, confirmation
state and times remain visible. Missing policy or inputs leave dependent comparisons
unavailable without discarding independent budget values. Pending orders and other
portfolio risks are outside this comparison; there is no overall risk pass or policy write.

Each Budget result shows the selected snapshot’s cash basis, reported buying power and financing usage.
Only book cash funds the scenario. Working buys for the same account and exact Instrument show
their recorded order price and remaining quantity. An unverified zero fill leaves the remainder unknown.
Settlement and order-level reserves require independent source facts.

An explicit reference-currency read displays the single-account scenario amounts in EUR, USD, CNY or HKD using dated ECB reference rates. The public request contains no portfolio inputs. The original funding verdict and native figures remain visible. [Budget workflow](guide/note-decision-workflow.md)

Budget also supports two to three explicitly selected same-currency REAL accounts
and one to three account-assigned buys. The same Instrument uses one assumed price
across every selected account, including accounts with no buy. Duplicate versions of
the same provider/environment/account identity are rejected. Each account funds only
its own buys; a known deficit takes precedence over other accounts' surplus or unknown
cash. Incomplete NAV/holdings block aggregate valuation while reliable account funding
remains visible. Original account/receipt times and their ranges remain explicit.
The single saved policy version applies to account checks and aggregate concentration
and gross exposure; minimum cash remains an account-level check. These selected
accounts are not represented as a complete portfolio or a simultaneous source snapshot.

Portfolio → Opportunities compares one fixed allocation across cash and two to three
explicitly selected candidates. All candidate holdings are revalued once using one
price vector, then each independent alternative buys only its candidate against the
same NAV. US whole shares round down; A-share figures remain theoretical where action
units are unknown. Rationale, invalidation, horizon, opportunity cost and preference
are user input, retained in memory and an explicitly copied summary. There is no
ranking, return forecast, implicit broker refresh or saved judgment.

A1 reads complete durable account snapshots and uses Decimal to revalue the selected
spot holding and NAV at the user's assumed price before comparing hold versus adjustment.
It covers A-share/US stocks and ETFs in the account's native currency. US ordinary
whole-share simulation is explicit; unknown action-specific A-share units leave rounded
quantities unavailable. Missing coverage/NAV/valuation, shorts and currency mismatch
stop dependent calculations. Cash, sellable quantity, open orders, options and fees
retain separate limitations; there is no financing assumption or execution/risk pass.
No broker refresh, new public MCP tool, model call, entity/table or order path is added.

Drafts stay in memory, survive accordion collapse and separate chart tabs, and retain
unsaved-change protection. Explicit append adds an editable, source-pinned summary to
My Conclusion; existing Journal save/receipt recovery remains authoritative. In-flight
results are scoped to their exact note, instrument, snapshot and inputs. Saved historical
values are never automatically recalculated. See the [workflow and calculation guide](guide/note-decision-workflow.md).

## Personal conclusions and thinking history

A FULL note offers **我的结论** directly in its reader. Explicit Save appends
an existing global Journal NOTE, authored and confirmed by the user, tagged
`personal_conclusion_v1` and linked to that exact immutable source revision. No
conversation, interpretation or Research Subject is required. It is a personal
record, not a Decision, Observation adoption, Thesis change or order. Source notes
remain authored in Moomoo; this UI does not edit the source.

A one-sentence personal reflection may include a chosen question and a holding, earnings, contrary-evidence or no-trade tag. Its Journal entry retains the original words, author and note revision.

Save recovery uses the existing Journal idempotency contract and a read-only
exact-key receipt. An unconfirmed request retains its original key; edits are locked
while its submitted draft is retained. Across reload, session storage retains only
the request ID and a SHA-256 equality fingerprint. Re-entered text and selected tags must match that
fingerprint before retrying. A reload checks the receipt without saving again or
opening private text. Private title/body text is never persisted in browser storage.
A verified save offers a separate private read and an explicit new-conclusion action.

**思考历史** loads on expansion, grouping Moomoo notes by their current
exact Instrument mapping; an unmapped note shows only its own versions. This does
not reconstruct historical Instrument mappings. Source revisions, personal
conclusions and saved discussions remain distinct, ordered by observed/recorded time
with exact source references. Metadata responses do not disclose private bodies. Historical
versions and record bodies require separate selection and retain source attribution,
redaction and pagination. Personal conclusions are not labeled as Codex discussions.

History merges source revisions and linked Journal records in pages of 20. Both
streams can continue beyond 1,000 records. The selected note keeps its own versions
across changes of Instrument. Other notes enter the history only when their revision
matches the selected Instrument. Large histories and Journal failures stay visible.
A changed history invalidates its continuation cursor instead of silently shifting
entries. An optional period-transaction read uses the displayed history page's exact
time window and existing durable account context rules, without current-position
reads or broker refresh. Fees, native currencies, option identity limits and source
coverage remain explicit. Period overlap is not evidence that a trade executed a
note or a plan; no relationship is automatically written.

## Decision and execution continuity

After saving a personal note conclusion, **Review Conclusion as Decision** carries
only its exact note revision and Journal identity to Journal. The owner selects the
matching active Research Subject and opens the existing independent Decision review.
**Read Conclusion for Decision** explicitly reads all bounded, redacted pages; only a
complete user-authored entry from that exact revision can be imported into an empty
reason. Existing text is never replaced. Import retains the source identities in the
editable rationale and does not adopt the Observation, change a Plan or place an order.
An uncertain Decision submission retains its original payload, timestamp and request
key in mounted memory; retry reuses that request rather than creating a duplicate.

Journal's **Execution** tab reviews saved fills in the selected scope. It deduplicates
activity by provider/account/transaction identity, reads the selected original Decision
and its exact historical Plan, then explicitly appends an activity annotation. No
Decision is inferred from symbol/time proximity and no current Plan is substituted.
Decision/Plan links require the transaction's exact Instrument at the application
boundary. Missing identity, stale annotation versions and unavailable/bounded reads
block dependent writes. Later-recorded Decisions remain visibly retrospective links,
not proof of pre-trade discipline. Explicit unplanned/cash-management/correction
classifications remain available without a Decision.

Save receipts must match the exact activity, request, version, actor and relationship.
An uncertain annotation retains the original reviewed request for an explicit retry;
private draft text stays in memory. On reload Journal checks the original Decision or execution receipt against its request ID and scope fingerprint. An unavailable receipt can be checked again. Tab-storage failures fall back to manual history inspection.
Cross-page links and browser history prompt before discarding drafts; Journal tab
changes retain them. Uncertain Decisions disable dismiss controls, and retry their
original Plan context even if a concurrent durable refresh changes the current Plan.
Confirmed saves link onward to existing Reviews and the Portfolio Performance tab. No new
ledger, migration, broker refresh, model call, scheduler or order path is introduced.

**View Investment Process** opens the same on-demand read from Notes, a Journal
note, a reviewed Decision in Research, a saved fill, or an exact activity in a Trade Cycle. It connects an immutable
note revision and the selected Decision to its historical Plan, currently linked
activities, and period reviews whose original pre-period snapshot includes that
Decision. Source coverage is independent for each section. Private note passages
require a separate read. Per-fill direction and original Plan validity are evaluated independently. Observed units retain exact account, instrument, currency and side. Later Plan versions and their confirmed proposals are a separate explicit read. Journal supports a bounded, expiring continuous-reading list and a tab-scoped return position. [Workflow guide](guide/note-decision-workflow.md#投资过程详情)

The Decision-time view uses the original cutoff, including when the owner recorded a Decision later. Decision links, source lists and exact source reads resolve Moomoo revisions against their saved codes. After a note changes Instrument, an ambiguous historical match leaves that revision unavailable in the Subject view. The full process can independently read subsequent human-confirmed impacts and retractions on the originally visible assumptions. Saved chart comparisons use immutable bars, drawing versions and price basis from the selected Subject or instrument-only library. Unambiguous exchange-day labels and native fill prices are displayed separately. [Replay guide](guide/note-decision-workflow.md#回到决策当天)

Behavior summary v6 applies the fill review’s continuous receipt, fee, ordering and membership requirements before counting verified net outcomes. Excluded outcomes remain visible as activity. It projects exact Research Subject membership, including a multi-Subject union and Decisions without a fill. Reported pre-fill Decision time and durable pre-fill recording have separate Cycle coverage metrics. Method, version and horizon require the same linked Decision recorded by the opening fill. A period cutoff constrains Decision recording, annotation revisions and Cycle overrides. Account, native-currency and classification filters apply to execution. Decision-only metrics disclose the scope gap under those filters. [Journal guide](guide/note-decision-workflow.md#带着问题看统计)

Investment-process discussion materials contain individually selected record references and timestamps. The owner can copy the preview or prefill an editable Copilot draft. Sending a process draft opens a fresh conversation without ephemeral navigation or page selection. An unavailable model leaves the local manual workflow accessible. [Discussion guide](guide/note-decision-workflow.md#准备一次有出处的讨论)

Decision review and the current Trade Plan can explicitly recall up to three personally accepted period actions matched by exact Subject and Instrument. Each action retains its review/version and the Decisions present in its pre-period snapshot. The owner can append a disposition to an editable Decision rationale or prepare a Plan-change proposal. Plan amendments retain the edited base version, original fact instruments and untouched source times. [Workflow guide](guide/note-decision-workflow.md#把上次复盘带到这次判断)

## Core records

- An `Instrument` is an objective security or market identity.
- A Research Subject is the durable research file and stable scope. Compatibility
  APIs may still call it an `InvestmentCase` or use a `case_` identifier.
- A Thesis is a versioned, falsifiable judgment. One Subject may have one live
  PRIMARY Thesis plus related SUB, COMPETITOR, and BEAR threads.
- A Trade Plan records versioned execution intent and conditions for one Instrument.
- An Observation is immutable source material. External-note revisions retain exact
  source identity, chronology, attribution, and content mode.
- A Decision, including `NO_ACTION`, records reviewed intent. It may reference exact
  Thesis, Plan, scenario, portfolio snapshot, and Observation revisions.
- Broker orders, transactions, positions, and account snapshots remain distinct
  facts. Similar Instrument and time values do not prove an exact link.
- A Trade Cycle groups durable long-only activity deterministically. Performance,
  behavior summaries, Trade Retro, and Judgment Scorecard retain their inputs and
  limitations rather than producing an opaque score.

Research and policy mutations use version, actor, idempotency, and explicit review
gates. Candidate Propose → Confirm/Reject/Withdraw remains mandatory. A research
confirmation never authorizes an order.

## Product surfaces

The Console provides Research, Journal, Portfolio, Monitoring, Operations, Data
Quality, an optional Copilot rail, and a KLineChart-based interactive technical
workspace. The chart supports six candle/bar styles, common overlay and pane
indicators, zoom/crosshair interaction, SMC overlays, drawing tools, and PNG export.
Console reads complete local results and does not implicitly refresh a broker.

The public `mcp_vnext_shadow` v21 surface has nine entry tools over 24 business
capabilities and 99 operations. See the [operation migration](guide/mcp-capability-boundary.md#311-从-v20-升级到-v21). `capability_discover` reveals operations and exact schemas on demand;
read and write gateways preserve the original capability validation. Identity,
judgment confirmation, sync, broker-order, and chart operations keep dedicated
entry tools. The tool count may change through an explicit compatibility migration.

Optional discovery categories narrow the returned catalogue without hiding exact
operations or changing authorization. No-argument discovery still returns the full
catalogue. Console distinguishes public tools from business capabilities and shows
best-effort, owner-only usage aggregates from the shared registry. These aggregates
contain no business content and do not establish non-use when observations are absent.
See [capability usage and audit](guide/capability-usage-and-audit.md).

The optional built-in Copilot uses a smaller private tool set for capability search,
reads, proposals, action preparation, and web search. Writes become exact Pending
Actions and require the same-channel user to confirm an unexpired, single-use token.
Agent conversation memory is continuity context, not a current market or account
fact.

## Today and weekly review

The optional 变化与风险 tab contains Today Review: durable note reviews, Monitor transitions,
Agenda and due Decisions are grouped by exact Instrument. Multiple Research
Subjects keep separate links and judgments.
Each Decision retains its own follow-up deadline until explicitly superseded.
Reminder links select the exact original Decision for a reviewed follow-up.
Unmapped sources and broker/Agent
pending actions stay explicit rather than inheriting another Subject's decision.
Deferred and previously reviewed reasons are folded by default; new evidence
reopens attention. This is a presentation grouping, not resolution of source records.
Processing failures stay visible, including a failed latest note interpretation.
Operational failures retain visible action links outside the research groups.
Today Review supports local search and priority filters with visible counts,
source time and trigger summaries. Filters retain exact scope links and never hide
separate operational actions. Overview preserves loaded content on refresh failure;
the Today/Weekly selection survives browser reload.

Sources fail independently and bounded histories remain partial. Repeated Monitor
polls do not manufacture new transitions; recovered current state suppresses stale
error events. No page read reconciles, acknowledges, refreshes a Provider, runs a
model or sends a notification through these projections.

The 每周回顾 tab uses the configured local Monday-to-Monday window, through
now. It combines exact confirmed Thesis revisions, including definition changes,
user Decisions (including NO_ACTION), current unresolved questions and due review
groups. Missing predecessors or definition comparisons remain unavailable. It does
not reconstruct historical question status, infer investment outcomes or compute a
win rate. The tab is a read-only review surface, not an automatic weekly message.

Overview and ReviewItem list reads, including scoped Journal reads, do not
materialize the Review Queue. Overview's explicit **Update Review Queue** action
collects existing durable sources and applies their deterministic projections.
It does not refresh providers, invoke models or confirm judgment. Live projections,
partial-source coverage and the latest materialized item observation time remain
visible. Pending research counts use one complete aggregate read rather than
per-Subject full-state queries. See [architecture and measurement](guide/architecture-and-performance.md).

## Quick Review

Journal Notes also offers **Record Independent Decision** for FULL sources with an
exact matching active Research Subject. It opens the existing confirmation dialog
with an empty user rationale even when interpretation is unavailable. No model is
called, and the Observation review retains its own status. New Decision source
references must be FULL and already observable at the Decision time.

Today Review links directly to a Quick Review card inside the selected Research Subject.
The card combines the pinned user Decision/Thesis/Plan, durable position snapshots,
source coverage and changes. It reads up to 1,000 changes in one projection; larger
histories disclose the limit and cannot use the maintain shortcut. Nothing is
refreshed or sent to a model merely by opening the card.

Latest Thinking reads the latest synced Moomoo revision for each matching note,
selects the latest dated USER blocks, and may show an existing successful
same-revision summary only when its source ordinals bind to those USER blocks.
Others' viewpoints stay separate. Pending/failed latest interpretations never fall
back to an older revision. SUMMARY_ONLY sources expose metadata only. Up to five
recent notes are shown, with missing dates and truncation disclosed. Thought dates
are distinct from sync/edit timestamps; comparisons show changes in the previous
synced USER section and do not claim that the formal Thesis changed. Date headings
use the configured local timezone; inferred years remain explicitly labelled.
For an undated thought, ranking uses the local day of the source timestamp, falling
back to observation time when the timestamp is absent or in the future. The thought
date stays unknown. Only the five displayed revisions load their interpretations
and previous-version comparisons.

Maintain records a new NO_ACTION with the exact prior references; defer records
RESEARCH_MORE with the user's gap and a future review time. One explicit submit is
authorization for that record. Expiring server context is checked again against
current evidence/formal versions; stale context requires refresh without discarding
the user's draft. Existing Decision idempotency supports recovery without duplicate
writes; reload does not resubmit. Source-specific Observation adoption remains a
separate explicit action, never an implied consequence of a general review.

Each prepared card includes a reference-only material manifest with its baseline,
formal versions, source revisions, consulted account snapshots, preparation time
and coverage. Preparation does not mean the user read or adopted every source.
The explicit Decision and its linked material Journal NOTE commit in one research
transaction; a failed material write rolls both back. The reference list is bounded
at 500, with total count and partial coverage disclosed; a partial list cannot use
maintain but can accompany an explicit follow-up.

The completion receipt identifies the saved Decision, retained evidence gaps and
pending-note count at review time. It preserves separate source statuses and links
to their current review entry. Recovery reads the saved material record after a
restart; legacy/missing material receipts remain unavailable. A recovered receipt
does not display a freshly prepared card as if it were the original context.

Adjustments reuse the existing Thesis and Plan editors in the same Research page,
with a return shortcut and preserved Quick Review draft. Latest thinking first produces an editable before/after preview bound to the
current PRIMARY revision. It may prefill a Thesis only after the user accepts the
preview, without overwriting an open editor.
Refresh Notes uses the existing explicit capture/interpret/review workflow. When it
finishes, an active idle card refreshes while keeping the user's text; hidden,
submitting or recorded cards stay pinned. Existing proposal/confirmation and order
authorization boundaries remain unchanged.

Quick Review action, user rationale and follow-up date persist in bounded,
Subject-scoped session storage for 24 hours. An unresolved submission additionally
retains its original request/key; on reload only the durable receipt is read.
Recorded receipts clear recovery state. Retrying or abandoning an unrecorded attempt
requires an explicit action, and edits cannot silently create a different attempt.
No automatic POST, copied note payload or formal editor state is persisted by this
recovery mechanism. Storage failure remains visible and falls back to the current page.

## Copilot research process

With the shared Agent enabled and a pinned Antigravity account, Console defaults
to the text-only local agy CLI using `gemini-4-neon-medium`. Neon inference uses
the signed-in cloud account. A model response can request an advertised host tool.
The existing gateway still validates and authorizes every call. CLI tools are
disabled. Without a binding, the configured HTTP selection applies. Explicit
HTTP selection remains available and the shared Monitor provider is unchanged.

Console calls the built-in assistant **Copilot**; existing Agent API paths, stored
identities and internal symbols remain compatible. Chat keeps the existing behavior.
Research and Counter-review are explicitly selected modes on that same runtime.

Research exposes fixed evidence questions, deterministic step progress and a bounded
read-only tool surface. Defaults are 180 seconds, eight top-level model calls and
24 tool calls; the server validates narrower or larger allowed choices. The ordinary
six-tool-round limit also applies. Fallback and optional critique calls count
against the model budget; Research uses its field checker directly without an
extra legacy prose-repair round. Research uses explicit web-search tools, not hidden native
search or an uncounted conversation-summary call. Provider-internal retries and actual
billing remain unknown; these controls are not a guaranteed token or dollar ceiling.

Model text is held until final evidence checking. Canonical FACT/CITATION blocks bind
to an exact current-turn request and field path, including available Instrument,
account, unit, time and basis context. Unverifiable numerical/factual blocks become
GAP entries; qualitative synthesis stays INFERENCE. Old conversation memory and web
text cannot establish a canonical price or position. The bounded field catalog may
omit unsupported/oversized evidence; omission is not proof of absence. Verified refs
survive receipt compaction for later source inspection. The host renders selected
facts with their context; the model need not copy the catalog. Explicit null values
can support missing-data explanations. Qualitative explanations may cite multiple
fields but remain unverified interpretation, not fact verification. Invalid optional
replacement answers preserve the primary.

Explanations may embed `@evidence(ref)` for a selected current-turn field. The host
inserts that field's full identity, time, currency and basis context instead of
requiring the model to copy a number or date. Missing, unselected or malformed
references, additional unbound numbers and execution claims remain blocked;
expanded text retains the answer size limits. The explanation remains INFERENCE
(or GAP/NEXT_STEP), never a verified fact. Console reports exact field matches
separately from interpretation and explicitly discloses that meaning is not checked.
Omitted reference arrays may be reconstructed from exact inline paths. Bounded
model root notes become checked INFERENCE blocks without opening the public schema;
coherent parenthesized lists are not treated as amounts. Evidence-invalid optional
counter-reviews preserve the primary answer and disclose the rejected critique.

Research answers present supported canonical fields with readable names and values,
keeping identity and material context visible while full source/path text can be
expanded. New messages use host-generated structured fields and ordered context;
Console checks that they reconstruct the exact stored answer before rendering them.
The optional projection is dropped first when the receipt size bound is reached.
Historical or compacted messages retain their text formatting fallback. Stored/copied
answers keep the exact original text, and an interpretation never becomes a verified
fact through formatting. Missing-value definitions can use either zero notation;
this does not permit unsupported financial amounts or execution assertions.

Counter-review permits one additional tool-free critique, only within the remaining
budget. Failure preserves the primary answer and reports a gap. Completed read steps
and receipts survive budget stops; reconnect/reload only restores records and never
resubmits a prompt or confirms an action. A user-requested failed-turn retry restores
the original research-only mode and budgets. Missing model progress or usage after
failure is explicitly unavailable rather than zero.

The UI shows reported input/output tokens, usage completeness, elapsed time, call
counts, evidence-check counts and stop reasons. Price information for inference
billing is not configured, so cost stays unknown. Conversation usage profiles group
recorded samples by model/effort/mode/budget and report P50/P95 elapsed times; different
prompts make these descriptive samples, not model rankings or quality comparisons.
The deterministic evaluation command includes 40 additional synthetic evidence cases
alongside the existing runtime catalog. These gates validate implementation behavior,
not live model research quality, investment returns, or the correctness of every
qualitative inference.

An explicit source-checkout acceptance script can exercise the configured real
model against four closed synthetic scenarios in an in-memory Research runtime.
It measures field/answer retention, budgets and reported usage without private
data, market access or writes. Automatic passing requires subsequent human semantic
review and does not establish general model quality. See the
[operator guide](operations/local-console-and-maintenance.md#copilot-真实模型验收显式执行).

## Charts, valuation assumptions and calibration

Research and Monitor can open an exact Instrument in `/charts`. Chart retrieval is
explicit; stale responses are ignored. Locked SMC structures expose occurrence and
confirmation times, snapshot status, algorithm version and source-bar range. A
historical cutoff filters confirmed structures/bars without reconstructing historical
invalidation status. Session-only drawings reset with Instrument, period, basis and
version. Matching ACTIVE Plan conditions remain separate. An explicit reviewed
session handoff may prefill a DRAFT Thesis or Plan notes, never execution thresholds.

Console valuation supports annual diluted EPS × P/E and a five-year equity cash-flow scenario for positive-earnings US ordinary operating companies. The cash-flow method requires matched SEC operating cash, capital spending and fiscal year-end shares, user-attested equity eligibility and assumptions, and a nine-cell discount-rate/terminal-growth sensitivity. SEC filing identity/time and USD
per-share basis are required; unsupported companies or missing data are gaps. User
normalization and P/E assumptions remain separate from facts and produce a nine-cell
sensitivity grid. No enterprise/aggregate equity value or current split adjustment is
inferred. Explicitly reviewed saves append immutable Journal versions with existing
idempotency/audit gates; they never confirm judgment. Source tokens expire after one
hour or API restart; calculation and save never refresh Providers.

Journal Cycles offers an explicit Alpha Vantage regular-session excursion read for closed USD US equities and ETFs. It shares the fill-cycle review proof for exact ordered, fee-inclusive executions and continuous ledger coverage. It reports every receipt used to cover the selected Cycle. `cycle_excursions_v2` bounds adverse and favorable amounts across the portfolio states possible at regular-session daily highs and lows. Extended-session executions contribute their own prices and fees. Missing sessions, incompatible prices, split or dividend windows and unresolved ledger history retain their gaps. [Execution review guide](guide/note-decision-workflow.md#核对持仓期间的最大不利及有利波动)

Probability Calibration reads explicit prospective question terms and confirmed binary
answers for one Research Subject. Five 20-point bins retain counts, original windows,
dated sources and exclusion reasons. Non-occurrence requires a source dated at or
after the original window end. Available passages can be read at answer confirmation.
Empty frequencies remain unavailable. The
bounded local projection is available without a Decision. [Question workflow](guide/evidence-links-and-research-questions.md#事前概率问题)

The optional Playbook library saves owner-reviewed global Journal rule versions with
applicability, optional Instrument scope and explicit revision links. Decision drafting
can review a checklist and pin the exact method/version in its existing metadata.
Historical process reads resolve that saved version at the original Decision time.
Library pagination, retired versions and save-receipt recovery retain their identities.
[Playbook workflow](guide/note-decision-workflow.md#保存并复用-playbook)

The Portfolio view uses saved holdings and temporary theme selections. Existing
sleeve and theme membership records remain available for historical reads.

Judgment Calibration pins a user Decision and its exact Thesis/Plan references,
separately showing factual outcomes, matched Plan observations, adherence records and
attribution limitations. It reuses Changes Since Review, Scorecard, Agenda and Retro;
it has no combined score or new return engine. NO_ACTION remains reviewable, future
review dates are disclosed, and absent attribution remains unknown. These reads do
not generate evaluations or write research state.

See [the workflow guide](guide/research-chart-valuation.md) for supported inputs and
continuous navigation/recovery rules.

## Review evidence and follow-through

Reviewed evidence impacts can retain one exact original Observation block, stored
Evidence text/scalar field, or saved Monitor fact alongside their source identity.
Explicit reading and selection pin a content/attribution fingerprint and reviewed
cutoff, revalidated at proposal and confirmation. Existing links remain whole-source;
revisions preserve old locations and retractions inherit them even if a source becomes
unavailable. No body text is copied into location metadata or sent to a model. Reads
resolve the original location before redaction; display offsets never become durable
anchors. Field existence does not establish that an investment assumption is true.

New Scorecards disclose two exact-revision cohorts at the run cutoff: latest
EvidenceAssessments per Evidence, and active reviewed Evidence Impact links. Link
counts, distinct sources, stance counts, overlap with assessed Evidence and missing
source metadata remain separate. They are never summed into an evidence count or
quality score. Bounded/inaccessible Impact history is unknown, not zero. Calibration
shows the same immutable facts; old runs without these fields remain unknown.

Journal period reviews expose an explicit durable-only coverage read. It resolves
the original Run's trade references, compares only an eligible pre-period snapshot,
and reports unique active Plan matches, compatible pre-period Decisions and absent
or ambiguous matches. Current activity links and Plan versions created during the
period are separate cohorts; later records never backfill prior discipline. Missing
or colliding references and bounded reads stay unavailable. This projection is
read-time context, not a rewrite of the immutable Run or complete broker history.

A finding review may explicitly defer, record a reason for no follow-up, or link one
confirmed Question at an exact version. Scope/version checks, review version,
authorization note and idempotency remain mandatory. A new Question is prepared as
an editable Research draft, then proposed and separately confirmed before linking.
The review cannot create/answer/close a Question. Later review exposes the linked
version alongside current Question status and its evidence entry; completion is not
inferred from status or a later annotation. Retro drafts retain editable fields and pending request
metadata in bounded tab-local session storage across return/reload. Version
conflicts show saved-versus-draft differences and require explicit local rebasing
before a separate save. Reload recovery reads receipts only; it never replays a
write. Storage failure is disclosed and stale cached terms are removed. Weekly action items reuse the existing
human-selected list, with 1–3 concrete process improvements suggested.
The same explicit Retro read now prioritizes follow-up next steps, keeping coverage
and denominator details collapsed. Its cohort is the findings explicitly linked to
Questions in the bounded review history. Due counts use the latest reviewed exact
Question version. Missing histories, changed versions or unrecoverable old deadlines
keep totals unknown. An answered Question counts as a traceable reviewed resolution
only when its sources remain visible at answer time and a subsequent human Finding
review explicitly marks that exact version RESOLVED. This is traceability, not a
semantic-quality or investment-outcome claim. Later similar Findings are shown as
review leads; their absence is never proof of improvement. NO_ACTION and actual
trades retain separate cohorts and are not added to this denominator.


## Research and observations

Research Subjects support company, theme, macro, catalyst, and portfolio-concern
work. A Subject may exist without a primary Instrument or confirmed Thesis. Live
Theses, active Plans, and Monitors enforce explicit lifecycle dependencies; the
system does not auto-activate or cascade related records to hide a conflict.

The Research Plan dependency panel compares the current confirmed version with its
predecessor, including condition content, and shows the bound Thesis revision at
Plan creation versus the latest revision. Confirmation-time ordering is disclosed;
it does not assert that a historical review occurred. Old Monitor bindings remain
unchanged. Keeping/defer choices are view-local; durable review and reminders use
existing explicit workflows. Monitor read failures leave the confirmed Plan intact.

The Monitor overview can explicitly read its exact bound historical Plan version and
compare its identity with the current version. The saved Monitor/Subject/Plan tuple
is revalidated; missing historical versions never fall back to current. Execution
Instrument and Monitor observation Instrument remain distinct. The separate current
Research link is navigation, not a retargeted binding or Plan edit.

Plan coverage and new Scorecards share one exact-version calculation: active,
unexpired rules must match the condition semantics; usable observations must belong
to that exact Monitor version, have no error and remain within the condition's fact
age at read time. MANUAL, UNCONFIGURED, CONFIGURED, OBSERVED and UNAVAILABLE remain
separate. OBSERVED includes triggered conditions and is not a pass or authorization.
Scorecard algorithm `judgment-scorecard-s1-v3` retains historical S0/S1-v1/v2 readability.

Execution readiness runs only on explicit selection, using existing durable-only
Sizing/Risk. A different returned Plan version is rejected. Missing facts remain
blockers. Portfolio refresh, order-preview drafting and Journal reconciliation have
separate navigation; none submits an order. UNKNOWN outcomes must be reconciled
without retry; partial fills and external/unattributed activities retain their
existing execution and attribution boundaries.


External observations share one provider-neutral revision contract. The Local
Observation Bridge accepts closed full-text JSON. Moomoo note capture is read-only
and never automates the desktop UI. Summary-only text is change-detection evidence;
it cannot reach model interpretation or Decision adoption.

Optional model interpretation produces drafts only. Attribution and date ordering
are computed deterministically first. A model cannot confirm a Thesis, Decision,
Plan, Monitor, position, or order. Contributor models require the owner's explicit
training opt-in.
An approved Antigravity CLI model takes precedence for first-pass interpretation.
The note adapter checks the bound account before sending, disables extra credits
and external tools, and validates the selected model and structured output. Failure
does not forward the note to another vendor. Without a CLI selection,
owners can select native DeepSeek for first-pass interpretation using the note
provider setting and their DeepSeek API credentials.
OpenCode Go, Zen, and CLI are disabled by default and ship without model IDs.
An explicit opt-in and owner-selected models enable the relevant endpoints and
note draft stages. An enabled official OpenCode CLI fallback can recover first-pass note
extraction after transient or exhausted structured-output failures. It uses isolated,
temporary sessions with automatically rejected tool permissions, preserves the same
schema/attribution gates, and records the actual model source. Configuration and
limits are in the [local operations guide](operations/local-console-and-maintenance.md).

## Evidence impact links and research questions

OPEN Research Questions can prepare a version-bound Copilot prompt with an optional
exact assumption, evidence cutoff and bounded durable source choices. Preparation
is read-only; explicit Send starts the existing budgeted Research runtime. An
existing composer draft is preserved. The question version and cutoff remain in
durable receipts, including budget stops and reload. Changed context requires a
new preparation, and unknown/later field times cannot be verified against the cutoff.

Completion explains whether the output needs review, further evidence, a narrower
run or failure recovery. It can return to the question or open prepared durable
sources in an editable evidence-link draft. Existing active pairs use revision
drafts; every proposal and confirmation retains its own gates. No temporary Web or
Provider field becomes Evidence, and Research never answers/closes the question.

Research → Evidence proposes a user interpretation linking one exact durable
Evidence/FULL Observation/evaluated Monitor observation to one current Thesis
revision and active assumption. Source scope/time and target/version are checked
again at Candidate confirmation. Supports/Contradicts/Uncertain describes the
reviewed association, not a factual verification or a change to Thesis conviction.
Confirmed links append immutable versions; revise/retract retain history, and a
missing source never removes an existing link. Duplicate active source/assumption
pairs and stale versions are rejected.

An optional association-suggestion flow sends one explicitly selected stored field
and one to three current assumptions through the existing Copilot turn lifecycle.
The owner first reviews the complete bounded, redacted material, then selects a
specific Provider/model and authorizes the private send; Contributor training
requires separate consent. This turn has no tools, external search, chat history,
automatic Provider fallback or summary call. Its private messages are excluded from
later model history and summaries. Closed suggestions bind only to host-selected
targets, remain interpretations, and recover from owned durable messages. Explicit
single-item import revalidates source/target and the active pair before filling an
editable create/revise draft. Candidate proposal and confirmation remain separate.

The Evidence Comparison workspace places Supports, Contradicts and Uncertain links
beside their exact targets and original source metadata. Local, versioned question
templates prefill editable drafts only and require explicit replacement of existing
text. Desktop lanes stack for mobile review; confirmation gates remain unchanged.

Decision Replay uses an exact Decision's `decided_at` cutoff, separately discloses
its recorded time and excludes later facts and assumptions. Only pinned revisions
and historically scoped sources participate. Old question text/creation can be
shown, but unavailable historical mutable state is never reconstructed from today's
answers. This is a passive Console read, not a historical trading simulator.
An explicitly pinned Trade Plan is read by its exact version, with independent
coverage. Its creation and reference-price timestamps must be at or before the Decision
cutoff; future validity dates remain recorded intent. Historical status and
conditions do not assert current validity or that a condition was satisfied.
Unbound Decisions, missing versions and excluded versions remain distinguishable.

Research → Thesis extends existing OpenQuestions with evidence requirements, due
at, progress notes, cited sources and explicit links to later same-Subject Decisions.
Tracked answers require evidence and a user criteria acknowledgment. Effective
changes retain the Candidate lifecycle and optimistic versions. Nothing creates a
Decision automatically. Explicit Review Queue refresh materializes overdue OPEN
questions and preserves incomplete-source closure rules. Reads remain passive.

Changes Since Review attaches exact reviewed source links separately from automatic
scope relations. A link matches the reviewed baseline only when both its revision
and assumption were present by the Decision's recorded time. The detail guide is
[evidence links and research questions](guide/evidence-links-and-research-questions.md).

## Changes since a reviewed Decision

Research shows a read-only Changes Since Review workspace beside the exact user
Decision baseline and its linked immutable Thesis revisions, assumptions,
invalidation descriptions, and Trade Plan version. The default baseline is the
latest user Decision by recorded time, not a model draft or a backdated decision time.
A pinned `none` baseline explicitly preserves the unreviewed state.

Scoped Observation revisions, immutable Monitor observation changes/transitions,
and Agenda versions are compared with their predecessors. Old and new fact times,
source/version identities, and available provenance are disclosed. Full-note previews
are bounded USER excerpts; summary-only revisions expose metadata only. A matching
Instrument never proves a particular Thesis assumption changed. Only a validated
Monitor condition on an exact Plan/Thesis has an exact Plan relation.

Each source reports its own coverage; missing/legacy Monitor history is partial and
failed reads do not imply no changes or resolve reviews. Projection reads neither
contact Providers/models nor create notifications. Stable source IDs deduplicate
replays. Pagination follows the complete scoped projection, and a selected change
is relocated by identity if newer rows shift its page.

The baseline, selected change and page survive reload and Journal navigation using
only opaque identifiers and a numeric offset in the URL. Journal restores an exact
historical Observation independently of the latest inbox window. Opening or returning
from review never confirms anything; existing Decision and Observation-review gates
remain authoritative. Refresh keeps the baseline; Use Latest Review explicitly
advances it after a completed review. User drafts are not auto-submitted on reload.

## Market and company facts

- A-share: quotes, market structure, daily capital flow and sentiment context,
  ETF options, statements, research reports, operating disclosures, and optional
  hog-cycle data.
- US: quotes and bars, market context, SEC-first statements and filings, insiders,
  company events and updates, news, macro, on-demand Moomoo sentiment and public Polymarket event lookup.
  A selected market can show seven days of first-outcome prices and sampling intervals.
  History excludes settlement payouts. Search results show current listing metadata.
- Korea: Instrument resolution plus Yahoo quote/bars, shared technical analysis,
  manual Watchlist, monitoring, and XKRX post-market dispatch. DART, KR brokerage,
  fundamentals, news, sentiment, breadth, and Position Sizing are unavailable.
  Further Korean-market expansion is excluded from future plans.
- Cross-asset: selected Yahoo continuous metal futures, formal CME metals, DCE
  live-hog EOD facts, Dukascopy precious-metal spot feeds and rolling copper/light-oil
  CFDs. Every proxy retains its venue, units, adjustment, roll, and basis warnings.
  WTI `CLmain` daily bars use Moomoo first. When unavailable, the bars tool can
  return a Yahoo NYMEX monthly contract identified by matching dated OHLC to Yahoo
  `CL=F` across the returned window, with its actual contract and source disclosed.

Provider output keeps source, observation time, freshness, basis, typed warnings,
and typed failures. Missing data is never silently estimated. Ordinary durable reads
do not contact a Provider; explicit sync operations own upstream refresh.

## Technical analysis

`technical_get_snapshot` and `technical_render_chart` support valid equity, ETF,
index, futures, and OTC identities where daily bars exist. The engine derives `1d`
and ISO-week `1w` views from one sourced daily series.

The current `tp_technical_v6` output retains signed latest-bar body displacement relative to the preceding ATR(14) and close-confirmed breaker zones, and records liquidity breach history. Source bar times and partial-week limitations apply. Saved charts retain their own algorithm version. The output contains:

- EMA 10/20, SMA 50/200, RSI 14, MACD, ATR 14, Bollinger Bands;
- ADX/+DI/-DI, Stochastic, ROC 20, MFI, VWMA 20, OBV, and relative volume;
- deterministic trend, momentum, volatility, and volume states;
- nearby support/resistance from five-bar swing points clustered within 0.75 ATR;
- recent engulfing, hammer, shooting-star, and doji recognition.
- `tp_smc_v3` internal and swing HH/HL/LH/LL structure, close-confirmed BOS/CHoCH,
  Order Blocks, Fair Value Gaps, equal-high/equal-low liquidity, and
  premium/equilibrium/discount zones.
- `tp_breaker_close_v1` reverses an originally valid order block after the first later close through its far boundary. A later close through the opposite boundary invalidates it. Up to four recent zones retain original formation, flip confirmation and snapshot status. Chart overlays begin at flip confirmation. Legacy snapshots retain their original algorithms and an unavailable breaker result.

- `tp_liquidity_history_v1` retains each displayed EQH/EQL level's first breach,
  classifies its open/close position, and follows the first close break through its
  first wick retest or failed close. Up to three dated events retain source open,
  extreme, close and exact prior breakout reference. Legacy event history is unknown.

MCP/Agent chart artifacts render auditable PNG candlesticks, EMA20, SMA50, structure
levels, volume, and RSI14. Console can request source bars with the same validated
technical read and render an interactive KLineChart workspace. Server-derived SMC
overlays are locked; user drawings remain editable. Charts explicitly saves immutable
Journal-backed versions with original server-held bars, provenance, price basis and
cutoff. Saved versions reopen without Provider access and may branch or preserve an
empty cleared canvas. Preparation tokens, confirmation, exact scope and idempotent
receipts protect saves; generic Journal writes cannot use the reserved drawing tag.
The capability workbench's drawing controls remain session-only.
All outputs disclose source, bar time, price-adjustment basis, algorithm version,
and `historically_validated=false`.

`tp_smc_v1` is an independent deterministic implementation based on the feature
vocabulary published for [LuxAlgo Smart Money Concepts on
TradingView](https://www.tradingview.com/script/CnB3fSph-Smart-Money-Concepts-SMC-LuxAlgo/).
The LuxAlgo-compatible profile uses its published defaults: internal length 5,
swing length 50, EQH/EQL confirmation length 3 with a 0.1 × ATR(200) threshold,
ATR(200) volatile-bar filtering for Order Blocks, and High/Low mitigation. A pivot
is not available until its right-hand confirmation bars close; BOS/CHoCH requires a
later close crossover/crossunder. Every swing and zone exposes occurrence and
confirmation time. FVGs use the published three-bar body-direction and cumulative
auto-threshold conditions.

When a timeframe lacks enough history for ATR(200), structure and FVG calculation
continue, while the output sets `atr_200_ready=false` and reports that volatile-bar
Order Block filtering and EQH/EQL are incomplete.

Ten-symbol acceptance against an independently transcribed reference evaluator over
three years of identical adjusted Yahoo daily OHLC passed all 50 category comparisons for structure,
Order Blocks, FVGs, EQH/EQL, and value zones. This establishes core calculation
compatibility, not TradingView pixel parity or cross-vendor bar equality. Visibility
toggles, styling, alerts, Strong/Weak High/Low, and multi-timeframe previous levels
are not modeled. The engine does not claim institutional order knowledge or a trade
signal.

## Portfolio, risk, monitoring, and review

Scorecard outcome filters run before counting and paging. Available result codes cover the
selected subject and thesis across pages. Forecast calibration reports the Brier score for
eligible binary outcomes only. An empty sample has no score. Activity review separates
first fill, individual fills, note visibility, judgment times and later annotations.
Same-instrument intent conflicts, recurring behavior and explicit Playbook citations are
review cues. They neither establish causality nor change a confirmed judgment.

Account sync supports configured Schwab, Moomoo OpenD, or manual CSV sources. Durable
portfolio reads preserve native currency, snapshot time, coverage, open orders, and
quality warnings. Exact fees remain required for Net P/L; unavailable fees do not
discard transactions or become estimates.

The optional `HOLDINGS_WATCHLIST_GROUP` setting authorizes the post-market job to
reconcile one existing Moomoo custom group against all refreshed nonzero stock/ETF
holdings. It is disabled by default. Incomplete accounts or group reads block
writes; scoped MOVE_OUT removals preserve other groups, and mutations retain
confirmation, idempotency, and verification receipts. See the
[operating guide](operations/local-console-and-maintenance.md#持仓自选分组自动同步).

Risk and Position Sizing are deterministic. They evaluate the exact portfolio,
policy, Plan, price, and Instrument inputs they receive. Risk checks count each
consistent broker order once per account. A broker buy contributes a known order value
only for a verified single limit on stock or ETF shares with observed fill progress.
Missing buy orders or incomplete holdings
leave concentration unknown. A known gross exposure above the limit still establishes
a breach. A partial multi-account cost history can likewise establish a drawdown breach.
Single-position previews and Plan sizing use verified native NAV; a Moomoo report of
unknown currency can supply only separately identified native cash for these calculations.
They do not reserve capital,
change a position, or create an order.

Monitoring evaluates versioned price, technical, portfolio, and fact rules. Missing
inputs become `NOT_EVALUATED`. Optional model commentary cannot change deterministic
rule results. The dashboard and Monitor details show rule states and judgments for
the displayed definition version. Run history orders receipts by completion instant
across UTC offsets, and recovery uses the latest evaluated state visible at the cutoff.
An evaluation checks its definition versions and starting rule states again when it
saves. If the batch was overtaken or its cutoff predates the current state, its
observations remain in history with `MONITOR_EVALUATION_SUPERSEDED` and `PARTIAL`
status. The whole batch creates zero events and queues zero notifications. Scheduling,
recovery and the dashboard continue from the last applied evaluation.
Due, post-market, and notification jobs retain idempotency, leases, and
durable receipts.

An exact saved fill can be reviewed from a note’s account facts or the Console investment process. The optional discussion preview carries only the selected broker, account reference and transaction ID into a copyable question or an editable Copilot draft. MCP exposes the same calculation through `portfolio_get/fill_cycle_review`. Its cursor binds the evidence pages to the selected broker, account, fill, membership, amounts and source receipts. Its effective cycle, member fills, recorded fees and source-window receipts are read on demand. Closed-cycle return uses net realized trading P/L over maximum deployed capital. The review preserves open positions, fee gaps, separately booked charges and unresolved corporate actions. It requires no formal Decision. [Fill-to-cycle review](guide/note-decision-workflow.md#从笔记旁的一笔成交核对收益)

Single-monitor run history reports events for that monitor. Older multi-monitor receipts without attributable counts return an unknown count and retain the original batch total in the full receipt.

Performance series v4 nets same-instant ledger flows at their original decimal precision and scales the amounts before solving XIRR. XIRR isolates monotone intervals across the full log-rate domain. Multiple roots, unresolved extrema and numerical limits withhold the reported rate. It verifies requested endpoints and native transfer coverage per broker, account and currency. A separate covered window reports the latest consecutive eligible valuations, exact source IDs, transfer IDs and the receipts spanning that interval. Stored Daily Equity quality remains visible. Recognized position or timestamp caveats permit use of an independently matched broker NAV. Unverified receipts, ambiguous identity, duplicate instants and unrecognized quality gaps break a window. Missing valuations at transfers withhold TWR and its drawdown. Dated transfers can still support annualized XIRR. A transfer without an amount in the valuation currency keeps both returns and its interval subtotal unknown. [Return windows](guide/note-decision-workflow.md#核对账户的区间收益)

Console can page every saved transfer in a covered window using its exact digest. Each page reports the source type and mapping version from the ledger. A changed window requires a fresh return read.

A separate, explicit reference-currency read pins the native covered window and revalues each NAV and signed transfer in EUR, USD, CNY or HKD. Each public rate is traced to its dated Official Journal file. A missing intermediate valuation rate can withhold TWR and drawdown while the endpoints and all dated transfers still support XIRR. The original figures, dates and coverage remain visible beside the converted result. [Historical reference-currency returns](guide/note-decision-workflow.md#核对账户的区间收益)

Daily Equity v2 stores the observed NAV and its source. Daily history reconciles signed
transfers over the preceding same-account, same-currency valuation interval on read, with
the exact transfer and coverage references. Archived v1 subtotals remain separately
identified as originally recorded. A covered zero is distinct from missing flow coverage.
A history read can return its original valuation when cash-flow evidence is unavailable.

Journal connects reviewed Decisions to durable broker activity without copying the
underlying facts. It exposes Trade Cycles, Daily Equity, TWR, MWR/XIRR, drawdown,
behavior cohorts, review items, and exact Timeline links only when the required data
coverage exists.

Agenda reads saved versions. Explicit calendar sync can add Yahoo US dates, selected
FRED releases and CNINFO periodic-report appointments for exact Shanghai/Shenzhen
A-share stocks. CNINFO covers only recent report periods exposed by the official
page, with Shanghai date-only windows, source links and local observation times.
Observed rescheduling creates a new version under the same stock/report identity;
current rows cannot establish historical publication times or complete revision
history. Missing rows or reported actual dates do not automatically cancel or close
an event. Other A-share future-event coverage remains unavailable.

Agenda outcome-impact reviews explicitly bind an immutable OCCURRED event version and
optionally a same-Subject saved valuation. A confirmed personal Journal note retains
those snapshots, user interpretation, cutoff and exact-request recovery; it changes
no event outcome, Thesis, Plan, alert or position. The reserved catalyst impact tag
cannot be supplied through ordinary Journal append.

Journal Reviews exposes up to 50 returned Behavior Review runs with original cohorts,
action text, lifecycle and source references. Observation counts measure recorded
appearances, not mistakes or independent cycles; RESOLVED is absence from a complete
source read, not proof of improvement. Exact historical Retro reviews and Decisions
never fall back to latest versions. Review Item state is explicitly current, and
missing/bounded history remains unknown.

Decision-due Review Items offer explicit reading of their original Decision and pinned
historical Thesis assumptions through the existing replay service. Exact item/source
identity, original observation time, replay cutoff and nested scopes are validated.
The same replay includes the exact pinned historical Trade Plan when available;
current Plan state is never substituted.
Reading neither acknowledges the reminder nor opens or changes a Decision draft.

## Orders and unattended work

Schwab supports narrowly confirmation-gated US stock/ETF preview, submit, status,
and cancel operations. Submit or cancel requires an exact unexpired preview and
explicit authorization for that action in the current conversation. An unknown
submit outcome is never retried automatically.

The installed SGOV BUY LIMIT/DAY/NORMAL cash-sweep scheduler is the sole unattended
order exception. Its persistent authorization, reserve controls, price guards,
operational lock, and receipts grant no authority for another symbol, sell, replace,
cancel, overnight session, or general Agent/MCP execution.

## Runtime and data boundary

Installed runtimes use one owner-controlled `RUNTIME_ROOT`. Mutable databases,
secrets, locks, attachments, observations, backups, and operational artifacts stay
below it. Private notes, credentials, account values, and real reconciliation inputs
never enter Git, package data, examples, tests, URLs, telemetry, or error messages.

The Console data API remains loopback-only. Optional trusted-LAN mode exposes only
the authenticated web process and is not public hosting. SQLite production uses WAL,
bounded busy handling, and explicit maintenance. Ordinary startup verifies the exact
migration head but never migrates as a side effect of a read.

## Operational limits

- Research runs have bounded time and call budgets. A reasoning setting can exhaust
  that budget before delivering an answer; an incomplete run is not a passing result.
  Field checks verify exact references, not qualitative or causal interpretation.
  Use the [explicit model acceptance workflow](operations/local-console-and-maintenance.md#copilot-真实模型验收显式执行)
  to assess a selected model and effort on the intended tasks.
- Trusted-LAN Console is authenticated HTTP, not public hosting. Keep the API
  loopback-only and use private TLS/device identity across untrusted links.
- Exact Moomoo Watchlist synchronization is bounded by OpenD group request limits.
  Private-note enrichment uses an unofficial read-only Web surface and can fall
  back to local cache after authentication, throttling or page-shape failures.
  Summary-only content never becomes full-text analysis or Decision material.
- Public CME, DCE, Dukascopy and Polymarket sources are best effort;
  failures remain typed and fallbacks must be explicitly configured and bounded.
- Performance stays within its native-currency, fee, corporate-action and cost-basis
  coverage. Missing inputs are not estimated into complete results.
- Migrations `0069` and `0070` are forward-only data repairs. Recovery uses a verified
  database backup rather than an empty downgrade; see [data maintenance](operations/local-console-and-maintenance.md#数据维护).

## Deliberate exclusions

- local or automated backtesting and parameter optimization;
- autonomous Thesis, Plan, Candidate, position, or order decisions;
- general unattended execution beyond the installed SGOV exception;
- order replacement, options/complex orders, short selling, or overnight Schwab
  orders;
- fabricated cross-currency returns, missing fees, corporate-action lots, or cost
  basis;
- arbitrary scraping or relabelling a fallback/proxy as the requested market fact.

## Detailed references

- [MCP capability and trust boundary](guide/mcp-capability-boundary.md)
- [Console design system](guide/console-design-system.md)
- [Local Console and maintenance](operations/local-console-and-maintenance.md)
- [Operational limits](#operational-limits)
- [Project roadmap](roadmap/project-evolution.md)
- [Current unreleased changes](releases/unreleased.md)

# Architecture and performance verification

Trading Partner uses a modular monolith. Domain rules remain framework-free;
application services depend on ports; infrastructure implements those ports;
interfaces adapt validated operations to transports. `bootstrap.py` remains the
public facade; bounded builders under `composition_root/` own service construction.
The research builder shares the UoW factory and deterministic collaborators across
Subject, Thesis, memory, history, context and challenge services.

## Review queries and materialization

`ReviewWorkspaceQueryService` owns the Overview review projection. Its existing
application collaborators read only durable sources. `ResearchAttentionReader`
returns pending counts with one aggregate SELECT, without hydrating every Subject's
full state or inheriting the former 200-Subject / 500-candidate display limits.
Counts include persisted PROPOSED candidates on non-archived Subjects. Expiry
remains an explicit state transition, never a side effect of reading.

Overview, ReviewItem lists and scoped Journal GETs never apply ReviewItem batches.
Live projections remain visible without manufacturing durable rows. Exact active
source keys suppress duplicates, including manually resolved items; inactive or
previously unseen sources remain visible. Responses distinguish collection time,
latest materialized item observation time, unavailable sources and partial pages.
Latest item observation time is not a successful global-refresh receipt.

**Update Review Queue** on Overview calls `POST /api/review-items/refresh` with
`confirmation: "refresh_review_items"` and the current Console session token. It
collects and applies local deterministic projections, preserving failed-source and
truncated-source closure boundaries. It cannot refresh a provider, call a model,
confirm judgment or place an order. Ordinary Refresh only reloads page data.

The explicit command uses private stable pagination for all eight source groups
and compares two scans, with a maximum of 5,000 rows per source and an overflow
probe. Each source discloses its count, pages, bounds, scan window and safe warning
codes. Degraded/truncated pages, a gap in pagination, a failed overflow probe or a
changed fingerprint prevent that source from closing absent reminders. This is
per-source consistency, not a single database snapshot across all sources.

After applying the batch once, the command records safe scan metadata in the
existing audit table as `REVIEW_ITEMS_REFRESHED`. Overview displays the latest
durable receipt independently of current bounded page coverage. Saving the receipt
can fail after successful reconciliation; that response explicitly reports PARTIAL
and does not replay the batch. A later GET never creates a replacement receipt.
No database migration or extra diagnostic business-state store is introduced.

## Shared capability contract

`interfaces/capabilities/` owns the canonical operation graph, Pydantic argument
models, policies, exact schemas and invocation. Console and Agent consume those
contracts directly. The MCP adapter owns tool listing, protocol annotations,
protocol errors and transport compaction. The Console catalog retains complete
schemas; only the explicit Capability Workbench applies the compact result view.
The public MCP entrypoints remain compatible and bind the same validated graph.
Legacy capability-adapter locations under `interfaces/mcp/tools/` remain reusable
implementation modules; chart content retains its existing wire contract.

Synchronous `READ_DURABLE` adapters run outside the host event loop with at most
four active reads per loop. Each read owns its session/UoW and inherits the caller's
context. Queued cancellation does not start a worker; cancellation of an active
read waits for that worker to finish before releasing capacity or resources.
Synchronous writes and async/provider adapters retain their existing execution
and confirmation semantics. Console library and complete Journal history reads
use the same bounded executor.

Operations and full Overview serialize maintenance status reads before taking a
durable-read slot. Recursive backup inventory and the other Operations database
reads run outside the request event loop. `/api/runtime-identity` reads source
and schema identity without enumerating backups or loading the operational dashboard.
The Operations page loads database and scheduler status first. Its Data Protection
card requests the recursive inventory only when opened through **Read Backup Inventory**.
The original full Operations API still includes inventory by default.

On the installed host with its external backup volume, a Journal Execution API
read took 224 ms on its own. During the original Operations request it and the
session read both exceeded the 50-second probe limit. After isolating the scan,
the same concurrent Journal read returned in 299 ms and the session in 95 ms,
while the full Operations request still exceeded 50 seconds. After deferring the
inventory, a separate installed-browser run rendered build and database status
in 1.51 seconds and requested the backup inventory only on the explicit click.
A concurrent verification on the final build returned Operations in 1.35
seconds, Journal in 203 ms, and the completed inventory in 2.93 seconds.
These are local probe observations.

## Ledger and Research library reads

Research Overview defers the Evidence Links request until Evidence or Thesis
opens, or an Evidence Impact candidate needs its source context. Evidence and
Thesis share the loaded result for the selected Subject. In the installed-browser
check on one saved Subject, the Overview made zero Evidence Links requests after
the change, down from one. Opening Evidence and then Thesis made one shared read.
With a saved Trade Plan, moving its dependency read to the Trade Plan tab also
removed one request from Overview. Opening the tab and returning to it made one
dependency read for the same version.

Trade Cycle grouping, re-entry chains and basis-checkpoint replacement use provider
plus account identity, Instrument and currency. Coverage must independently cover
every provider/account pair; a receipt from one broker cannot cover another broker
with the same account reference.

Note account context, Trade Cycles and Trade Retro apply known provider/account
pairs before the receipt limit. In a synthetic read with 501 newer receipts from an
unrelated pair, the prior query hydrated 501 rows and omitted both matching
receipts. The scoped query hydrated and returned the two matching receipts.
Across 20 warm runs per version, median service time went from 6.49 to 0.40 ms on
that fixture. A read-only comparison on this host matched the complete account
context for all 24 mapped note Instruments and the full returned Cycle projection.
The actual data had no such competing receipts and showed similar timings.

Coverage reads select current SQLite rows and reuse validated decoding only when
every stored field matches. The repository cache is bounded to 1,024 rows. A
changed or damaged row is decoded again. In 14 alternating warm measurements
on the same runtime data, the median service and serialization time for 31 pages
across 24 note Instruments went from 261 to 115 ms. The full Cycle read went from
14.4 to 9.6 ms. All page payloads and cursors, Cycle data and warnings, and
receipt reads with and without a time window matched at a fixed clock. This
measures local backend reads, separately from browser and owner task time.

Ordinary saved-transaction reads stream mapping rows instead of retaining ORM
objects. Bounded reads keep only the newest requested set, preserving aware-time
filtering, microsecond precision and ascending transaction-ID ties. They still
validate all provider-matching rows, including records outside the requested time
window; the optimization reduces retained allocations, not validation coverage.
Performance series reuse one complete ledger read for both period cash flows and
Trade Cycle reconstruction, preserving opening activity before the period.
An explicit account selection filters that ledger read in SQLite. In 12
alternating warm measurements per version on the same local backup, two separate
Schwab account reads hydrated 818 → 368 and 818 → 450 activity rows. Median
service and serialization time moved from 18.29 to 15.89 ms and from 25.77 to
23.89 ms. The all-account read hydrated 904 rows in both versions and measured
45.54 and 45.16 ms. Results and warnings matched at a fixed clock. The installed
API repeated the comparison for both selected accounts. The installed narrow
browser displayed the same Portfolio Performance values.

Opening single-account cash evidence or projecting the window into a reference
currency verifies the saved valuations and coverage against one bounded cash
ledger read. The normal Performance view still rebuilds Trade Cycles. In 12
alternating warm measurements per version on the same backup, four historical
windows had matching evidence pages, including seven actual transfers. The
reads hydrated 288, 364, 393 and 450 rows before the change and 6, 0, 1 and 0
afterward. Their median service times moved from 7.06–9.34 ms to 4.24–4.98 ms.
The installed API matched all four pages and the installed browser retained
the same Performance summaries. Shorter transfer-free windows and reference FX
projection were verified on a disposable ledger.

Single-account and combined transfer-free windows call the shared TWR calculation
directly. On nine common valuation points from two saved accounts, 40 alternating
batches of 10 calculations measured a median of 743.81 → 6.51 microseconds per
calculation. This measures the calculator. The installed API returned identical
single-account series and combined results, including all 37 cash evidence rows.

Return history reads group snapshots by exact broker and account pairs in SQLite.
On the same restored ledger, seven warm reads per version returned identical
serialized results at a fixed clock. SQLite SELECTs fell from 9 to 8 for the
two-account return, from 11 to 8 for the three-account return and its cash page,
from 12 to 9 for the native account series, and from 11 to 8 for its evidence
series. Service medians ranged from 36–65 ms in both versions. The installed
API and both restored versions returned identical combined results and 516 cash
activity rows across the two tested scopes.

The current Plan and version history share one joined reader for Plan identity,
versions and ordered conditions. Across eight saved Plans, the history and
current-version reads took 57 SQLite SELECTs before and nine after. All 24
versions and 296 conditions matched in the serialized response. In 30 warm
reads per version on the same restore, median repository and serialization
time was 9.94 ms before and 7.90 ms after.

Account snapshot history groups position reads into bounded batches. Each snapshot
keeps its exact source time, correction order and Instrument order. In a read-only
comparison over 534 saved snapshots and three account scopes, the full performance
series and warnings matched. The query count fell from 545 to 12, including 537 to
4 position queries. Median service and serialization time over seven warm runs
per version fell from 84 to 52 ms on the same machine. The installed Console
Performance read also passed after the API restart.

The Research page requests a library projection first, then full state only for the
selected Subject. Each 200-Subject batch uses one metadata query and one query for
Thesis classifications and exact latest-revision search fields. Archived Subjects
and Theses remain searchable, unavailable summaries are explicit, and the library
does not load Candidate payloads or historical revisions. Selected state still
uses the validated capability and uncompacted response. Subject switching rejects
late responses; a failed refresh preserves the current editor. The default full
Console response remains compatible with existing clients.

The health check batches Thesis and current Trade Plan reads per 200 Research
Subjects. Both paths retain the usual domain validation and exact latest Plan
version. A failed batch falls back to reading the page in Subject order so that
issues found before a damaged record remain visible.

With 15 saved Subjects on the same host and a fixed clock, health-check results
matched field for field. Research-state queries fell from 41 to 3 and total
queries from 56 to 18. Median service and serialization time was 16.8 and 14.7 ms
over 10 warm observations per version. An isolated damaged Plan retained both
earlier issues and the persistence error. In seven alternating Chromium contexts
per version using the same Web build, the median time from opening background
details to a visible Data Quality Center was 208 and 205 ms. The browser
measurement does not establish a speedup.

```sh
uv run python scripts/benchmark_durable_reads.py --output /tmp/tp-durable-reads.json
```

This disposable synthetic benchmark checks ledger result/order equality, complete
Subject inventory and exact selected state before timing. Record the fixture size,
environment, query counts and allocation measurements with each run. Repository
timings do not measure browser latency, resident memory or human task time.
Deterministic tests cover query budgets, read-only behavior, exact state delivery,
concurrency and cancellation. Generated benchmark receipts stay outside Git.

Investment Process matches a Decision against each period's saved pre-period snapshot before loading the human reviews. One bounded read retrieves the latest version of each matching review. A damaged batch falls back to individual reads so each unaffected period remains accessible. The same path serves accepted lessons in the Decision and Plan editors.

In a same-machine synthetic check with four saved revisions per run, 1, 10 and 50 matching periods required 3, 12 and 52 SQLite reads before batching and 3 at each size afterwards. All three complete serialized process responses matched byte-for-byte. At 50 periods, median service-plus-serialization time across 20 warm observations went from 7.19 to 1.89 ms. Only the period-history repository used SQLite in this measurement. The one-period median was 0.44 ms before and 0.46 ms after. Browser and human time are measured separately. The bounded-query regression is in `tests/unit/test_investment_process.py`.

Investment Process and prior-action suggestions match the Decision and Research
Subject together in the saved period snapshot before applying the 50-run limit.
An isolated Console replay recovered the original review and action behind 51
newer unrelated runs. Unreadable snapshots mark coverage partial while other
verifiable periods remain available. The read now selects review revisions visible
at the read cutoff before loading their bodies. This uses at most four SQLite
reads for 50 matching periods with healthy sources. An isolated replay with a
new revision one microsecond after the cutoff preserved the original review and
action in the API and browser.

### Journal note inbox reads

The Journal inbox first resolves the effective saved revisions. It then reads
interpretations and latest review versions in two batches keyed by those exact
revisions. The selected-note reader shares the same response formatter. The
inbox executes through the bounded synchronous-read worker.

On 28 saved notes in the local runtime, the full response matched before and
after the change. SQLite reads fell from 58 to 4. Across 16 warm runs per
version, median service and serialization time fell from 12.20 to 6.84 ms.
In six fresh Chromium contexts per version after warm-up, the median from
navigation to the first enabled **Start Continuous Review** button fell from
212 to 154 ms. The measured inbox fetch fell from 93 to 52 ms. Both browser
runs issued zero business writes. These timings cover the browser and local
backend. Owner task time is measured separately.

Journal Overview reads the same effective note order and change summaries, with
the full inbox payload loaded on entry to Notes. The 28-note restored ledger
returned the same displayed fields and complete Notes response across builds.
The Overview response fell from 389,581 to 34,288 uncompressed bytes and the
warm local proxy median across 16 reads per build fell from 10.05 to 4.83 ms.
At 390 px, six browser samples per build showed no repeatable change in the
time to the first note row. The displayed summaries and opened note text matched.

Thinking History locates its anchor through the same exact Moomoo revision
metadata read used by Investment Process. The note reader still loads the saved
body when opened. A fixed-cutoff comparison of all 160 saved revisions, including
each continuation page, produced identical results and cursors. The first page
used three SQLite SELECTs per anchor, down from four, with zero body SELECTs.
Across 2,240 warm reads per version the median service and serialization time
was approximately 0.81 → 0.70 ms. In six fresh 390 px Chromium contexts per
version, keyboard expansion to the first diary row measured 34.1 → 32.4 ms.
The browser ranges overlapped and the interaction made no business writes.

### Journal Execution reads

Opening **Execution** requests `scope=execution`. It loads the selected Subject and its
Decision choices, saved fills, account and instrument filters, annotations and open
review counts. Each Journal tab requests its own scope. Cycle reconstruction uses
the same ledger as the full Journal, including opening fills from before the
selected activity window. Journal scopes share execution
timestamps and filters. If the open-review count fails, Journal still offers the saved
fills for review and shows the queue total as unknown.

A same-machine comparison used 1,200 synthetic fills across two accounts and three
instruments, starting on August 1, 2026 with alternating buys and sells an hour apart.
The selected subset used August 15 through September 1 at 00:00 UTC inclusive. Each row
shows the full Journal read followed by the Execution read.

| Fixture scope | Returned fills | SQLite reads | Uncompressed response | Median local API time |
|---|---:|---:|---:|---:|
| All accounts and dates | 1,200 | 33 → 6 | 2,449,728 → 401,041 bytes | 96 → 14 ms |
| One account, instrument and date window | 68 | 45 → 15 | 538,064 → 27,457 bytes | 66 → 14 ms |

The saved activity ledger was read once per Execution request, down from four reads.
The fixture's fills, annotations, source coverage, Decision choices, selectors and
open review data matched. The full endpoint also returned the same complete payload
with a fixed clock and generated request identifiers excluded. In a local Chromium
walkthrough, the median from navigation to the first enabled **Review This Fill**
control was 261 → 154 ms across three fresh browser contexts after warm-up. Both builds
opened the same original fill after filtering. Owner reading and review time are
measured separately.

Execution reads the latest annotations for the displayed trade identities in batches.
Saving an annotation also looks up only the requested broker, account and transaction.
With 520 newer unrelated annotations and two visible fills, the previous Execution
read returned 500 annotations and omitted the visible fill's original link. The scoped
read returned that one link, and the same fills and selectors. Over 30 alternating
requests per build, the response fell from 248,767 to 5,713 bytes and local API
median from 17.32 to 12.25 ms. Chromium against the isolated API verified the exact
link and the independent fill with the same transaction number in another account.

The full Journal's activity and Trade Cycle sections now reuse one durable ledger
read. Cycle reconstruction still includes opening fills before the selected activity
window. If the global ledger read fails, the selected Cycle scope can still be read
independently. The separate Behavior and Performance projections retain their own
cutoffs and coverage rules.

On this host, a fixed-cutoff read of 900 saved activities returned identical
activity and Cycle payloads. SQLite reads for these sections fell from five to
four, with one ledger scan in place of two. In 21 warm samples per version, median
service and serialization time fell from 20.09 to 16.36 ms for the full scope
and from 10.76 to 9.38 ms with an account and date filter. The installed API
matched both payloads before and after restart. Six fresh Chromium contexts per
version showed a first visible Cycle median of 907 and 919 ms, respectively.
The browser check opened the saved activity path and made no business writes.

### Journal Behavior and Reviews reads

Behavior reads its summary, the Cycle cohort and the saved records used to open
samples. Reviews reads its queue, Period Review history, source context and the
same saved Cycle and Decision references used by the weekly review preview. Both
omit the Daily Equity and account-return projections. The weekly review preview
becomes available once the requested Reviews response is ready.

A fixed-clock replay of the same saved ledger compared the full response with
both scoped responses. Every retained field matched, apart from generated request
IDs. The full response also matched the previous build. Twelve warm reads per
scope were interleaved on the same host. Payload sizes are uncompressed.

| Query | Scope | SQLite reads | Response bytes | Median API time |
|---|---|---:|---:|---:|
| Global | Full | 77 | 1,624,469 | 146.35 ms |
| Global | Behavior | 18 | 906,727 | 42.59 ms |
| Global | Reviews | 52 | 916,643 | 52.13 ms |
| One Subject and date window | Full | 94 | 1,019,583 | 147.72 ms |
| One Subject and date window | Behavior | 31 | 319,249 | 38.45 ms |
| One Subject and date window | Reviews | 68 | 298,802 | 50.55 ms |

The installed Console was checked at 390 px before and after release. Over five
fresh browser contexts per tab after warm-up, the median to the visible Behavior
numerator was 1,039 → 440 ms, including selection of the review question. The
median to visible Reviews history and an enabled weekly preview was 1,006 → 489 ms.
Seven targeted browser checks covered scope changes, historical sources, weekly
review and draft restoration. These measurements cover rendering and interaction.

When Behavior or Cycles filters by Instrument, annotation reads use the exact
activities in the projected Cycles. A fixed-clock replay with 2,400 unrelated
revisions in the same account reduced the rows returned for the current query
from 2,404 to 4. The historical Behavior query went from 2,402 to 2 and retained
the version visible immediately before a one-microsecond revision boundary.
The complete projections matched. The unfiltered read retains one annotation
query. These counts describe isolated database reads.

Behavior summary also applies account and Instrument filters in the ledger
read before hydrating transactions. On a restored local ledger at a fixed
cutoff, the global, account, Instrument and combined summary payloads matched
before and after the change. Hydrated rows were 904 → 904, 904 → 450,
904 → 37 and 904 → 37 respectively. Eight warm direct service reads for the
Instrument scope had a median of 5.97 → 1.38 ms. The measurement excludes
the Journal aggregate, browser rendering and human interaction.

Clicking **Preview Weekly Review** requests only the canonical weekly windows.
On two copies restored from the same local ledger, the complete history returned
the same 15 saved runs and the windows matched. In 12 interleaved warm API
requests per version, the preview payload fell from 124,920 to 163 bytes and the
median from 4.17 to 0.51 ms. In six measured 390 px browser runs per version
after warm-up, the median from click to visible preview dialog was 98.49 →
88.15 ms. The preview sent zero writes. These figures cover opening the dialog.

The Journal ledger detail also applies account and Instrument filters before
hydrating transactions. A separate metadata read preserves all filter choices
at the requested cutoff. One scoped ledger read supplies visible activities
and opening fills for Cycle reconstruction. On the same restored local ledger,
the Instrument-filtered detail hydrated 37 of 904 rows, with an eight-read
warm median of 8.53 → 2.34 ms for the local ledger projection and serialization.
The global, account, Instrument and combined results and filter choices matched.

When the Journal Behavior tab's statistic and sample scopes share a cutoff and
the same account and Instrument filters, they read the same ledger rows. Cycle
coverage receipts still apply to the Cycle projection. A scoped test with 801
cycles verified one ledger read instead of two and matched the independent
Behavior summary. On the installed host, 15 warm requests per query at a fixed
cutoff had a median round trip of 288.60 → 222.87 ms for global Behavior and
109.74 → 103.60 ms with an Instrument filter. Statistics, Cycle details, and
activity payloads matched apart from generated request metadata.

### Journal Overview, Timeline and Cycles reads

Overview keeps the account return and research summary reads. Timeline keeps
Decisions, saved activity, annotations and order intents. Cycles keeps the complete
Cycle reconstruction, its source fills and the original adjustment workflow.
All three use the existing durable readers. The `full` response remains available.

On a fixed-clock replay of the same saved ledger, the full response matched the
previous build and the tab responses matched the fields they use. Timeline's
period activity matched separately from the earlier fills needed by Cycles. Twelve
warm reads per scope were interleaved on the same host.

| Query | Scope | SQLite reads | Uncompressed bytes | Median API time |
|---|---|---:|---:|---:|
| Global | Full | 77 | 1,624,469 | 146.44 ms |
| Global | Overview | 63 | 1,059,732 | 101.04 ms |
| Global | Timeline | 11 | 427,379 | 20.35 ms |
| Global | Cycles | 13 | 637,963 | 27.53 ms |
| One Subject and date window | Full | 94 | 1,019,583 | 137.46 ms |
| One Subject and date window | Overview | 79 | 457,799 | 97.22 ms |
| One Subject and date window | Timeline | 24 | 55,513 | 18.86 ms |
| One Subject and date window | Cycles | 25 | 37,530 | 18.95 ms |

On the installed Console at 390 px, five fresh contexts per tab after warm-up
gave median times of 1,025 → 904 ms to Overview's returns link, 1,052 → 258 ms
to the first Timeline entry, and 1,137 → 382 ms to the first Cycle's activity
path after selecting it. Eight browser checks included same-ID activity in two
accounts, note-to-Cycle retry, exact Cycle adjustment and draft recovery.

Overview, Cycles, Behavior and Reviews request `cycle_view=effective`. This
keeps the effective Cycles, saved adjustments, source fills and coverage.
The default Console response still includes the algorithm-only Cycles and the
adjustment impact details. MCP callers use their existing read contract.

Thirteen interleaved warm reads per variant used a fixed cutoff on the same
restored ledger with 908 activities and 138 Cycles. The remaining response
fields matched across these four tabs for both global and single-Subject reads,
excluding per-request IDs.

| Global tab | Uncompressed bytes, before → after | Median API time, before → after |
|---|---:|---:|
| Overview | 1,074,042 → 959,636 | 154.02 → 135.61 ms |
| Cycles | 642,860 → 528,454 | 35.57 → 32.26 ms |
| Behavior | 912,632 → 798,226 | 45.13 → 43.43 ms |
| Reviews | 937,228 → 822,822 | 72.47 → 71.45 ms |

Seven fresh 390 px browser contexts per build reached the same saved Cycle
activity path at a median of 211 ms on each build.

Home and Journal omit the unused recent Review Item list. Behavior Action
History reads a saved item by its original reference when opened. On two
restorations with the same clock, eight interleaved warm reads per version
matched the remaining data and audit state. Uncompressed Home responses fell
from 460,721 to 421,108 bytes, and global Journal Reviews from 823,844 to
807,911 bytes. Median API times were 102.46 → 103.26 ms for Home and
55.58 → 55.49 ms for Reviews. The resolved queue and exact source reader
returned identical payloads. The installed and rollback Web builds both
opened the original reference in a scoped Reviews view using the updated API.

### Investment Process review reads

Investment Process reads the review run's identity, period, generation time,
status and saved plan snapshot reference. It uses the snapshot to verify the
Decision relationship and reads the latest review revisions in a batch. The full
Trade Retro report still loads its saved narrative and findings when opened.

Prior-action suggestions apply the recording cutoff before choosing the most
recent Decisions for the selected Subject and Instrument. The read compares
timezone-aware instants at microsecond precision before applying its limit.
The note, Instrument and follow-up Decision readers stream timestamp metadata
and retain only the highest-ranked entries needed for the requested page.
On one 5,001-row synthetic ledger, the three reads returned identical records
and ordering, including equal instants expressed with different UTC offsets.
Across 21 warm iterations per version, the median for the three reads was
24.67 ms before and 23.32 ms after, at six SQL queries in both versions.
Peak traced Python allocation for one three-read iteration fell from
2,644,102 to 207,965 bytes.

Historical execution association reads stream annotation revisions and retain
the newest visible version per exact broker, account and transaction.
On a synthetic ledger with 100 transactions and 6,000 revisions, the Decision,
exact-activity and latest-annotation reads returned identical values and order.
The fixture includes links withdrawn at the cutoff and restored one microsecond
later. Across 11 warm iterations per version, the median for all three reads
fell from 106.91 to 82.10 ms. Peak traced Python allocation fell from 16.95 to
1.71 MB. Both versions used three SQL queries.

In 51 interleaved warm samples per version on this host, the same backup's 14 run
headers matched field for field. The query stopped fetching 98,374 bytes of report
content, and median repository time went from 0.586 to 0.143 ms. A separate
fixed-clock service fixture with 50 linked runs returned identical details and
coverage, with a median including serialization of 1.890 to 1.497 ms. The installed
API returned the same saved note detail after restart, excluding the response
generation timestamp. The live database had no confirmed Decisions at the check.

A follow-up used the same production Console build and the saved before/after
backend sources on loopback. Both versions read one disposable database with a
synthetic note, one linked Decision, 50 period runs and four review revisions per
run. Each generated report held a 7 KB synthetic summary, close to the observed
average above. Across 61 interleaved warm reads per version, median API response
and JSON parsing time fell from 3.52 to 3.20 ms. Across 12 fresh Chromium contexts
per version after warm-up, the median from **View Investment Process** activation
to the next animation frame after all 50 review rows entered the DOM was 347.4
and 348.0 ms. This browser measurement showed no improvement.

Browser resource timing put the first session request about 309 ms after
activation even though the reader script finished downloading after about 2 ms.
The entry now opens the lazy reader in a React transition within an existing
Suspense boundary. It shows loading feedback and allows a keyboard user to cancel
without starting the read. With the same backend, database and sampling method,
the browser median fell from 347.2 to 58.0 ms. The reader script and process
request still loaded only after activation.

The API payloads matched apart from the response generation time. All 50 rendered
rows matched, including the latest accepted review and its action item. Both
versions rejected requests without the session token or with an untrusted origin,
returned `Cache-Control: no-store` on allowed reads, and retained access to the
saved full report and older review revisions. The disposable database's logical
checksum was unchanged. Owner review time still needs separate measurement.

### Ordered position preview calculation

The staged position preview validates each stage and assesses the original
account once. Later stages calculate from the preceding hypothetical position
and balance. A same-process comparison alternated the two implementations over
20 batches of 300 calculations each, after one warm-up batch. Median time per
three-stage calculation fell from 42.71 to 24.17 microseconds. Single-stage
medians were 15.43 and 15.65 microseconds. These figures measure domain calculation
only. The 36 comparison cases matched the original results or validation errors.
The candidate API also matched all nine responses for one saved note and three
historical account snapshots from a verified restore. All 110 tables matched
after the reads.

### Portfolio tab reads

Holdings loads saved accounts and exposure. Activity loads saved accounts, activity,
cycles, and coverage. Risk loads saved accounts, policy, and checks. Performance
uses the existing returns read. The unscoped Console endpoint continues to return
all sections. Each scoped result uses the same durable capability calls as the full
read and preserves their individual error envelopes.

On this host, the same runtime database copy and fixed cutoff returned identical
section payloads across 21 warm requests per scope, excluding generated request
IDs. Full Portfolio used 43 SQLite reads and 929,210 bytes. Holdings used 13 reads
and 9,655 bytes, Activity 9 reads and 503,571 bytes, and Risk 8 reads and 19,745 bytes.
Median local API times were 85.95 ms for Full, 5.86 ms for Holdings, 24.21 ms for
Activity, and 5.34 ms for Risk. Across six fresh Chromium contexts per installed
version, median navigation to visible Holdings was 683 → 127 ms. Switching across
Holdings, Activity, Risk, and Performance requested each section in turn. The
browser walkthrough made no business writes.

Exposure and addition simulation reuse the loaded account snapshots for source
receipts. With one recovered ledger and a fixed clock, the default, single-account
and mixed-account responses matched before and after. The default exposure used
4 SELECTs instead of 10. Default addition simulation used 3 instead of 9. Across
90 warm measurements per version and operation, default exposure service and
serialization time fell from about 2.66 to 1.94 ms. In six fresh 390 px Chromium
contexts per version, time to visible exposure was 102.7 → 101.0 ms. The browser
ranges overlapped.

When the Portfolio response includes a successful positions read, exposure and
risk checks use the exact snapshot IDs in that response. In the recovered
ledger, a snapshot inserted after positions caused the previous Holdings, Risk
and full routes to mix account versions. The current routes retained the
original IDs and order. Reading three selected snapshots used two SELECTs,
down from six, and preserved the first missing snapshot error.

Combined budget, reference-budget and held-portfolio risk reads load the selected
saved account snapshots and positions in batches. Each snapshot is still checked
against its requested provider, environment and account before use. The results
retain the requested order and the exact saved versions.

On one read-only copy of the runtime database, with a fixed clock and 15 warm
runs per case, the three two-account combinations and the three-account combination
returned identical results with and without a hypothetical buy. Snapshot and
position SELECTs fell from 4 to 2 for two accounts and from 6 to 2 for three. In
the three-account case without a buy, the local service median was 0.96 → 0.58 ms.
The latest-account context remained at three SELECTs. After the API restart, the
installed Console returned equivalent budget and opportunity previews apart from
request-time fields. The database backup passed restore and integrity checks.

## Agent execution ownership

`AgentModelExecution` handles streaming response assembly and completion fallback
through explicit event and cancellation callbacks, without repositories or pending
actions. The runtime retains routing/retry decisions, conversation locks, final
assistant append and terminal turn transition. Partial visible output keeps its
retry barrier; Research budget accounting and cancellation remain shared.

## Reproducible measurement

Run from a development checkout:

```sh
uv run python scripts/benchmark_review_queries.py --output /tmp/tp-review-benchmark.json
```

The runner creates and removes its own SQLite databases. It never loads owner
configuration, contacts providers/models or reads private notes/accounts. Fixtures
contain 10, 100 and 200 active theme Subjects, each with one valid proposed candidate
and no Theses. Before timing, the runner requires equal results from the former
subject-list + full-state query path and the new aggregate path on the same database.

The JSON contains environment, warmups, elapsed samples, p50, nearest-rank p95,
SELECT counts and a separately instrumented Python allocation peak. This measures
the pending-research summary, not page rendering, HTTP/provider latency, resident
memory or cold-disk performance. The baseline retains its 200-Subject cap for fair
comparison; integration tests separately cover larger populations and counts.

The deterministic regression budget is one SELECT regardless of Subject count.
The per-Subject baseline needs at least `1 + 5 × Subjects` SELECTs; expanding
full-state records (including impact links) or adding Theses can require more. The
runner records actual counts for the checked-out version. Timing varies with
machine load and storage. CI should check result equality, query budgets and
read-only behavior instead of imposing a
machine-specific millisecond threshold. Generated receipts stay outside Git.

## Research workflow quality and request latency

### Review completion and authority

One user journey can contain several independent business operations. The host
must show each confirmed result and any unfinished step, without describing the
journey as one cross-service transaction. Opening a page, preparing references,
expanding a source or reading a receipt never grants authority.

| Stage | Durable authority | Completion and recovery |
|---|---|---|
| Source preparation | Existing immutable source revision and read context | Source/model gaps stay visible; no confirmed change |
| Independent or Quick Decision | Exact user confirmation, version/fingerprint, idempotency key | Recorded Decision; source reviews keep separate status |
| Observation disposition | Exact source-review transition and linked Decision | Only that revision is adopted/deferred/NO_ACTION |
| Research mutation | Candidate reviewer/version/idempotency gates | That Candidate's change; no implied Plan/Monitor transition |
| Queue materialization | Explicit local refresh command | Per-source coverage and partial progress; no Provider/model work |
| Broker operation | Exact unexpired preview and its own submit/cancel authorization | Known result or UNKNOWN; no automatic replay |

Quick Review persists the reference manifest as a linked Journal NOTE tagged
`review_materials_v1`, in the Decision's existing research UoW. It contains IDs,
versions, preparation time and coverage rather than note text, account amounts or
model output. It records prepared context, not a claim that every source was read.
Several consulted account snapshots retain separate references. Historical material
receipts that do not exist remain unavailable, not reconstructed from current data.

The recovery read returns the original saved manifest and Decision. The browser
checks an unresolved saved request before preparing another context, retains the
original key, and submits only on explicit retry. A receipt read failure cannot
invalidate or repeat a successful write. Bounded pending counts describe preparation
time, not the current queue. Source-specific disposition and later steps remain
independent, visible operations.

Focused acceptance covers source identity/attribution, model-unavailable manual
reading, SUMMARY_ONLY exclusion, stale versions, multi-account references, material
rollback, response loss, restart, unresolved-request recovery and partial-source
queue closure. Job tests separately inject heartbeat/finish failure and cancellation.
These scenarios validate workflow behavior; they do not measure investment quality.

```sh
uv run python scripts/evaluate_research_workflow.py --output /tmp/research-workflow.json --repeats 15
uv run python scripts/evaluate_research_workflow.py --output /tmp/research-workflow-next.json --repeats 15 --baseline /tmp/research-workflow.json
```

This runner uses migrated disposable SQLite databases and synthetic Research
Subjects with 1, 10 and 100 source records. It measures the actual Console
evidence-links ASGI route through the application service and repositories to JSON,
including SQL SELECT and mutation counts. Setup, TCP/network transport, browser
rendering, real providers and model latency are outside this timing boundary.
Returned facts and stable response content are checked before interpreting latency;
warmup count, raw samples, p50/p95, environment and source fingerprints accompany
the receipt. Compare only compatible fixture/environment/boundary receipts; a
changed response is not a like-for-like performance improvement.

The same receipt runs the existing scripted Agent runtime and field-evidence
catalogs. Citation false acceptance, valid-field false rejection and surfaced
missing-source cases carry explicit denominators. Action-gate assertion failures
are distinct from observed unauthorized execution signals. These deterministic
cases measure host enforcement, not real-model research accuracy, forecast skill
or investment performance. No owner configuration, real notes, accounts, broker
refresh or model call is used. A failed quality gate or incompatible baseline
returns a nonzero exit code. Timing ratios are observations rather than portable
machine-independent service-level guarantees.

## Verification scope

Focused contracts cover complete counts, archived/resolved exclusions, partial
source visibility, duplicate suppression, passive HTTP reads, exact refresh
confirmation, streaming fallback/cancellation and composition identity. The browser
test verifies load/reload produces no write and an explicit queue update produces
one command. Broader backend checks follow the root agent guide; packaging,
security and coverage remain CI/release gates.


## Workflow acceptance scope

The synthetic workflow evaluator reports automated runtime facts, action gates,
recovery, field-binding gaps and read-only query measurements separately. The
disposable workload database upgrades to the current checkout's migration head,
which is recorded in the report and checked when comparing timing baselines. The
versioned `evals/workflow-semantic-holdout.v1.json` reserves five synthetic cases for
independent review of period, scope/currency, causality, counterevidence and missing
information. Its checksum is pinned by the evaluator test and included in source
fingerprints. Do not revise the corpus to accommodate a failed answer; a deliberate
corpus change needs a new version and a new comparison baseline. It is evaluation
material, never a runtime prompt or a product training example.

The evaluator reports automated synthetic gates in `passed` and their scope in `passed_scope`. It records independent human verdicts for specific answers in `semantic_acceptance`. Each dimension retains the full planned denominator. Use an owner-only directory outside the checkout for the following files. Substitute the actual model identifier and a distinct run identifier.

```sh
uv run python scripts/evaluate_research_workflow.py --prepare-semantic-answers "$review_dir/answers.json" --model "$model_id" --run-id "$run_id"
uv run python scripts/evaluate_research_workflow.py --semantic-answers "$review_dir/answers.json" --prepare-semantic-review "$review_dir/review.json"
uv run python scripts/evaluate_research_workflow.py --semantic-answers "$review_dir/answers.json" --semantic-review "$review_dir/review.json" --output "$review_dir/report.json" --repeats 3
```

For authorized capture in the isolated Copilot Research runtime, see the [operator steps](../operations/local-console-and-maintenance.md#copilot-真实模型验收显式执行). The capture produces an answer file directly. The review-form and report commands above accept that file.

The first command creates five frozen prompts. For each authorized model response, set the case status to `ANSWERED` and copy its exact answer into `answer`. Leave unattempted cases `PENDING` and mark failed attempts `UNAVAILABLE`. The second command creates a separate review form with the original criteria and per-answer digests. An independent human reviewer compares each answer with its prompt and criteria, records `PASS` or `FAIL` on each reviewed check, enters a reviewer identifier and sets `independent_human_review` to true. An owner may explicitly delegate judgment to an independent AI reviewer. Such a
review records `reviewer_kind="AI"`, the exact `owner_authorization`, an identified
reviewer, and `independent_human_review=false`. Reports distinguish this from human
validation; delegation does not relax any criterion, answer digest or failure gate.
Both preparation commands create new files and preserve existing reviews. They make no model calls.

New review forms bind the full captured answer set, including protocol flags,
returned model identifiers, and call counts. If capture changes, prepare a new
form before recording verdicts. The report labels this binding `FULL_CAPTURE`.
Archived forms still read with their original verdicts and digests and report
`ANSWER_TEXT_ONLY` for their original binding.

The owner delegated the five-answer review to Codex on 2026-11-10. The earlier
`opencode_go/gpt-6-luna@high` run failed the explicit follow-up requirement. After
clarifying actionable gap follow-up and the existing block-level field-rendering
protocol, a separate complete run returned five answers with no protocol flags;
all thirteen criteria passed owner-delegated AI review. Earlier failed runs remain
in the operator's evidence files and are not combined with the successful run.
This reused suite is now a known regression, not an unseen holdout or human validation.
The result does not establish a general model ranking or investment accuracy.

The 0077 rerun passed 15 scripted runtime and 40 field cases. The saved complete
answer set still passed its delegated review. The earlier set remained incomplete,
with four reviewed answers and one protocol-flagged attempt. The two runs returned
the same synthetic workload data and recorded zero SQL writes during the reads.

The November 14 rerun checked all three saved answer sets against the current
runner. The five-answer delegated review still passed. An earlier five-answer
set retained its critical failure for insufficient-information follow-up, and
a separate four-answer set retained one protocol flag and an unset quality
verdict. Each run passed 15 scripted runtime cases and 40 field cases. All
three workload sizes returned identical result digests across runs and recorded
zero SQL writes during the reads.

`case_statuses` shows each frozen case's answer status, protocol flag and semantic
verdict without including the prompt or answer. In the earlier incomplete run,
the period case had a protocol flag and no answer to review. The separate
semantic failure had an answer without a protocol flag and failed the
insufficient-information follow-up criterion. A semantic verdict applies to the
answer; the full run still requires the separate protocol gate.

The report rejects changed prompts, altered answers, mismatched run identities and substituted criteria. It separates missing answers, unavailable attempts and pending reviews. An observed critical failure fails the identified run. A positive verdict requires all five answers and every critical check. The aggregate report contains counts and digests; the answer text stays in the operator's files. Human active-task time remains unmeasured.

If all five answers have semantic verdicts but the run carries a protocol
error, the report retains those verdicts and returns
`PROTOCOL_FAILURE_RECORDED` with model acceptance unset.

Console regression covers follow-up navigation, source/version failures, explicit
review saves and independent order-preview drafts; backend transport/authorization
checks retain the shared exact schemas and pending-action gates.

The owner's task feedback identifies verification as the main friction: checking
both the interpretation of a trade rationale and the relationship between saved
trades and Thesis requires repeated navigation. On 2026-11-10 the owner reported approximately five minutes to create one Thesis
in the updated Console. This is one self-reported task duration, not a timed
observation or a quantified speedup. The start/end boundary, typing versus thinking
time, navigation count, mis-selection and interruption recovery were not recorded.
It does not measure the complete note → decision → fills → retrospective workflow;
retain the separate estimates and acceptance tasks below.

The owner requested a planning estimate for checking one note, its reviewed
Decision and original Plan, three linked fills, and one period review. Starting
with the relevant Research Subject already selected, the separate Notes,
Execution and Reviews paths take an estimated 6–9 locating actions and 2–3
tab changes. Allowing 15–30 seconds for each of four groups of material and
2–4 seconds per locating action gives 72–156 seconds (about 1–3 minutes).
This is an estimate for a familiar user and available sources. The synthetic
Investment Process walkthrough opens the detail, expands the historical Plan
and reads the original note in three actions on one page. A task with missing
links, an additional account page, or a new formal decision needs separate
measurement. Actual owner reading time has not been measured.

For planning the whole journey, assume a familiar, signed-in owner, one selected
Subject, an existing plan, a short note, and fills already available when reviewed.
Allow 1–3 minutes to check the note against the prior judgment, 1–2 to review the
decision and plan, 1–3 to match the fills to the intended plan version, and 2–4
to review the result and write one takeaway. That gives **5–12 active minutes**
across Notes, Plan, Execution and Reviews, with **3–5 Console section changes**
if a lookup or return visit is needed. Broker interaction, waiting for fills,
settlement and the holding period are outside this estimate. The four allowances
include reading and judgment. The 1–3 minute locating benchmark above overlaps
them and should not be added. The expected friction is proving which plan version
the fills belong to, especially when one intention has several fills.

For a formal **NO_ACTION** on an open full note with its Subject already selected,
the manual-review walkthrough uses three actions on the same tab: open the
review, enter the reason, confirm. Budget 15–30 seconds to reread the note,
20–45 to formulate a short reason and 6–12 for the controls, about **40–90
seconds** in total. Simply reading the note and stopping requires no formal
record. Neither estimate is an owner timing or a measured saving.

In Journal → Notes, **Check Interpretation, Thesis and Trades** now brings the
exact revision's interpreted viewpoints and cited passages alongside the selected
Research Subject's current Thesis revisions and paged saved account facts. The
comparison loads on demand and uses existing durable reads. Missing/ambiguous
citations, author mismatches, unavailable current revisions and failed account
pages remain visible gaps. Multiple matching Subjects require an explicit choice.
Broker/account identity, currencies, source times and coverage remain separate.
The comparison does not infer a historical trade-to-Thesis link from an Instrument
match, grade the meaning of a citation, or perform any confirmation.

The focused browser baseline can be repeated against an isolated production build:

```sh
cd console
CONSOLE_BUILD_DIR=.next-workflow-check npm run build
CONSOLE_BUILD_DIR=.next-workflow-check npx playwright test e2e/note-verification.spec.ts e2e/manual-observation-review.spec.ts e2e/note-desk.spec.ts
```

Two tests attach `workflow-acceptance` JSON: opening the combined comparison and
paging account facts, and recording an independently reviewed Decision without
discussion or model preparation. Receipts identify the synthetic mocked-API
boundary, elapsed browser-script time, relevant read/write counts and explicitly
unknown human active time/semantic acceptance. Account identity, selection races,
failed-page recovery, source scope and the existing exact confirmation are asserted;
API/database latency is outside these mocked-browser timings.

Track four separate owner workflows. They cover reading a note and stopping, checking its
fills or holdings on demand, saving and reopening an explicitly requested discussion,
and reviewing a formal Decision directly from the note. For the two reading paths,
record where the owner found the evidence. For a saved discussion, verify that the
owner can reopen the intended entry after leaving the page. A direct Decision
requires the owner's normal explicit confirmation. Run each task when it arises.
For each, record active time, extra page switches, any misunderstood author, date or
relationship, and any recovery trouble. A task the owner hasn't performed stays
pending. Keep only aggregate feedback and timings in the report.

For the next real task, record the workflow, its start and finish milestones,
active minutes, section changes, corrections for the wrong source or account,
and whether an actual interruption resumed at the exact version. Mark an
unobserved value unknown. For a Thesis task, use opening the saved note or
starting the editor as the recorded start and receipt of the confirmed revision
as the finish. Record waiting separately. A saved proposal and confirmation
provide their elapsed interval only. The one observed owner-authored Console
receipt covers about 40.6 seconds between those entries. Read and drafting times
remain unknown.

The installed Console read-only browser check reopened the same saved full note
at 1440 × 900 and 390 × 844. The first attributed source paragraph moved from
728 and 1,027 CSS pixels below the note header to 98 at both sizes. The original
attributed text matched across builds. Each run made four local GET requests and
no write or model request. This measures source placement for one saved note.

The Home and Journal account readers retain the last verified page when a later
page fails. Retry uses the same cursor. On the installed Console at 390 px, a
read-only browser check used one saved full note and intercepted the second
account-page request with a failure. Keyboard retry displayed the next six rows.
Both pages contained six rows and matched the prior build. The check sent no
write requests and measured recovery, with human active time still pending.

## Note-led default loading

The default workspace excludes the Copilot client bundle until explicitly opened.
After mounting, collapsing retains the rail's draft/turn recovery state. Prepared
Question Research uses a readiness handshake before its existing gated handoff.
Technical adapters preserve their ports while deferring numerical imports until use.
No optional dependency or shared model provider has been removed.

Frontend resource measurement intercepts all API requests with synthetic responses;
no owner notes, account data or model calls participate. Record the viewport, build
fingerprints, encoded resource bytes and API reads. Isolated import or default-page
measurements do not establish whole-application startup, steady-state RSS or human
task-time improvements.

Note account reads filter exact instruments and conservative option-symbol candidates
before hydration. Legacy timezone-offset rows are compared as aware datetimes.
Candidate ledger rows are streamed as Core mappings in batches of 128; a bounded newest-set heap
retains at most the requested limit (1,001 for the note context overflow probe).
Aware Python datetimes preserve legacy offsets and microsecond distinctions; a
lexicographic ISO-string or SQLite julianday ordering is not an equivalent replacement.
This reduces Python allocations, not the number of candidate rows scanned by the DB.

Reproduce the synthetic repository benchmark without owner settings or providers:

```sh
uv run python scripts/benchmark_note_context.py --rows 20000 --repeats 3 --output /tmp/note-ledger.json
```

The benchmark first requires equality of the entire returned ordered tuple against
the original materialized algorithm. Measure warm-read time and Python allocations
separately; neither measures whole-process RSS, cold startup or DB scan complexity.
Regression tests bound retained ORM rows and cover sub-millisecond order, mixed
UTC offsets, tied IDs across accounts, future exclusions and pagination. Cursor fingerprints
reject changed snapshots/backfills rather than silently shifting pages.

The Core stream creates no ORM instance per candidate while retaining
domain validation for every matching row, including corrupt future candidates.
It does not reduce the number of candidate rows scanned or weaken error semantics.

Migration `0074_account_transaction_instrument_index` adds the Instrument index
and replaces the conservative option `LIKE` prefix with an indexable binary range.
Exact Instrument/Master matches and Python option-relation validation remain in place.
This excludes unrelated ledger rows before hydration; every related candidate still
undergoes domain validation before time filtering, including corrupt past/future rows.
The benchmark now retains the all-related case and adds a mixed ledger, checking the
full ordered tuple and first/continuation page payloads against the prior stream.
Check that query plans use indexed searches for the mixed ledger; same-Instrument
validation cost and actual owner task-time remain separate limits.

Activity rows reuse successful syntax validation of short Instrument identifiers
through a bounded process-local cache. Every row still validates its own amount,
provider, account, timestamps and other facts. In 14 alternating warm reads per
version on the same 20,000-row fixtures, the all-related account page median went
from 109.9 to 100.7 ms. The mixed ledger median was 2.7 and 2.6 ms. The complete
first and continuation pages matched the preceding implementation in both fixtures.
Verify upgrade/downgrade/re-upgrade on disposable data; installing the index
on an owner runtime requires its separate migration authorization.


## Default MCP startup resources

US/Korean exchange calendars build their existing schedules only on the first
session query. Yahoo SDK imports occur on an explicit Yahoo operation, with the
same rate-limit, missing-ticker and timeout mapping. Disabled tracing loads neither
the OpenTelemetry SDK nor its HTTP exporter; enabled tracing keeps the existing
process-wide provider and redaction rules. Yahoo/exchange calendars, TA-Lib and the
tracing SDK/exporter are capability extras; source development and `all` retain them.
Missing exchange calendars fail explicitly before scheduler account/quote/order work.

```sh
uv run python scripts/benchmark_mcp_startup.py --repeats 3 --output /tmp/mcp-startup.json
```

The runner starts three fresh processes with an allowlisted environment, no owner
configuration, an empty in-memory SQLite database, disabled optional resources and
network connections blocked. It measures application imports, test-mode composition
and FastMCP tool listing independently; it excludes host handshake, populated DB
queries, cold-disk performance and steady-state resident memory. Peak RSS is the
whole sample process high-water mark, with platform-specific units normalized to
bytes. All samples must retain the same public tool names.

Dependency-blocked regressions also exercise synthetic migrated-database note and
saved-account reads with zero business SQL mutations and no network connection.
This verifies default resource independence, not market calculations without extras.

Use `--mode stdio` to measure initialize/list_tools through the production entrypoint
in a synthetic runtime. Timing excludes the client SDK import; peak RSS belongs to
the server child. Idle RSS is sampled separately with `ps` after listing; restricted
hosts report null rather than substituting peak RSS. Empty test-mode SQLite excludes
populated production reads, business-loaded memory and user task time. Re-run the
benchmark for current measurements.

## Installation compatibility profiles

| Profile | Available capability | Absent extra behavior |
|---|---|---|
| Base wheel | Notes, durable account/portfolio reads and discovery | Explicit absent Yahoo/calendar/technical operation returns `PROVIDER_NOT_CONFIGURED` with its extra guidance |
| `market-data` | Yahoo SDK and exact US/Korean exchange sessions | Required by the market/scheduler paths using these sources; missing calendars never become guessed hours |
| `technical` | TA-Lib calculations | Does not implicitly install PNG plotting or a tracing exporter |
| `chart` | TA-Lib plus PNG rendering | Includes both numerical and matplotlib requirements |
| `tracing` | Explicitly enabled OpenTelemetry SDK and HTTP exporter | Enabled tracing without this extra fails before publishing process-wide state; disabled tracing stays a no-op |
| `all` / source `uv sync` | Existing full capability set, including technical/tracing | Existing daily paths and scheduler dependencies remain available |

The wheel probe checks an actual isolated base installation outside the repository,
including disposable migration initialization, packaged configuration, health and all
nine MCP tools. It also asserts NumPy/Pandas, Yahoo SDK, exchange calendars, TA-Lib
and tracing SDK/exporter are physically absent
and blocks network connections during the application probe. `--offline` uses only
cached uv packages and has no network fallback:

```sh
uv run python scripts/smoke_isolated_wheel.py --offline
```

Dependency-blocked unit tests cover Yahoo, calendar, technical and chart errors,
unrelated import bugs, explicit tracing failure and retry after dependencies become
available. Root package
metadata consistency is checked by `uv lock --check --offline`. Minimal installed
users needing technical operations must add `technical` or `chart` plus
`market-data` for sources/calendar-backed bar reads;
market/scheduler users must retain `market-data` or `all`, and users with enabled tracing
must add `tracing` before upgrading. Verification uses disposable environments, without synchronizing or
restarting an installed owner environment.

## Synthetic note workload

```sh
uv run python scripts/benchmark_note_workload.py --notes 200 --transactions 20000 --repeats 3 --output /tmp/note-workload.json
```

This runner seeds two revisions per note, one saved empty account and the stated
number of same-Instrument transactions in a temporary current ORM schema. Fresh
application processes use an allowlisted environment and blocked networking.
Fixture writes are excluded from read timings and SQL counts; memory includes
imports and fixture preparation. Latest revisions and the displayed rows' predecessors
are read in batches. A nonempty inbox now uses four SELECTs at 1, 30 and 100 displayed
rows: identities, latest revisions, predecessors and linked discussions. The single-note
predecessor API remains unchanged for sync and review workflows. No cache or new
persisted state is introduced.

Predecessors are selected independently below each note's exact version, including
nonconsecutive versions. An absent predecessor and an unreadable persisted predecessor
remain distinct; a corrupt row does not hide healthy notes or fall back to an older
version. A failed batch retains unavailable-content status. Identity-first bounds,
aware-time order, future exclusions and discussion coverage remain unchanged.

Regression checks compare the complete returned payload and require zero business
writes. Account pages contain at most six rows and retain the 1,000-row history
limit and explicit gap. Record timings and business-loaded memory against the
current source and fixture; old measurements do not cover later query changes.
The runner excludes UI interaction, model discussion, save and real human task
time, which require separate experience acceptance.

The Console now uses a separate archive browse projection: a lightweight metadata
index (latest title, Instrument, aware observation time and revision ID) followed by
one page of full revisions and batched predecessors. It has no 500-note archive cap;
MCP's compatibility inbox and its bounds are unchanged. Sorting/filtering the index
is linear in saved identities, while body hydration is bounded by the page size.
Search terms use a read-only POST body and are not persisted in URLs/browser storage.
Discussion history is deferred until expanded, with no portfolio read for that request.

The Note Desk and Journal comparison share a Console account read that returns only
the exact note and Instrument identifiers and the requested account page. It reuses
the existing ledger, coverage and cursor calculation. At 200 synthetic notes and
20,000 saved transactions, the first account page dropped from 8 to 7 SELECTs and
from 4,117 to 3,326 response bytes. The full account page, including coverage and
cursor, matched the previous projection in all three same-machine samples. Both
paths took about 105 ms at the median. Profiling puts most of the time in validating
ledger candidates. Browser acceptance checks the original text and both account
pages independently. The measurement does not cover real task time.

Transaction reads preserve full candidate validation, including corrupt future
records outside the selected page. Reducing hydration or copies must retain this
validation and the exact cursor fingerprint. Synthetic service timings do not
establish an end-to-end UI speedup.

## Note-home read scope and duplicate-view retirement

`GET /api/overview?scope=notes` reads unresolved Agent/Broker sources directly,
plus existing durable health, Monitor dashboard/runs and notification status.
It does not scan Agenda, Scorecard, Retro, research candidates, due questions,
Observation/Decision reviews, materialized queue history/metrics, backup inventory
or post-market status. These remain available from the unchanged full Overview
read after explicitly opening background details or selecting a review tab.
Coverage names only the operational sources actually read; failed and exactly
bounded reads are unavailable/partial, never a claim that the archive is clear.
No GET reconciles queue state or retries an order.

The home page's duplicate Catalyst Pulse, Monitor posture/run history, Post-Market
Run and Local Runtime cards are removed. Agenda owns calendar details, Monitors
owns rule/run history, and System owns post-market and maintenance receipts; home
keeps links, risk exceptions, live pending-action recovery and optional review/data
quality details. Existing APIs, route URLs and stored history remain compatible;
no data migration or compatibility deadline is needed. Reverting this presentation
and scope selection restores the prior views without restoring data.

Focused synthetic checks assert skipped service calls, zero writes, visible
partial/failing sources and explicit access to the full workflow. They do not
measure human task time or imply a latency improvement.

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

## Ledger and Research library reads

Scope the read before applying pagination. Match a transaction by provider, account
and transaction ID. Cycle grouping and re-entry also require the same Instrument
and currency. Keep opening fills from before the display window. Coverage is
independent for each provider/account pair. Preserve precision and UTC offsets
when comparing timestamps, especially near a change of version.

| Reader | Working set and checks |
|---|---|
| Research | Load the Subject list first and full state on selection. Share Evidence Links between Evidence and Thesis. Load Plan dependencies for the selected version. Discard late responses after a Subject switch |
| Health | Batch Thesis and current Plan reads per 200 Subjects. Fall back in original order on a damaged batch so earlier results stay visible |
| Execution | Read the saved ledger once and batch annotations for displayed fills. A failed review-count query leaves the count unknown and the fills readable |
| Behavior and Cycles | Apply the account, Instrument and cutoff to both the cohort and its samples. Preserve effective overrides and keep the full original ledger available for reconstructing lots |
| Reviews | Select the matching pre-period snapshot before looking up human reviews. The weekly preview reads only the canonical windows |
| Holdings and Risk | Bind exposure, risk and simulations to the same snapshot IDs as positions. Check each requested account, provider and environment. Preserve input order and missing-snapshot failures |
| Performance | Reuse the ledger for cash flows and cycle reconstruction. Verify cash evidence against saved valuations and receipt coverage. Keep transfer-free windows on the shared time-weighted return calculation |

### Investment Process review reads

Filter the source, Decision, Plan, annotation and review versions before applying
limits. For each fill, select its newest link visible at the cutoff, including a
withdrawal. Newer unrelated reviews must never displace a matching period.
A damaged batch can fall back to individual reads to preserve unrelated results.
Keep a missing record distinct from an unreadable version.

### Ordered position preview calculation

Validate each stage and assess the original account once. Later stages start
from the preceding hypothetical position and balance. Recheck unknown order
quantities, fees, currency mismatches and incomplete positions when changing
this calculation.

### Activity review

`ActivityReviewService` reconstructs history through the requested New York
date before selecting the reporting and comparison windows. Both windows and
closed cycles share one receipt read, including earlier openings. Cycle checks
include the instrument's events and unassigned events in the same broker account.
The first fill's broker, account and transaction ID anchor each operation.

For an unchanged committed generation, `ActivityHistory` can advance a time
cutoff by reading just the new interval. A write forces a fresh ledger read.
Cycle calculation can reuse the prior open inventory only after verifying an
exact ordered prefix. Backfills, corrections and changed ordering invalidate
that prefix. Note identity lookups are batched and book valuations are scoped
to one review.

Console requests the summary and 12 active groups first. A cold request still
computes the reporting window. Cash, timeline and cross-page position lookups
use the same report digest, without sending every operation key on page one.
One report of up to 16,000,000 serialized bytes is eligible for 60 seconds of
reuse when the service, window and committed generation still match. Explicit
first-page reads rebuild the report. A changed digest returns HTTP 409.

Journal history reads only reason metadata. Opening an exact version retrieves
its private text separately. Scheduled digests select fields explicitly and
omit private prose and exact fill keys.

`ActivityPages` can reuse one report of up to 12,000 operations for 60 seconds
on a continuation with the same scope, page version, local day and SQLite
generation. A different connection or a changed generation requires another
read. The cursor binds to the report contents and scope. A changed report
rejects the cursor. After transport compaction, resume at the first undelivered
record. Check both direct and compacted pages.

## Agent execution ownership

`AgentModelExecution` handles streaming response assembly and completion fallback
through explicit event and cancellation callbacks, without repositories or pending
actions. The runtime retains routing/retry decisions, conversation locks, final
assistant append and terminal turn transition. Partial visible output keeps its
retry barrier; Research budget accounting and cancellation remain shared.

## Note-led default loading

Home reads `/api/overview?scope=notes`. Unresolved Agent and broker items, health,
Monitor history and notification status remain visible. Additional review and
maintenance data load through their owning tabs or the full Overview. Reading
Home cannot reconcile queue state or retry an order.

Journal starts from effective revisions. It batches interpretations and reviews
by exact revision, fetches the selected body on demand and defers discussion
history until expanded. The note archive searches metadata first. It loads full
bodies only for the requested page. Search terms travel in a read-only POST
body and stay out of URLs and browser storage. The Console archive can exceed
the compatibility inbox's 500 identities, which include identities waiting
for their first revision.

Select each predecessor strictly below its revision, allowing gaps in version
numbers. A corrupt predecessor remains unavailable without silently substituting
an older one. Processing reminders batch the latest full revisions and their
reviews. A changed Instrument binding may require a local symbol lookup.

Note account context narrows by exact Instrument and conservative option-symbol
candidates. Stream candidate rows in batches and retain a bounded set for
pagination. Preserve validation of all candidates, including rows beyond the
page. Keep the six-row page, 1,000-row history limit and explicit overflow gap.
On refresh failure retain the last verified page. Retry with its original cursor.

### Archive scale and monitor history

The history reader streams metadata in revision order and merges the top 20
eligible events across both sources. Older revisions can have recent Journal
entries. The cursor pins the complete membership and a precise timestamp and
event ID. SQLite retains at most one set of 10,000 candidate metadata rows per
connection, rechecking generation, visibility and Instrument scope. The local
workspace search finishes the SQLite time bucket before exact timestamp ranking.

Run `scripts/benchmark_archive_scale.py --output <result.json>` with the project
Python and TMPDIR on external build staging. It exercises 500, 5,000 and 50,000
synthetic revisions alongside 12 monitors with one saved run per revision. Rows
returned by the SQLite cursor, SELECTs, VM instruction counts in thousands,
serialized bytes and response digests accompany the first sample and warmed
p50/p95. Compare digests before comparing timing. These samples time service
reads and serialization. Human active time requires a separate owner observation.

Archive page membership and dashboard projections use the same SQLite read
snapshot as the generation check. Another connection's commit, writes by the
pooled connection, a changed search or a newly visible future revision trigger
a fresh archive read. Archive indexes retain opaque revision IDs for up to 50,000
matches per slot. The dashboard re-evaluates schedule health at request time.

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

## Reproducible measurement

Use a development checkout with installed dependencies and synthetic fixtures.
Set `TMPDIR` to a task directory under the mounted external `build-staging/`
before running a command that creates a database. Keep generated reports outside
Git. Check stable results, record order, page coverage and zero unexpected business
writes before comparing timings. Rerun only the relevant measurement.

| Script in `scripts/` | What it measures |
|---|---|
| `benchmark_review_queries.py` | Candidate counts at multiple Subject counts. Check the aggregate SELECT budget and archived/resolved exclusions |
| `benchmark_durable_reads.py` | Ordered ledger reads, Subject inventory, exact selected state and Python allocations |
| `benchmark_note_context.py` | Bounded note context versus the materialized baseline, offset-aware ties and pagination |
| `benchmark_note_workload.py` | Note and account responses with multiple revisions and same-Instrument transactions |
| `benchmark_archive_scale.py` | Archive and monitor projections, initial versus warmed pages, searches and invalidation |
| `benchmark_activity_scale.py` | In-memory ledger of 100,000 fills and 10,000 closed cycles, incremental versus full replay, repeated report equality and a decade of multi-account valuations |
| `benchmark_mcp_startup.py` | Import, composition and tool listing in fresh processes. Use `--mode stdio` for initialization and listing through the entrypoint |
| `benchmark_capability_usage.py` | Aggregate usage recording overhead. See [capability usage and audit](capability-usage-and-audit.md) |
| `evaluate_research_workflow.py` | Synthetic ASGI evidence-link requests, SQL reads and mutations, scripted Agent behavior and field evidence |

```sh
uv run python scripts/benchmark_note_workload.py --notes 200 --transactions 20000 --repeats 3 --output "$TMPDIR/note-workload.json"
uv run python scripts/evaluate_research_workflow.py --output "$TMPDIR/baseline.json" --repeats 15
uv run python scripts/evaluate_research_workflow.py --output "$TMPDIR/comparison.json" --baseline "$TMPDIR/baseline.json" --repeats 15
```

Keep fixture size, environment, source fingerprint, schema head, warmups, sample
counts and timing boundaries with the result. Compare matching response digests.
Report p50/p95 separately from allocations, peak RSS, idle RSS and browser time.
An unavailable measurement stays unknown. Query and mutation counts provide
portable regression checks. A single machine's latency is useful only in context.

Use `scripts/benchmark_activity_scale.py --runs 5` to compare cold and repeated
reads on the same fixture. The runner checks the digest before reporting medians.
Use `scripts/evaluate_review_evidence.py` with anonymous JSON on standard input.
Its `observations` array accepts task (`note`, `fill`, `followup`), `active_ms`,
`waiting_ms`, `extra_pages`, `wrong_selection` and optional `recovered`.
Missing samples stay unknown. The optional `transfers` array checks supplied
pairs against explicit link IDs, separate receipts, timestamps, shared windows
and historical FX. Balanced arithmetic alone cannot confirm the supplied
evidence or authorize combined returns. The `gaps` array counts distinct
synthetic samples by category and reports permission and correction replay
readiness. It never enables a source. The exact input fields are defined in
[the offline evaluator](../../scripts/evaluate_review_evidence.py).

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

Use `case_statuses` to distinguish missing answers, protocol failures and semantic
verdicts. A semantic pass requires every planned answer and every critical check.
A protocol error still yields `PROTOCOL_FAILURE_RECORDED` with model acceptance
unset. A changed prompt, answer, run identity or criterion invalidates the
comparison. Keep independent answers in the private evaluation directory.

For a browser check, follow the [Console testing guide](../../console/README.md#验证).
Cover passive reads, precise version selection, failed sources, cancellation,
response loss and explicit retry. Check recovery after reload without duplicating
a successful write. Keep research confirmation and order preview tests separate.

Track four separate owner workflows. They cover reading a note and stopping, checking its
fills or holdings on demand, saving and reopening an explicitly requested discussion,
and reviewing a formal Decision directly from the note. For the two reading paths,
record where the owner found the evidence. For a saved discussion, verify that the
owner can reopen the intended entry after leaving the page. A direct Decision
requires the owner's normal explicit confirmation. Run each task when it arises.
For each, record active time, extra page switches, any misunderstood author, date or
relationship, and any recovery trouble. A task the owner hasn't performed stays
pending. Keep only aggregate feedback and timings in the report.

For activity review, also record account or Plan-version mistakes, the selected
fill after an interruption and whether a prompt matched the owner's stated reason.
Measure active time separately from waiting. An elapsed time between a proposal
and its confirmation excludes reading and drafting. Record unavailable observations
as unknown.

## Default MCP startup resources

US/Korean exchange calendars build their existing schedules only on the first
session query. Yahoo SDK imports occur on an explicit Yahoo operation, with the
same rate-limit, missing-ticker and timeout mapping. Disabled tracing loads neither
the OpenTelemetry SDK nor its HTTP exporter; enabled tracing keeps the existing
process-wide provider and redaction rules. Yahoo/exchange calendars, TA-Lib and the
tracing SDK/exporter are capability extras; source development and `all` retain them.
Missing exchange calendars fail explicitly before scheduler account/quote/order work.

## Installation compatibility profiles

| Profile | Available capability | Absent extra behavior |
|---|---|---|
| Base wheel | Notes, durable account/portfolio reads and discovery | Explicit absent Yahoo/calendar/technical operation returns `PROVIDER_NOT_CONFIGURED` with its extra guidance |
| `market-data` | Yahoo SDK and exact US/Korean exchange sessions | Required by the market/scheduler paths using these sources; missing calendars never become guessed hours |
| `technical` | TA-Lib calculations | Does not implicitly install PNG plotting or a tracing exporter |
| `chart` | TA-Lib plus PNG rendering | Includes both numerical and matplotlib requirements |
| `tracing` | Explicitly enabled OpenTelemetry SDK and HTTP exporter | Enabled tracing without this extra fails before publishing process-wide state; disabled tracing stays a no-op |
| `all` / source `uv sync` | Existing full capability set, including technical/tracing | Existing daily paths and scheduler dependencies remain available |

Use the isolated wheel smoke script to check installation, migration setup,
packaged defaults, health and tool discovery. Its offline mode relies on cached
dependencies. A missing optional provider or calendar must stay explicit. Keep
the distinction between disabled tracing and a missing exporter when tracing
was requested. Follow the [release procedure](../operations/local-console-and-maintenance.md#复核候选归档)
for a paired Web and API check.

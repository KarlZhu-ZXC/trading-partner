# Capability usage and audit

Public tools, business capabilities and operations are different inventory counts.
Read current counts from capability discovery or Console; the implemented surface
is defined in the [product specification](../product.md#product-surfaces).
Console's Public Tools value uses the public inventory; the Capability directory
labels its internal entries as capabilities.

## Focused discovery

`capability_discover(category="portfolio")` returns only the five portfolio
capabilities. Other closed categories are `research` (7), `market` (6), `monitoring`
(3) and `operations` (3). The groups partition the inventory exactly. Omitting the
category retains the full catalogue; exact tool/operation discovery remains
available for every operation. Mixing category with tool/operation is rejected.
The current surface is documented in [the capability guide](mcp-capability-boundary.md).
Filtering changes discovery scope, not capability availability or authorization.

## Observations, not evidence of non-use

New runtime instances record best-effort invocation aggregates in the owner-only
`RUNTIME_ROOT/data/diagnostics/capability-usage.sqlite3` sidecar. It is disposable
operational data, separate from the business database. Test application containers
disable it by default; recorder tests use isolated sidecars explicitly.

The only dimensions are UTC day, channel (`MCP`, `CONSOLE`, `AGENT`, `INTERNAL`),
registered capability/operation and one closed outcome. Values are count, total
elapsed milliseconds and maximum elapsed milliseconds. Unknown input names become
fixed sentinels. No arguments, request IDs, entity IDs, results, private text,
exception messages, URLs, credentials or account values are recorded. Duration is
an invocation measurement with millisecond resolution, not provider-only latency;
zero can mean a sub-millisecond call.

Outcomes distinguish normal return, known failed envelopes, invalid requests,
denial, exceptions and cancellation. Normal return does not prove complete data or
a correct financial interpretation. Instrumentation does not retry the business
call. A recording failure cannot replace its result and increments a process-local
failure counter. SQLite contention waits at most 50 ms; retention is 30 days with
a bounded aggregate-row budget. The export remains labelled `best_effort`.

`GET /api/capability-usage` exports the retained aggregates and inventory counts
without initializing a missing file. Capabilities shows the most observed operations.
This is a prospective observation window, not a reconstruction of historical usage.
It omits discovery, direct service/CLI calls and rejections before shared-registry
dispatch; Agent-local review queue operations likewise bypass this graph.
The Journal Behavior tab's initial shared ledger read is a direct Console read.
An explicit Behavior summary capability call, including a method-filtered read
from that tab, still goes through the registry.
`NOT_OBSERVED` never means unused or safe to delete.

## Development audit

```sh
audit_dir=$(mktemp -d "${TMPDIR:-/tmp}/capability-audit.XXXXXX")
uv run python scripts/audit_capabilities.py --output "$audit_dir/inventory.json"
curl -fsS http://127.0.0.1:8765/api/capability-usage > "$audit_dir/usage.json"
uv run python scripts/audit_capabilities.py --usage "$audit_dir/usage.json" --output "$audit_dir/audit.json"
uv run python scripts/benchmark_capability_usage.py --output "$audit_dir/benchmark.json"
# After reviewing the reports, remove this run's temporary directory.
rm -r -- "$audit_dir"
```

The audit assembles the real operation graph using synthetic collaborators. It
never initializes the owner runtime or executes business operations. It reports
all operation identities, implementation references, static literal references,
category sizes and serialized MCP/discovery byte counts. The optional usage input
accepts only known aggregate dimensions; arbitrary payload fields are not copied.
Generated receipts belong outside Git.

Static reference coverage is explicitly partial: dynamic dispatch and direct
service dependencies can exist without a literal capability name. Inventory-size
estimates measure serialized metadata only, not routing, latency, approval or model
quality. A smaller tool count is not itself a product goal.
The development report is now `capability-audit-v2`. Use `surface` for the
installed capability contract's entrypoint measurements. The former
`hypothetical_7` projection was removed after reviewing both named entrypoints.

The audit preserves validated row dates and derives its usage window from accepted
positive-call aggregates. It reports observed bounds, distinct recorded days,
longest consecutive run of observed dates, calendar span, and dated and undated
row counts, both overall and by channel. Claimed export bounds
or a claimed complete status cannot upgrade those observations. Zero-call rows do
not establish invocation evidence. A 19-day calendar span with 13 recorded days is
not proof of 19 continuously observed days, and undated rows establish no window.
Registry aggregates still omit service/CLI callers that bypass the registry; missing
activity alone cannot establish that a workflow is unused. Use available aggregates
and static caller evidence with the retirement criteria below.

Each operation's `calls_by_outcome` shows totals by recorded outcome.
`calls_by_source_and_outcome` gives the same counts split by channel, including
failed attempts. `observation_windows_by_source` shows the dated activity for
each operation and channel, separately for all invocations and normal returns.
An `OK` outcome records a normal return. Data completeness and business results
require their own evidence.

## Current maintenance evidence

The latest November 15 audit accepted 375 aggregate rows across 19 UTC dates.
The longest run was November 9–15. Of 110 operations, 32 had Console
activity, 45 had MCP activity and 17 appeared in both. All 60 observed
operations had at least one normal return. The Console had 23 operations
with normal returns on more than one date, and MCP had 28. The longest consecutive run of normal
returns for a single operation was six dates in Console and four in MCP. The
observed MCP channel aggregates clients together. Host-specific compatibility is
verified by replaying affected requests on the corresponding client.

The CME and DCE adapters share optional exchange decimal parsing. CME continues
to accept trailing annotations, and DCE accepts its additional missing-value markers.
Across 176 comparisons, both adapters preserved decimal precision, missing
values, and typed error messages and details. The change removes 88 production
lines. All 30 focused checks passed. Both restored APIs and the installed API
served identical capability catalogues, and 110 business tables matched across
the deployment.

The Reddit and IG Weekend Gold Apify adapters now share HTTP request construction,
status handling and run-envelope decoding. The change removes 20 production
lines. Across 328 synthetic cases, request bytes and limits, polling schedules,
returned values and typed failures matched. The two adapters still apply their
own Actor input and dataset rules. All 46 focused checks passed. The two restored
APIs and installed capability catalogue matched, as did both development audits
using a single export. The November 15 export contains 367 dated aggregate rows
covering 19 UTC dates, with a longest consecutive run of seven dates. All 58
observed operations had at least one normal return.

OpenCode Go and both Bailian adapters share JSON fence handling. The Bailian
adapters also share extraction of direct and multipart response text. Production
source decreased by 28 lines. A replay matched 169 inputs and error cases, and
74 focused provider and review checks passed. Before and after, the same usage
export produced identical inventory, discovery and caller audit reports. Both
versions started against verified copies of the same database. The installed
catalogue and health endpoint responded after restart, with 110 compared
database tables unchanged. The November 14 UTC export contains 353 accepted rows
and 56 observed operations across 19 dates, with at most six consecutive dates.

A-share inputs, US market inputs and US research inputs share the exact date
wire validator. Router, resilience and provider-state DTOs share the existing
provider-state integer validators, preserving their acceptance of integer
subclasses and their typed error details. The consolidation removes 62 lines.
The baseline replay matched 89 accepted values and failure cases, and 137
focused checks passed. Public tool, discovery and operation audit outputs matched
using the same usage export. The installed Console catalogue and health response
were readable after restart. SQLite backup validation passed and the 110
compared tables matched. That November 15 export reports 56 of 110 operations
across 19 observed dates with a six-day longest run.

Ordinary broker activity sync and the Schwab cash maintenance command share the
same transaction replay and classification update. On restored ledgers, replaying
222 verified Schwab internal cash movements identified 170 classification updates.
Preview left all tables unchanged, and repeating the update changed zero rows.
Both entry points and both versions produced identical rows across 110 tables.
The installed API returned the same 908 saved Journal activities and annotations.

Evidence Impact and Research Question candidates share exact source resolution
and repository error handling. The 44 focused tests cover proposal and
confirmation, scope, time cutoffs, historical answers and retraction without a
readable source. The restored and installed APIs returned matching evidence-link
and probability-calibration data for 15 Subjects, excluding the current read
timestamp. All 110 restored tables matched the backup.

Research Timeline and full-text Search share the occurrence-date rule and
first-seen instrument ordering. The change removes 29 production lines. The 37
focused checks include a shared research ledger, historical visibility and the
persisted full-text search projection. Through the Agenda outcome-candidate API,
28 responses matched across the restored and installed versions. These covered
the full search, 15 Subject timelines and 12 Instrument filters. The real ledger
had four research reports and no Evidence rows, so Evidence date precedence
was verified with fixtures. All 110 restored tables matched the backup.

A-share market, US market and US research domain models share primitive value
validation. A baseline comparison matched 575 accepted values and typed errors,
including exact decimals, non-finite inputs, bools passed as integers, date types
and enums. The 93 focused model and provider checks passed.

The runtime and the foreground Schwab OAuth command share flow manager
construction. Synthetic settings reproduced the same constructor arguments
and missing-credential error. The architecture checks and Schwab OAuth suites
passed 81 tests.

Market, technical, US market, and the shared router envelope use the same
provider source conversion. Each caller retains its source selection and ordering.
The baseline comparison matched 138 source lists and envelopes, including
missing metadata, fallback roles, delays and repeated vendors. The 54 related
coordinator and service checks passed.

Ten market and research services share the future-cutoff comparison while
retaining their own timestamp validation and clock sampling order. All 11
replaced checks match the original comparison and error payload. The affected
service and contract suites passed 189 tests.

The account transaction coordinator imports the Behavior calculator directly from
the domain. Repository search found only the coordinator and its calculator tests
using the removed application re-export. Installed global, Instrument-scoped and
account-scoped Behavior and Cycle responses matched before and after the change.

The single-account and combined cash-evidence readers share page caching,
duplicate detection, cancellation and retry. The single-account reader still
checks the saved transfer order. The combined reader checks the selected
accounts and evidence ID. The narrow-screen regression exercises both readers.

The cited and editable period-review action histories share one check for the
action identity, cutoff, and cursor. Both retry the same page when a response
repeats its boundary. The editable view preserves the draft and disables saving
until the page verifies. The Investment Process and Retro browser suites passed
36 checks against the candidate build. Three targeted scenarios passed on the
installed Web build. A read-only full-note check matched before and after the
update, and the SQLite backup restored at revision `0077_transaction_order_source`.

The 2026-11-12 local export contains 19 recorded UTC dates within the 30-day
2026-10-14–2026-11-12 span. It records 54 of 110 operations through Console or
MCP. The other 56 require caller and duty review if proposed for retirement,
including any monthly jobs and direct-service callers.

Independent source comparison found identical lossless numeric response parsing
in the Yahoo and Alpha Vantage adapters. Both now reuse the same infrastructure
helper, preserving provider-specific missing-value handling and existing error
contracts. The four affected market/research adapter contract suites pass all
163 checks. The common cache codec also shares identical string, integer and
boolean validation between encoding and decoding, including optional values.
Existing round-trip and malformed-cache checks cover their native and wire values.

SEC filings and Company Facts now share request construction, HTTP status
handling, Instrument and cutoff guards, source metadata, and the existing
lossless JSON decoder. Document and statement parsing stay in their respective
adapters. The installed Console returned an identical NVIDIA historical filing
and identical SEC source fields for two statement vintages before and after
the change. The local database backup passed a restore and integrity check.

CME, DCE and Dukascopy reuse the lossless JSON parser. Those adapters and SEC
share the response media-type check with their own accepted types. Comparing 44
parser outcomes preserved exact decimals, error details and provider-specific
wrappers. The affected adapter suites passed 252 tests, the source lost 108
lines, and the installed API passed backup restoration and durable-read checks.

The independent and staged position editors share the saved-account reader and
snapshot selector. A browser regression checks that a refresh keeps the original
snapshot pinned when the latest list changes. The installed Console returned
matching snapshot identities for both editors on one saved note after explicit
reads. Browser and API tests cover the original Decision link and Portfolio's
scoped durable reads after removal of obsolete source assertions.

The report capability now uses the existing read-only Research Search reader.
The installed API returned the original body and identical durable fields for
all four saved reports before and after restart. An unknown report returned the
same error. The comparison excluded request IDs and response timestamps.
Eastmoney and the application validator share the limit-up ladder calculation.
The five A-share product readers for capital, limit-up, sentiment, snapshots,
and research reports also share warning merging, retaining their existing
codes, order, and message scopes. Contract fixtures and the compact MCP
report check passed. The deployment backup restored successfully.

Fill Cycle review and dividend excursion reads share the exact account receipt
reader. Daily Equity reuses its interval selection with its existing batched
receipt read. The installed API returned identical fields for three saved Fill
Cycle reviews and 157 Daily Equity rows, including 97 with verified transfers.
An isolated replay returned identical bounds and receipt IDs for two verified
dividend credits. The runtime backup passed restore and integrity checks.

Single-account budget, combined budget and opportunity comparison share the saved
account reader, local instrument search and draft warning. Reloading preserves the
selected snapshot. Editing or removing a search row discards its pending reply.
Leaving Portfolio with several open drafts shows one confirmation. Before and after
deployment, all three installed Console paths returned identical account, catalogue
and preview data apart from request-time fields. Saved snapshot times and policy
versions were included in the comparison. The API session and the checked business records
were unchanged. The previous Web build was retained for rollback.

Bailian, DeepSeek and OpenCode Go Monitor adapters share the output model and
Chinese explanation validation. DeepSeek and OpenCode Go also share the closed
enum schema and structure repair prompt. A synthetic replay matched both schemas,
validation outcomes and all three adapters' wire requests and judgments before and
after consolidation. The prior API started on the restored local backup. The
updated Console read the same saved note and the checked business rows matched.

Whole-source text, field catalogs and exact fields share one identity and cutoff
validator. Replay against three actual API responses from an isolated ledger
preserved text, attribution and pagination. Moving only the returned cutoff by
one microsecond reproduced the old acceptance bug and the new rejection.

Budget, opportunity comparison, held-position risk and combined returns share
the same saved-account identity check. Budget and opportunity comparison also
share the local Instrument identity check. Replay against the same ledger
matched seven complete API responses and the correlation input scope. The
installed API repeated the seven reads and rejected each mismatched account.
The database backup restored successfully.

The 2026-11-13 follow-up found 54 of 110 operations across 19 recorded UTC
dates in the rolling 30-day window. The hourly Monitor, SGOV and US post-market
LaunchAgents were loaded and use separate CLI entry points. Trade Retro and
maintenance also have direct CLI callers. Registry counts therefore leave their
scheduled or operator-run duties unmeasured.

The subsequent 2026-11-13 export recorded 55 of 110 operations from October 15
through November 13 UTC, with 19 recorded dates and a longest uninterrupted run
of five dates. Over the same window, durable job receipts cover 30 start dates
each for Monitor and SGOV, and 19 run dates and 21 catch-up dates for US
post-market jobs. The installed US post-market scheduler and the latest
successful sync receipt agree with the November 12 session marker. The same
ledger contained one older run with an expired lease and no completion receipt.
The job records establish the separate scheduled duties, while public operation
coverage still comes from the registry.

The November 14 channel audit found 25 operations observed only through MCP,
15 only through Console, and 16 through both. All ten `view_get/current` failures
were recorded through MCP. Independent aggregation of 339 accepted rows matched
the report for all 110 registered operations. The export had 19 dates with calls,
with a six-day consecutive run at most.

The 2026-11-14 export covers October 16 through November 14 UTC. It has 19
recorded dates, six consecutive dates at most, and calls to 57 of 110 operations.

A validated export later on November 14 counted 56 registered operations over 19
UTC dates. MCP had 16 observed dates with a six-day consecutive run. Console
had 13 dates with a five-day run. Agent and Internal had no accepted aggregates.
In the same date range the durable ledger recorded 30 distinct start dates each
for Monitor and SGOV, 19 for post-market runs and 21 for post-market catch-up.
Those four duties use direct CLI paths. The ledger still showed one expired
post-market lease.

`external_state_sync/transactions` had no calls in the reviewed registry export.
The standalone `trading-partner-account-transactions` command calls the same
account transaction coordinator directly and persists normalized history and
coverage. The public operation supports remote MCP clients, while the local CLI
has its own date and time-zone arguments. Keep the public operation available
while caller and compatibility evidence is incomplete.

A standard MCP stdio client compared discovery across the previous v18 and
current v19 on the same restored ledger. All nine public tools and 24 capability
names matched. Of 110 exact operation descriptions, 109 matched in full. The
Behavior summary retained its call metadata and added the documented evidence
pagination input. Discovery left all 110 SQLite tables unchanged.

The November 14 outcome audit found 56 observed operations and 55 with a normal
return. All ten observed invocations of `view_get/current` returned tool failures.
The durable Agent ledger had eight historical receipts across four August dates,
outside the rolling registry export. These older receipts provide evidence of
prior Agent use without extending the current observation window. Over the
current 30-day window, the operational ledger recorded 705 Monitor runs, 1,407
SGOV runs, 22 post-market runs and 33 post-market catch-up runs. These counts
include all recorded terminal or in-progress states and describe separate duties.

The follow-up replay discovered `view_get/current` over MCP stdio and read all 15
Research Subjects from a verified restore. Each returned `NO_CONFIRMED_VIEW` with
its original `case_id`. The installed Console returned an empty view for the same
Subjects. Both interfaces returned `INVESTMENT_CASE_NOT_FOUND` for a missing
Subject. The restore still matched all 110 SQLite tables after the replay. The
historical failures have no saved request details. This verifies the current
absence behavior and leaves the cause of those calls unresolved. The restored
ledger had no confirmed Decision. Exact confirmed-note provenance is covered by
the focused service test.

The later November 14 export still shows 19 recorded UTC dates in a 30-day span,
with a longest run of six consecutive dates and normal returns for 55 of 110
operations. The installed launchd entries show three distinct schedules for Monitor,
SGOV and US post-market work. In the durable ledger for the same window, 680 Monitor
jobs succeeded, 35 SGOV jobs succeeded, and US post-market had five successful
ordinary jobs and 14 successful catch-up jobs. The latest post-market session
receipt is partial. Its Observation stage succeeded, while portfolio and Watchlist
failed with authentication and incomplete-account diagnostics. The loaded job's
last exit was 1. Maintenance and recovery were also checked separately on a
restored backup. The 30-day cache-prune preview changed none of the 110 tables.
Recovery changed one expired post-market job to interrupted, touched only its job
table, and returned zero on repeat. No monthly Trading Partner calendar entry was
present in the inspected user LaunchAgents. Monthly and other external callers
remain unverified.

Expired-lease recovery updates only jobs whose version still matches the
recovery scan. An isolated SQLite replay reproduced a heartbeat being overwritten
by recovery and verified that the fix preserves the renewed lease while marking
the abandoned job interrupted. Recovery also ran against a restored copy of the
local backup and marked the one expired job interrupted there.

Single-job claims now check the stored version before expiring or reclaiming a
lease. SQLite tests reproduced a late heartbeat being overwritten and two
dispatchers both claiming the same retry. Both cases preserve the winning lease
after the fix, and all 13 Operational Job integration tests passed. The local
Console loaded the updated source on schema 0077. Recovery interrupted one
expired post-market job in a restored backup and returned zero on repeat.
The live ledger still has the original receipt.

The hourly Monitor could roll back an entire evaluation when two Monitors
recovered together. Each tried to insert a Telegram outbox entry under the same
run ID and channel. The fix writes one restoration notice with per-Monitor
details and retains every rule observation. A focused test reproduced the
rollback and verified the single notice. The restored local ledger replayed the
due batch with public quotes and an offline model substitute. Both Monitors'
observations and a single restoration notice committed successfully. The batch
reported partial coverage for unavailable data and the offline substitute.

Monitor evaluation and generic notification enqueue share the same outbox row
mapping. The due dispatcher uses one entry point, including for interval-only
fixtures, and notification reads use the generic outbox port. Both installed
notification command names returned identical status. A rollback replay on the
same backup matched the dashboard, run and event history, and 50 outbox entries.

The former seven-entrypoint projection omitted two public paths.
`research_judgment_propose` has observed calls from Console and MCP, with
Console Thesis and other research forms using the registered proposal contract.
`technical_render_chart` had no recorded calls in the export. It delivers a
rendered artifact through MCP, while the Console chart editor has its own
interactive preparation and archive routes. An explicit SPY acceptance call
from the connected Codex MCP client subsequently returned the audit envelope,
local Markdown reference, and PNG image block. The installed Console Agent
artifact endpoint served that same PNG byte for byte. The Charts editor
separately exported a PNG locally from its prepared view, with no second API
request. The registry records the acceptance call under MCP. Ordinary external
client use and a compatible replacement for the full MCP response remain
unverified. Keep the dedicated endpoint available for hosts that rely on it.
Replaying the same export produced identical inventory, schemas, references and
usage evidence after removal of the development-only projection.

The unused internal Unlinked Activity service alias was removed after checking
the source tree for callers. The public unlinked-activity read still calls the
canonical activity annotation service. Before and after removal, the capability
audit reported the same inventory, schemas, usage and static references.

Decision replay, chart archives, Plan history and activity Plan reads share
the saved Plan identity and cutoff check. An isolated replay matched the
Decision, activity Plan and version history payloads before and after reuse.

Transfer-free return selection, single-account cash detail and its evidence
identifier share the rule for cash activities that interrupt a return. The
isolated API suite covered internal movements, unclassified cash and corporate
actions. The installed API returned the same native return series and 37 combined
cash activities. The database backup restored successfully.

Decision and Plan drafts and historical review use the same period action
citation format. The existing saved source line round-trips verbatim. Browser
checks covered both draft paths, a plain-text mention that still allows an
explicit citation, and lookup from the saved Plan reason. The installed build
passed the Decision draft check and database backup restore.

A-share and US market readers share canonical request material for routed cache
keys. Five services share calendar-date validation, and limit-up and sentiment
share result wrapper and category checks. A comparison of 68 request and date
cases matched before and after consolidation, including routed fingerprints.
The affected suites passed with one duplicate parameter-order test removed.
The installed API retained the same saved note, return results and checked
business records. The deployment backup restored successfully.

The legacy OpenQuestion proposal service was removed from application composition
in July 2026. Its remaining Python export and test-only implementation have now
been removed. Console and MCP proposals already use the shared Candidate path.
The retained integration check verifies cross-Subject rejection for answer,
mark-stale, and close, plus the separate confirmation step for creation. The
public inventory, schemas, and discovery matched the prior version. The prior
source and verified database backup are available for local rollback.

The Agent conversation repository previously forwarded pending-action methods to
the dedicated repository already used by the runtime. Removing those forwards
and unused internal aliases reduced production source by 98 lines. The
confirmation tests use the dedicated repository and still exercise version
conflicts, expiry, and single-use tokens. Before and after the local API restart,
the public catalogue and saved Agent reads matched. The checked Agent and
Decision tables matched, and the deployment backup restored successfully.

Fill Cycle review loads eligible account receipts once and reuses that set
when fee coverage is incomplete and the trade path needs separate verification.
Before and after the local API restart, 113 saved closed-cycle responses matched
apart from the read timestamp. Of these, 73 withheld net results due to incomplete
fee receipt coverage. The 21 available recorded fee totals, including seven
positive totals, matched the sum of their saved fills. The deployment backup
restored successfully.

A second v18-to-v19 stdio check replayed the same read requests against one
restored ledger. The 30 Subject search and timeline results matched. Ten exact
fill reads retained the original facts. Two had changes limited to coverage
diagnostics and the resulting evidence version and cursor. The 26 filtered
Behavior summaries that v18 truncated returned data on v19 using the same
requests. The unfiltered summary returned 14,137 bytes, and the first metric
evidence page contained 20 rows with a verified continuation. All 110 SQLite
tables matched after replay. The replay covers the tested read requests.

On November 15, the connected Codex MCP host resolved the installed tool schemas,
read one saved Research Subject, and returned the explicit absence of a confirmed
view for that Subject. For one saved Schwab fill, 14 fields matched the installed
Console, including the anchor, original transaction, Cycle status and financial
facts. The MCP continuation preserved the evidence version and advanced the
offset. With the same fixed cutoff, the Behavior win-rate totals matched Console.
All 267 evidence references across 14 MCP pages matched the full Console result.
Twelve focused MCP checks passed for the connected Codex host and the tested requests.

On November 15, the installed OpenCode 1.18.21 CLI connected to the production
stdio entry point using a synthetic ledger and a loopback model fixture. It
discovered the exact Fill Cycle input schema, passed the first page's cursor to
the continuation, and received the same evidence version, all three fills and
both coverage receipts. The first page preserved the fee and net P/L, and a
request for a missing account returned a failed envelope with no data. All 110
non-audit tables matched before and after. The check establishes OpenCode's
tool-call and result handling for the tested durable read.

Portfolio and Risk now share account-source assembly. On the same recovered
ledger, 20 envelopes preserved source roles, provider order, and the most recent
receipt per provider, including reversed provider order and separate accounts of
the same provider. The installed Console returned the same envelopes. The change
removed 16 lines across the three modules, and all 110 non-audit tables matched
before and after deployment.

The November 15 export includes a normal `view_get/current` return alongside the
ten earlier failures. It records 67 tool failures on market bars and 17 on
technical snapshots. The aggregates retain no arguments or provider error
details. The cutoff checks shared by Tencent, Eastmoney and Dukascopy now reuse
the common future-time guard, and the A-share date parser reuses the common
calendar-date check. All 147 comparison cases preserved results, error details
and clock calls. The 133 focused provider tests passed. The change removed 29
lines, and both restored versions returned the same 24 capability entries.

The market-route receipts also show a separate stream of US ETF contract errors
around scheduled composite Monitor runs. Those receipts have no join key to the
public capability aggregates. In an isolated replay, Yahoo hourly bars omitted
adjusted closes and the Alpha Vantage fallback rejected the hourly interval.
The Monitor now requests hourly prices without additional adjustment. The replay
recovered both hourly returns and preserved the daily return. A focused check
kept the 4-hour return empty when the hours were interrupted. Both API versions
started on restored copies of the same backup. The first regular run after
deployment, at 09:05 UTC on November 15, recorded nine successful US OHLCV
routes, compared with five successes and four contract errors in the previous
hour. The composite judgment still failed with `PROVIDER_REQUEST_REJECTED`.

## Retirement criteria

- For this internal test project, proceed once the affected callers and duties
  have been checked. Use relevant call records, source references and targeted
  replays to cover monthly, maintenance, recovery and scheduler duties.
- Identify affected MCP hosts, Console, Agent, CLI, direct-service and Monitor
  callers, the data owner, replacement entry point and rollback before removal.
- Removing a public operation requires an explicit compatibility migration and
  contract checks for affected older clients. Choose the cutover based on those results.
- Preserve research, transaction and note history, old migrations, confirmation
  gates, and safety/recovery coverage. Stop and roll back if history, risk visibility
  or authorization changes unexpectedly.
- Production migrations, deployment, configuration and scheduler changes retain
  their operational authorization. Product prioritization lives only in the
  [project roadmap](../roadmap/project-evolution.md).

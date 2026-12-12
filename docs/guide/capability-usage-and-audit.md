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

## Reading the usage window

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

Verify the external volume is mounted and set `BUILD_STAGING` to its existing
`build-staging/` directory. Keep usage exports private. The inventory command alone
is enough to inspect the operation graph.

```sh
audit_dir=$(mktemp -d "${BUILD_STAGING:?select mounted staging directory}/audit.XXXXXX") && (
set -eu
export TMPDIR="$audit_dir"
uv run python scripts/audit_capabilities.py --output "$audit_dir/inventory.json"
curl -fsS http://127.0.0.1:8765/api/capability-usage > "$audit_dir/usage.json"
uv run python scripts/audit_capabilities.py --usage "$audit_dir/usage.json" --output "$audit_dir/audit.json"
uv run python scripts/benchmark_capability_usage.py --output "$audit_dir/benchmark.json"
printf 'Reports saved in %s\n' "$audit_dir"
)
```

Remove the temporary directory after reviewing the reports.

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
Read `surface` in the `capability-audit-v2` report for measurements of the
entrypoints in the checked-out contract. Compare its inventory to the running
host before interpreting local usage.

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

Check the affected workflow before retiring an operation. The following evidence
answers different questions.

| Question | Where to check | What to verify |
|---|---|---|
| Which contract is running? | `/api/runtime-identity`, `/api/capabilities`, exact MCP discovery | Source and Web build, actual migration head, operation names, closed schemas, local references and confirmation policies |
| Who uses it? | Registry aggregates, direct service and CLI call sites, Agent receipts, configured schedules | Date coverage for each channel, monthly and recovery duties, successful and failed calls |
| What could a change break? | Old and new clients on the same isolated fixture | Equal identities, time cutoffs, missing data, full pagination and authorization. Compare the actual records, including the last page |
| Can it be restored? | A verified restore and the previous compatible reader | Initial startup, direct historical reads, idempotent receipt recovery and no extra writes |

Use synthetic records for failure injection. Cover missing accounts, unavailable
sources, interrupted requests, concurrent writers and cursor invalidation. Rerun
the relevant checks when a migration, provider mapping or model contract changes.
The [measurement guide](architecture-and-performance.md#reproducible-measurement)
describes what the benchmarks measure. Keep dated exports and individual replay
results out of the guide.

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

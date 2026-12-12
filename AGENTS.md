# Trading Partner — Agent Guide

## Product intent

Trading Partner is a long-horizon investment judgment companion and the durable
system of record for the owner's reviewed investment views. Daily reviews can start independently
from Moomoo notes or durable trading activity.
Research Subjects are background archives, not a daily state-maintenance checklist.
Moomoo notes are sufficient for the core workflow; Codex or another agent conversation
and a saved discussion are optional, never prerequisites. The owner may review notes
and existing context directly in Console, including separately confirming a formal
judgment without a prior conversation.
Owner-requested conversations may be recorded as note-linked global Journal entries
without creating a Subject or changing a formal judgment. Moomoo is the owner's
primary analysis and note-authoring surface; Trading Partner ingests immutable
Observation revisions, drafts a non-authoritative interpretation, compares it with
confirmed judgment and portfolio context, and records a Decision or `NO_ACTION` only
after explicit user review. Codex, Console, or another agent host may conduct that
review; market data and the remaining structured capabilities support the judgment
loop rather than define its starting point. The implemented Phase 1–4D boundary
covers A-share/US research,
Korea Exchange quote/technical monitoring,
accounts, Research Subjects, Watchlist Hub, Risk v2, Monitoring v2, versioned Trade
Plans, deterministic Position Sizing, and professional daily/weekly technical
analysis and narrowly confirmation-gated Schwab US stock/ETF order writes. The sole unattended order
exception is the dedicated installed SGOV cash-sweep scheduler detailed in the
linked product contracts —
this is **not** an automated backtest runner or general autonomous trading system.

Canonical product language is **Research Subject** in English and 标的、研究标的 or
研究档案 in Chinese, depending on whether the context emphasizes the object or its
durable file. `InvestmentCase`, `investment_case_*`, `case_id`, `case_type`,
`linked_case_ids`, and the opaque `case_` ID prefix are compatibility-boundary names,
not user-facing terminology. Equity means an actual stock Instrument only.

## Current source of truth

- Current capability scope and MCP counts live in `docs/product.md` and the linked
  product contracts. The single `mcp_vnext_shadow` surface may evolve through an
  explicit compatibility migration; tool count is not a product invariant.
- Application version is read from `src/application/__init__.py`; the current database
  migration head is `0078_monitor_event_counts`.
- This file and its linked `.agents/references/` files own agent-facing invariants.
  `docs/product.md` owns the concise current product specification;
  `docs/guide/` and `docs/operations/` own current instructions,
  `docs/roadmap/` owns genuinely deferred work, and `docs/releases/` owns historical
  version truth.
- Historical release notes are intentionally immutable except for secret/privacy
  redaction or broken-link repair; do not rewrite old terminology as current behavior.

## Task execution and completion

Carry an implementation or fix through the requested behavior, relevant verification,
and correction of failures caused by the change. Make routine reversible choices
within scope without another approval. Preserve existing worktree edits. A follow-up
correction or status question steers the active task unless the user replaces it.
Stop when the requested outcome is verified, or report a concrete blocker and the
remaining work; do not stop merely because a first implementation exists.

Ask only when missing information changes the target, material behavior, or required
authorization. Continue independent authorized work while awaiting an answer. Explicit
user instructions take precedence over skill workflow preferences; they do not bypass
application validation, privacy boundaries, or the separate broker-order contract.
If an instruction blocks progress, identify its file and exact rule and explain the
specific action it blocks. Do not invent an approval gate from a recommendation.

Local edits and checks using disposable fixtures may proceed within the requested
scope. Verify unfamiliar commands before running them against data: a development
request alone does not authorize production migrations, private-content model calls,
broker refreshes, research confirmation, or orders. Existing exact authorization
should be relayed through its required gate without requesting it again.

Put temporary release builds, rollback rehearsals, and test copies that include
dependencies or a database in the configured external `build-staging/` directory.
Verify the external volume is mounted before creating the staging path. If it is
unavailable, defer the disk-heavy step so it cannot fill the internal disk.
Reuse or remove disposable outputs once their checks finish. Before closing or
pausing each development task, check the temporary locations used for it and
remove abandoned builds, test database and dependency copies, temporary
worktrees, logs, traces, and path files that no longer serve a purpose. When
reusing a staging location, also clear earlier expired project artifacts there
that are safe to remove. This applies to the checkout, system temporary
directories, and external staging.

Keep artifacts still needed by an active task or for recovery. For a handoff,
record the path, why it is needed, and when it can be removed. Keep required
rollback files under the existing backup-retention policy.

Report the result, relevant validation, and remaining limitations concisely in the
user's language. Distinguish observed behavior from an untested expectation.

## Task-specific instructions

Read only the references relevant to the requested behavior, including its affected
cross-cutting contracts. These are maintained parts of this guide, not optional
alternatives to its boundaries. A documentation typo does not require a product audit.

| Task | Read when relevant |
|---|---|
| MCP, providers, research, Observations, accounts, risk, monitoring, orders, or runtime operations | [.agents/references/product-contracts.md](.agents/references/product-contracts.md); locate the relevant named section before reading detail |
| Built-in Agent conversation, tools, pending actions, model selection, or attachments | [.agents/references/agent-runtime.md](.agents/references/agent-runtime.md), plus affected capability contracts |
| Console UI, forms, controls, or frontend deployment | [.agents/references/console.md](.agents/references/console.md) and [design system](docs/guide/console-design-system.md) |
| Investment research or portfolio work through MCP | [.agents/skills/trading-partner/SKILL.md](.agents/skills/trading-partner/SKILL.md) |
| Installation, maintenance, or product behavior | [docs/README.md](docs/README.md); select the current specification or relevant guide |

## Boundaries that apply across tasks

- Research Subject defines stable scope; Thesis holds judgment; Trade Plan holds
  intent. Preserve exact user review, actor, version, and idempotency gates. Never
  autonomously select Candidate Confirm/Reject/Withdraw.
- An exact user decision in chat can authorize the corresponding research write;
  relay it with the required review metadata. It cannot authorize a broker order.
- Orders require their own exact unexpired preview and explicit submit/cancel
  authorization. Never retry an unknown submit outcome. The installed SGOV scheduler
  exception grants no general MCP/Agent order authority.
- Ordinary portfolio reads use durable snapshots. Staleness is disclosed, not an
  implicit instruction to refresh a broker. Preserve fact sources, times, currencies,
  basis, missing data, and warnings; do not invent facts or promote drafts to judgment.
- Private notes/account values never enter Git, fixtures, package data, or diagnostics.
  Never automate Moomoo's UI. Private-content model use retains explicit authorization
  and Contributor training opt-in where applicable.
- Apply BossMo/`strategy_v1` only to a concrete stock/ETF investment decision, covering
  UPSIDE, SIDEWAYS, PULLBACK, and INVALIDATION. Software work and generic facts do not
  trigger investment discipline.

## Architecture rules

1. Domain never imports MCP, SQLAlchemy, Alembic, Pydantic Settings, or providers.
2. Application never imports infrastructure or interfaces.
3. Infrastructure never imports interfaces. Interfaces only adapt protocols, validate
   inputs, and convert to DTOs.
4. Only `src/bootstrap.py` and the sanctioned `src/composition_root/` package
   connect application services to infrastructure. `bootstrap.py` stays the
   public façade (`ApplicationContainer`, `build_application`); bounded graph
   builders under `composition_root/` may import both layers and are enforced
   by the architecture boundary tests.
   `infrastructure/composition/` may build infrastructure-only bundles but must
   never import `application.services`.
   Application-only service/context bundles live in `application/runtime.py`;
   infrastructure resource ownership and deterministic composition overrides live
   in `infrastructure/composition/runtime.py`. Neither is a second composition root.
5. Provider raw payloads never cross the infrastructure boundary.
6. Precise numbers come from tool snapshots with source, time, freshness, and basis.
7. The sole FastMCP server directly composes compact capability adapters; do not
   reintroduce legacy tool registrars, handler-name lookup, or a second argument-model registry.
8. Discovered exact schemas and full Console schemas must preserve resolvable local
   `$ref` targets and closed operation variants. Lightweight MCP listing schemas are
   discovery hints only; the original strict runtime validators remain authoritative.

## Source layout

```text
src/
├── bootstrap.py          # composition-root façade
├── composition_root/     # bounded app+infra graph builders (with bootstrap.py)
├── application/
├── domain/
├── infrastructure/       # composition/, persistence/orm/, providers/, config/
└── interfaces/
```

Imports are top-level (`application.*`, `domain.*`, `infrastructure.*`,
`interfaces.*`, `bootstrap`). There is no `trading_partner` package layer.

Docs: `docs/README.md` indexes the current product specification, future roadmap,
focused guides/runbooks, contracts, and release history.

## Documentation placement

The root `README.md` is the project's simplified product manual, not a design
record. It stays limited to the product tour, capability summary, safety
boundary, quick start, operational command cheat sheet, and documentation
links. Do not grow it with design or implementation narrative.

Development boundaries belong in this guide or `.agents/references/`; investment
MCP-host guidance belongs in `.agents/skills/trading-partner/`; operator instructions
belong in `docs/guide/` or `docs/operations/`. Built-in model instructions live in
their runtime prompt code, not in a second copy of this development guide.
Link to existing detail rather than restating it in the README. Every new `docs/`
page must be added to the `docs/README.md` index.
Completed plans, dated audit/smoke artifacts, local-path screenshots and superseded
design audits are deleted after
their durable rules and evidence summary have moved to `docs/product.md`, a focused
guide, a release note, or this file. Do not create a new `docs/plans/`, `docs/phases/`,
or `docs/audits/` archive merely to preserve superseded prose; Git history already
owns that record.

## Secrets and configuration

- Source checkouts may use project-root `.env`; installed hosts use the explicit
  owner-only `runtime.env` produced by `trading-partner-init`. Both are gitignored.
- Provider-managed rotating OAuth tokens may live only under the active
  `RUNTIME_ROOT/data/secrets/` (gitignored, owner-only). Only the provider SDK may
  create or update them; never copy tokens between applications.
- Never read, print, or paste real `.env`/`runtime.env` contents into chat, logs,
  tests, or commits.
- Use `.env.example` for key names and safe defaults.
- When adding an `AppSettings` environment key, update `.env.example` and add its
  safe default to the active local config without overwriting values. Secret keys
  must remain empty for the owner to fill.
- Redact API keys, tokens, and credentials in every output path.

## Coding conventions

- Python 3.13, `uv`, hatchling, `src/` layout.
- Codex owns architecture, naming, boundaries, and acceptance; delegate code
  implementation to grok Build when external implementation help is useful.
- Do not assign code implementation to Claude Code / MiniMax.
- Typed settings via `AppSettings`; project `.env` keys have no global prefix.
- Entity IDs: `<prefix>_<uuid7>` via `uuid6.uuid7()`.
- Instrument IDs: `<asset_type>:<market>:<symbol>`.
- Money and market values use `Decimal`, not binary floats.
- All datetimes are timezone-aware ISO 8601.

## Out of scope

```text
local/automated backtest engines, autonomous/unattended order execution except the
closed SGOV BUY cash-sweep scheduler
automated evidence ingestion, general-purpose/autonomous runtime LLM synthesis
outside enabled composite Monitor judgment and optional Trade Retro narration
order replacement, options/complex orders, short selling, Schwab API overnight orders
```

## Upstream

TradingAgents and a-stock-data are **reference only** (see `references/`). They are
not runtime dependencies. Do not add MiniMax or Grok as project runtime deps.

## Verification

Run the smallest check that can detect a regression in the changed behavior, then
stop once it passes. Existing tests are enough when they already cover the rule.

| Change | Local verification |
|---|---|
| Documentation or display copy only | Diff/format review; no new test, build or pytest |
| Backend logic | Affected test node/module and Ruff on changed Python files |
| Frontend helper or source contract | Affected `node --test tests/<name>.test.mjs`; no build |
| UI controls, layout or interaction | Relevant convention check and affected browser spec; build once for the current app source |
| Shared schema, composition or migration | Relevant contract/integration tests; disposable DB for migration upgrades |

- Add tests for new behavior, a reproduced bug, or a previously uncovered boundary.
  Do not mirror implementation details, freeze incidental copy/CSS dimensions, or
  replay the same business flow at several viewports unless behavior changes there.
  Keep authorization, idempotency, privacy, data-integrity and recovery coverage.
- Reuse a successful build/check while its inputs remain unchanged. Test-only edits
  do not need another app build. Run type checking separately only when a build has
  not already checked the same source. A relevant shared-dependency change invalidates
  earlier checks.
- In `console/`, `npm test` means quick unit/source checks. `npm run test:full` builds and
  runs unit, render and browser checks for CI or an explicitly needed full checkpoint.
- Broad Ruff/mypy/pytest, coverage, wheel smoke, dependency audits, SBOM and secret
  scans belong to CI/release verification unless the change affects that area or
  focused checks leave a concrete cross-cutting concern. Subagents need an explicit
  delegation from the main agent for any broad check.

Keep the workflow equally small: no separate plan/audit artifact for routine changes,
no mandatory issue for an already authorized task, and update only the documentation
whose contract or instructions actually changed. Do not repeat the same change across
unaffected guides. Report the outcome, relevant checks and material limits concisely.

For migration changes, verify upgrades against a disposable database. Applying
`uv run alembic upgrade head` to the installed runtime requires authorization for
that operational change; ordinary reads never migrate. CI remains the authority
for the full coverage floor and packaging/security matrix.

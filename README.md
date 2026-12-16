# Trading Partner

**The local-first system of record for reviewed investment judgment.**

[![CI](https://github.com/KarlZhu-ZXC/trading-partner/actions/workflows/quality.yml/badge.svg)](https://github.com/KarlZhu-ZXC/trading-partner/actions/workflows/quality.yml)
[![Release](https://img.shields.io/github/v/release/KarlZhu-ZXC/trading-partner)](https://github.com/KarlZhu-ZXC/trading-partner/releases)
[![Python](https://img.shields.io/badge/Python-3.13-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![License](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
[![Buy me a coffee](https://img.shields.io/badge/Buy_me_a_coffee-PayPal-0070BA?logo=paypal&logoColor=white)](https://paypal.me/xczhu)

<p align="center">
  <img src="docs/assets/readme/hero.png" alt="Trading Partner is a local-first investment judgment companion for A-shares, US and Korean markets" width="100%" />
</p>

Start with [recent trading activity](docs/guide/note-decision-workflow.md#从成交开始复盘)
or your Moomoo notes. Trading Partner keeps a local history of your sources,
confirmed judgments, plans and executions. Revisit what you knew at the time
and compare it with what happened next.

Use Console directly or discuss a question with Codex or another
[MCP](https://modelcontextprotocol.io/) host. Discussion is optional.
You can review a fill or read a note without creating a Research Subject.

<p align="center">
  <a href="#product-tour"><strong>See the product flow</strong></a>
  ·
  <a href="#quick-start"><strong>Quick start</strong></a>
  ·
  <a href="docs/guide/mcp-capability-boundary.md"><strong>Capability boundary</strong></a>
</p>

<a id="product-tour"></a>
## <img src="docs/assets/readme/sections/why.svg" alt="" width="24" /> 60-second product tour

| Start with | What you can do |
|---|---|
| Recent Activity | Separate order fragments from position changes. Review exits and re-entry alongside the reasons visible at the time. Compare daily, weekly and monthly patterns. |
| Your Notes | Read attributed text from an exact saved revision. Check positions, prior judgments and plans. Save a personal conclusion only when you choose to. |
| A decision to revisit | Open the original evidence and plan version, check execution and inspect contrary evidence. Turn repeated, explicitly adopted lessons into a Playbook draft for separate review. |

The [workflow guide](docs/guide/note-decision-workflow.md) covers both entry
points, including incomplete evidence, interrupted reviews and corrections.

## <img src="docs/assets/readme/sections/capabilities.svg" alt="" width="24" /> Core capabilities

- **Research memory** keeps each Research Subject's scope, Thesis revisions,
  Decisions, evidence, open questions, catalysts and versioned Trade Plans.
- **Portfolio** uses saved Schwab, Moomoo OpenD or manual CSV data. Inspect
  positions, cash flows, trade cycles, native-currency returns, risk and coverage.
- **Market research** includes A-share, US and Korean markets, selected futures,
  company filings, macro data and labelled cross-asset references.
- **Technical analysis** includes daily and weekly indicators, chart drawings,
  pattern analysis and exportable charts.
- **Monitoring** supports scheduled rule evaluation, optional bounded model
  judgment, durable run history and opt-in notifications.

See the [product specification](docs/product.md) for the full scope, data
limitations and supported providers.

## <img src="docs/assets/readme/sections/safety.svg" alt="" width="24" /> Safety boundary

Ordinary portfolio reads use saved snapshots. A broker refresh requires a
separate request. Technical indicators describe observations. Review the
source, time, currency, warnings and missing coverage before using a result.

Research confirmation cannot authorize an order. Schwab US stock and ETF
submission and cancellation require an exact, unexpired preview and explicit
authorization. Never retry an unknown submission outcome. The separately
installed SGOV cash-sweep scheduler has a
[narrow, independent authorization](docs/product.md#orders-and-unattended-work).

<a id="quick-start"></a>
## <img src="docs/assets/readme/sections/quickstart.svg" alt="" width="24" /> Quick start

Install [uv](https://docs.astral.sh/uv/) first. The tagged release below provides
the core MCP. The [current checkout](docs/product.md) may include newer features.

```bash
uv tool install --python 3.13 \
  "git+https://github.com/KarlZhu-ZXC/trading-partner.git@v0.14.0"
trading-partner-init --json
```

Initialization creates an owner-only runtime, applies the packaged migrations
and prints the command and arguments for your client. See [中文快速开始](docs/guide/quickstart-zh.md)
or [MCP host setup](docs/guide/mcp-host-setup.md).

After connecting, request `capability_read(tool="system_health", arguments={})`.
A successful local check does not establish provider availability.

## <img src="docs/assets/readme/sections/capabilities.svg" alt="" width="24" /> Local Console

For a new source checkout, follow [development setup](.github/CONTRIBUTING.md#development-setup)
and [Console startup](console/README.md#启动). The local Web URL defaults to
`http://127.0.0.1:3000`. For a machine with an installed daily version, use the
[pinned release guide](docs/operations/local-console-and-maintenance.md#将服务和定时任务绑定到同一版本)
to verify the running build, select a release or recover an earlier version.
Restart long-lived MCP clients after switching versions.

## <img src="docs/assets/readme/sections/operations.svg" alt="" width="24" /> Operational commands

Use these commands from the appropriate source checkout. Verify the target
runtime first. The activity and history commands read saved data.

```bash
uv run trading-partner-retro activity --days 7 --summary
uv run trading-partner-retro history
uv run trading-partner-maintenance status
uv run trading-partner-schwab-auth status
uv run trading-partner-notifications status
```

The [maintenance guide](docs/operations/local-console-and-maintenance.md)
covers explicit synchronization, weekly exports, scheduler installation,
provider authentication, notification delivery and database backups.

## <img src="docs/assets/readme/sections/data.svg" alt="" width="24" /> Data and secrets

Source checkouts use the gitignored project-root `.env`. Installed hosts use
an owner-only `runtime.env`. Keep mutable state under `RUNTIME_ROOT` and
rotating credentials in `data/secrets/`. Never commit personal notes, account
data, reconciliation inputs, credentials, logs or backups. Use the
[security policy](SECURITY.md) to report sensitive issues.

## <img src="docs/assets/readme/sections/documentation.svg" alt="" width="24" /> Documentation

- [Documentation index](docs/README.md) · [Current product](docs/product.md) · [Operational limits](docs/product.md#operational-limits)
- [MCP capability and trust boundary](docs/guide/mcp-capability-boundary.md) · [Product roadmap](docs/roadmap/project-evolution.md)
- <img src="docs/assets/readme/sections/architecture.svg" alt="" width="16" /> [Architecture and performance](docs/guide/architecture-and-performance.md) · [Agent guide](AGENTS.md)
- <img src="docs/assets/readme/sections/development.svg" alt="" width="16" /> [Contributing](.github/CONTRIBUTING.md) · [Verification](AGENTS.md#verification)

## <img src="docs/assets/readme/sections/support.svg" alt="" width="24" /> Support

Questions, bug reports, Provider proposals, and focused contributions are welcome
through [GitHub Issues](https://github.com/KarlZhu-ZXC/trading-partner/issues).
Please read the [contributing guide](.github/CONTRIBUTING.md) and keep credentials
and personal financial data out of public reports.

## <img src="docs/assets/readme/sections/license.svg" alt="" width="24" /> License

Licensed under [Apache License 2.0](LICENSE). Third-party attribution is recorded in
[NOTICE](NOTICE).

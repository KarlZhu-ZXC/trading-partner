# Trading Partner documentation

This directory contains one current product specification, focused user/operator
guides, a future-only roadmap, machine-readable contracts, and release history.
Completed design ledgers and audits are removed after their lasting rules reach the
current specification, agent instructions, or an operator guide.

## Start here

| Document | Use it for |
|---|---|
| [../README.md](../README.md) | Product overview, installation, architecture, and common commands |
| [product.md](product.md) | Current product model, capability boundary, technical scope, and exclusions |
| [guide/quickstart-zh.md](guide/quickstart-zh.md) | 中文安装、MCP 接入、首次验证与安全边界 |
| [guide/mcp-host-setup.md](guide/mcp-host-setup.md) | Claude Desktop, Cursor, generic stdio, upgrade, and uninstall recipes |
| [guide/mcp-capability-boundary.md](guide/mcp-capability-boundary.md) | Progressive MCP discovery, exact call contracts, trust model and host usage |
| [guide/evidence-links-and-research-questions.md](guide/evidence-links-and-research-questions.md) | Reviewed source/assumption associations and research question closure |
| [guide/research-chart-valuation.md](guide/research-chart-valuation.md) | 图表到研究草稿、估值假设版本与判断校准 |
| [guide/console-design-system.md](guide/console-design-system.md) | Current Console hierarchy, shared controls, density, and interaction standard |
| [guide/capability-usage-and-audit.md](guide/capability-usage-and-audit.md) | Focused MCP discovery, private aggregate usage evidence and dependency/size audits |
| [guide/architecture-and-performance.md](guide/architecture-and-performance.md) | Module ownership, review query boundaries and synthetic performance measurement |
| [operations/local-console-and-maintenance.md](operations/local-console-and-maintenance.md) | Console, backup, maintenance, scheduler, and operational controls |
| [operations/note-model-evaluation.md](operations/note-model-evaluation.md) | 笔记模型、推理档比较，固定回归集、人工验收与私有结果管理 |
| [roadmap/project-evolution.md](roadmap/project-evolution.md) | 项目进化主路线图：投资全流程、个人复盘方法、统计与 AI、阶段依赖及验收 |
| [guide/note-decision-workflow.md](guide/note-decision-workflow.md) | 笔记分析、仓位方案与预算、结论到正式决策、成交关联及收益复盘 |

## User and operator guides

| Document | Scope |
|---|---|
| [operations/moomoo-opend-macos.md](operations/moomoo-opend-macos.md) | Command-line OpenD lifecycle on macOS |
| [operations/cross-asset-smoke.md](operations/cross-asset-smoke.md) | Current cross-asset free-provider smoke runbook and typed degradation |
| [contracts/observation-source-v1.schema.json](contracts/observation-source-v1.schema.json) | Closed full-text Local Observation Bridge contract |

## Release history

| Document | Scope |
|---|---|
| [releases/unreleased.md](releases/unreleased.md) | Current unreleased changes |
| [releases/v0.10.1.md](releases/v0.10.1.md) | DeepSeek default, opt-in OpenCode, and project cleanup |
| [releases/v0.10.0.md](releases/v0.10.0.md) | Note-led decisions, portfolio review, and WTI data |
| [releases/v0.9.0.md](releases/v0.9.0.md) | Moomoo notes, Codex conversations and background research archives |
| [releases/v0.8.0.md](releases/v0.8.0.md) | Reviewed evidence, recoverable workflows and market-data correctness |
| [releases/v0.7.0.md](releases/v0.7.0.md) | v0.7.0 research review workspace, Copilot evidence, charts and Journal |
| [releases/v0.6.0.md](releases/v0.6.0.md) | v0.6.0 agent runtime, decision operations, and execution controls |
| [releases/v0.5.1.md](releases/v0.5.1.md) | v0.5.1 portable MCP onboarding release |
| [releases/v0.5.0.md](releases/v0.5.0.md) | v0.5.0 Research Subject and monitoring release |
| [releases/v0.4.0.md](releases/v0.4.0.md) | v0.4.0 release record |
| [releases/v0.2.0.md](releases/v0.2.0.md) | v0.2.0 release record |

Historical release notes retain the terminology and schema versions that were true
when those releases shipped. They are not current usage instructions.

## Documentation lifecycle

- [Root agent guide](../AGENTS.md) owns cross-cutting invariants, architecture, and verification.
  Its task-specific details live in [product contracts](../.agents/references/product-contracts.md),
  [Agent runtime](../.agents/references/agent-runtime.md), and
  [Console rules](../.agents/references/console.md); load them only for affected work.
- `product.md` owns the concise current product boundary. Exact public schemas live
  in the capability guide and code.
- `guide/` and `operations/` own current user/operator instructions only.
- `roadmap/` owns genuinely deferred directions.
- `releases/` preserves version-specific historical truth.
- Completed plans, phase ledgers, dated local paths, screenshots, test counts, and
  smoke receipts are removed instead of becoming a second current specification.

Runtime research data, broker exports, generated validation artifacts, audit captures,
and private reports live under gitignored `data/` or `artifacts/`. They must not be
committed.

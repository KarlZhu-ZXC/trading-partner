# Trading Partner MCP 能力与使用边界

> 当前范围见[产品说明](../product.md#product-surfaces)；精确操作和 schema 以 capability discovery 为准。
> 状态：可供 Codex 以本地 stdio MCP 方式使用

## 1. 它是什么

Trading Partner MCP 是 Codex 背后的投资研究状态与事实服务。Codex 负责理解问题、
选择工具、组织正反观点并生成最终回答；MCP 负责提供：

- 默认以标的为入口的持久化研究档案（Research Subject）、当前投资判断（Thesis）、
  假设、失效条件和历史研究记录；
- 带来源、时间、新鲜度、口径和降级状态的 A 股、美股、韩股与选定跨资产事实；
- 只读账户、持仓、历史交易和跨市场组合事实；
- 跨 Codex Thread 恢复、严格质询和五类研究工作流。

它不是券商交易终端，也不是另一个在后台自主作出投资结论的 LLM。在当前实现中，Codex
始终是唯一的对话与综合判断层。

## 2. 现在能否直接使用

可以开始使用，但需区分三层状态：

| 层级 | 含义 | 当前状态 |
|---|---|---|
| 服务可用 | MCP 能启动、9 个 vNext 入口已注册、SQLite 可迁移 | 已验收 |
| 数据可用 | 对应网络 Provider 已启用、凭据和网络正常 | 按 Provider 分别检查 |
| 账户可用 | Schwab OAuth、Moomoo OpenD 或严格格式的手工持仓 CSV | 实时券商默认未启用 |

因此，“MCP 可用”不等于每个实时数据源必然成功。未配置的可选 Provider、网络限制、
限流或数据过期会形成明确的 warning、degraded envelope 或 typed error，不会生成虚构数据。

### 首次启动

在项目根目录执行：

```bash
uv sync
cp .env.example .env  # 如果尚未创建；不要覆盖已有 .env
uv run alembic upgrade heads
uv run trading-partner-mcp
```

源码工作区的默认开发依赖包含所有集成测试所需能力。最小生产安装按需选择
`accounts-moomoo`、`accounts-schwab`、`market-data`、`technical`、`tracing`、`chart`、`company-pdf` extras；
Yahoo SDK 和 US/Korean 交易日历已移入 `market-data`；依赖这些来源的行情、Monitor、SGOV
或其他调度必须保留该 extra 或 `all`。缺少日历时明确失败，不推测交易日或跳过订单安全检查。
TA-Lib 技术计算已移入 `technical`，显式开启 tracing 需要 `tracing`；`chart` 同时包含
TA-Lib 与 PNG 依赖。默认源码 `uv sync` 保留完整开发依赖，已安装运行环境不会被源码编辑改变。
需要完整能力时安装
`trading-partner[all]`。配置已启用但 extra 未安装时，Provider 必须返回显式 typed
degradation，不能静默跳过或伪造结果。

项目的 `.codex/config.toml` 已配置：

```toml
[mcp_servers.trading-partner]
command = "uv"
args = ["run", "trading-partner-mcp"]
```

Codex 通常需要从本项目目录打开新任务或重新载入任务，才会读取新增/更新后的 MCP 配置。
进入新任务后，先调用 `system_health`；然后分别用任务涉及的 A 股、美股、韩股或跨资产标的以及账户查询验证所需
Provider。健康检查正常并不代表所有外部网络 Provider 都正常。

## 3. 公开能力总览

公开工具面为 9 个 `mcp_vnext_shadow` 入口，内部保留 24 个业务 capability；旧 52 工具兼容 profile 已删除。
所有合并工具都接收一个必填 `request` 对象，`operation` 及其字段必须放在该对象内。
为降低 Host 上下文，较大的 group 发布扁平 operation schema；服务端在 dispatch 前仍使用
精确 closed variant 再验证 required/owned fields，因此跨 operation 字段不会进入应用服务。

共享操作图、校验和策略由 `interfaces/capabilities/` 定义，MCP 适配器采用同一份图。`interfaces/mcp/tools/` 中的 capability
模块提供普通 operation adapters，Registry 同时持有 callable、由同一 callable 生成的
Pydantic 参数模型、tool annotations，以及独立的 effect/confirmation policy。
FastMCP transport 和本地 Console HTTP transport 都从这份 Registry 生成或调用，因此不存在
两套 handler、两套请求模型或通过工具名查找的旧兼容注册表。MCP `tools/list` 仅发布短说明和轻量参数入口；完整 schema 由
`capability_discover` 按操作返回。轻量 schema 不承诺接受任意字段：实际调用仍由
原有模型逐操作闭合验证，默认值、空值、省略参数和错误语义保持不变。

### 按需发现

首层只发布 `capability_discover`、`capability_read`、`capability_write`，以及独立的
`instrument_resolve`、`research_judgment_propose`、`research_judgment_confirm`、
`external_state_sync`、`broker_order_manage`、`technical_render_chart`。低频业务名称
和参数仅在发现结果中出现，不持续放入工具列表。

```text
capability_discover()
  → 24 个业务能力的简短目录（已知能力时跳过）
capability_discover(tool="portfolio_get", operation="positions")
  → 原调用 inputSchema 和 call_tool="capability_read"
capability_read(tool="portfolio_get", arguments={"request":{"operation":"positions"}})
  → 原有结果
```

v13 增加可选的 `category`：`research`、`portfolio`、`market`、`monitoring`、`operations`。
例如 `capability_discover(category="portfolio")` 只返回组合相关的 5 个业务能力，
不增加发现轮次。无参数调用仍返回完整 24 项；已知能力与操作时继续直接获取精确 schema。
`category` 不能与 `tool` / `operation` 混用；分类仅筛选目录，不改变可调用范围或授权。

不知道操作名时，仅传 `tool` 获取操作列表。同一会话复用已有 schema，不重复发现。
`capability_write` 另外要求 `confirmation` 等于原业务 capability 名称和用户明确授权；
底层继续检查 actor、版本、幂等键与业务授权。两个路由均拒绝上述六个独立工具，
查询入口拒绝任何写入，发现不触发任何业务操作。标的解析参数较短，直接完整发布。

当前 schema 为 `mcp-vnext-shadow-v19`，共有 9 个入口、24 个业务能力和 110 个业务操作。
原业务名称不再全部是公开 MCP 工具；历史记录及 next-read 提示保留原能力名，调用前
根据发现返回的 `call_tool` 路由。Console 和内置 Agent 仍使用完整 Registry。
完整 schema 的 `$ref` 在同一结果内可解析，绝不为了压缩而截断 schema。
更新服务并重新连接 MCP 客户端即可获取 v19 的参数定义，无需迁移数据库。

v18 新增只读 `portfolio_get/fill_cycle_review`。从笔记的已存成交行取得券商、账户和成交编号，按同一笔成交核对周期成员、费用后收益及覆盖回执。首次读取省略 `cursor`，有下一页就使用响应中的 `next_cursor`。证据变更时从第一页复核。既有操作仍保留原输入及权限。[日常用法](note-decision-workflow.md#从笔记旁的一笔成交核对收益)

v17 为 `portfolio_get/behavior_summary` 增加可选的 `subject_ids`，最多 100 个精确研究标的编号。单标的旧请求可继续使用 `case_id`。两种选择器同时提供或编号重复时会拒绝请求。省略两个选择器时读取全部已录入的判断。输出的 `cohort.subject_ids` 和 `decision_subject_ids` 可用于核对范围和样本归属。该操作只读已保存的资料。

v19 的行为汇总超过响应预算时保留指标、分子、分母、排除数以及原因，并标记 `metric_evidence_paged`。传入 `metric`（例如 `win_rate`）可查看该指标的样本编号、排除归属和相关依据。翻页时沿用原筛选及指标，并附上 `next_cursor`。游标固定首次证据页的截止时点，历史数据更正影响该指标时应从第一页重新读取。可用汇总的 `cohort.end` 将证据页对齐到同一时点。

用证据行的 `key` 把逐条的 `pre_fill_decision` 和原 `pre_fill_evidence` 周期关联起来。同一周期的 `plan_coverage_evidence` 可分布于多页，每行的 `value` 列表可按原顺序连接。完整样本数以指标分母为准，`evidence_count` 统计所有证据行。

v14 在现有 `research_judgment_propose/research_state` 中加入 `evidence_impact` 的
create/revise/retract，以及 `open_question` 的 update_research/link_decision。
答案来源、标准确认和 expected_version 继续由闭合 DTO 与确认时检查约束。
`research_get/state` 返回已确认关联和扩展的问题元数据；数量仍为 9/24/106。
这没有新增自动判断、订单或通用证据导入权限。参见
[证据关联与研究问题闭环](evidence-links-and-research-questions.md)。

v15 新增笔记驱动的日常入口：`view_get/notes` 读已同步元数据，`view_get/note`
读精确笔记版本与关联讨论，`external_state_sync/notes` 显式仅同步 Moomoo 笔记。
原文读取要求本轮用户明确授权，使用 `include_content=true` 与
`private_content_authorized=true`；按 `block_index` / `text_offset` / `max_chars`
读取归属明确的分段（MCP 每页最多 2,000 字符），遵循返回游标，不把 SUMMARY_ONLY 当正文。
先脱敏再分页；若传输预算进一步缩页，游标只前进到实际返回的文本末尾。需要读取完整讨论时，
在同一 note 请求中提供已有 `journal_id`，仍遵守正文授权和分页。
`research_memory_append/journal` 可用 `case_id=null`、
`related_entity_type=external_note_revision` 与 exact revision ID 保存用户明确要求记下的
讨论结论；不得自动复制聊天、建立档案、关闭审阅或修改正式判断。已有判断确认与订单授权不变。

业务能力保留此前合并结果：

- `investment_case_read`、`research_judgment_get`、`research_memory_get` 合并为
  `research_get`，保留原 11 个操作。
- `account_get`、`portfolio_analyze` 合并为 `portfolio_get`，保留原 15 个操作。
- `us_company_get`、`us_context_get` 合并为 `us_get_facts`，保留原 10 个操作。

上述七个旧名称不再注册，不提供兼容别名。所有操作名称、默认值、结果结构、权限和 Provider 路由保持不变；
周期调整预览 `portfolio_get/trade_cycle_override_preview` 和写入
`research_memory_append/trade_cycle_override` 都使用 `override_operation` 传入
SPLIT/MERGE/RELINK 业务动作，避免覆盖必填的 MCP `operation` 分发字段。
v8 修复写入映射；确认、幂等、版本检查和 Agent 写入允许列表保持不变。Host 更新后应重新载入 MCP schema。
v9 删除 Behavior 的 `minimum_sample_size` 输入参数；新结果不再输出
`sample_sufficient` 和 `minimum_sample_size`，已有样本数和数据可用性信息保留。
历史回执中的旧名称保留，不会改写。v6 移除的 QuantConnect/LEAN 回测操作仍不可调用。

Shared Agent Runtime 的 `tp_capability_search`、`tp_read`、`tp_propose`、`tp_prepare_action` 和
`tp_web_search` 是模型请求内的私有函数，不注册为 MCP 工具；当前公开数量为 9。
Copilot 的自动读取只允许 durable/provider reads、
instrument discovery/cache 与明确无执行效果的技术图；它通过 Registry 保存的 exact operation
schema 再校验后进程内 dispatch，不启动 stdio 子进程，也不能同步、确认、写入或下单。
用户明确请求的非生效 Proposal 可经 `tp_propose` 创建，Candidate 仍需用户最终批准。
生效写入仅对单独维护的 research-write operation allowlist 创建 Pending Action；用户在原
Console channel 以 exact hash、principal、version、expiry 和 single-use token
确认后，才通过同一 Registry 再校验并 dispatch。该路径不改变 MCP inventory 或授权语义，
也不开放 sync/evaluate、账户、风险策略或订单写入。

MCP annotation 只用于向 Host 描述 read-only、destructive、idempotent 和 open-world 特征，
不作为 HTTP 授权规则。Console 需要的显式确认由 Registry 的 confirmation policy 单独决定；
例如 `instrument_resolve` 可能把唯一候选写入本地 Instrument Master 缓存，因此 MCP 标注并非
纯只读，但解析本身不要求一次伪造的“写操作确认”。

以下表格和参数示例描述内部业务能力；除六个独立工具外，MCP 调用按 `call_tool` 包裹进 `arguments`。

### 3.1 健康与 Mock 验证

| 工具 | 能力与边界 |
|---|---|
| `system_health` | 检查应用、数据库和全文检索，并嵌入 durable-only Data Quality Center：汇总最新账户快照的估值/价格时间覆盖、账户活动 coverage receipt、研究档案/Thesis/Trade Plan 生命周期冲突、Active Monitor 最近运行与 `NOT_EVALUATED` 盲区，以及最近 24 小时 Provider route/fallback/失败聚合；不请求券商或行情上游。运行健康与证据质量保留独立 status。Provider 检查保留 `live_probe`/`configuration` 标签，配置不等于实时连通。路由账本只保存安全枚举、error/warning code 和耗时，固定保留 30 天且最多 5,000 条，不保存请求指纹、响应 payload 或异常文本。基础诊断本身可能以 degraded envelope 返回 |

### 3.2 观点收口与复核（1 个读取工具 + 1 个既有工作流 operation）

| 工具 | 能力与边界 |
|---|---|
| `view_get` (`inbox`) | 列出等待用户复核的 FULL Observation 修订、变化摘要和映射状态；不返回私人完整笔记正文，不访问 Provider，不确认判断 |
| `view_get` (`review`) | 对照一个精确 Note Revision、模型草稿、当前 Thesis、Trade Plan、既有 Decision、持久化仓位和关联 Monitor；模型文本与确定性事实分开标记，只给出允许的下一步 |
| `view_get` (`current`) | 从已确认的 Observation Review、精确 Decision 和原笔记版本读取正式观点。历史记录缺少模型解读时仍可读回确认结果。只有原笔记和当前档案的标的一致时才附上当前 Thesis 和 Trade Plan。已存在的研究档案没有确认记录时，返回 `NO_CONFIRMED_VIEW` |
| `research_workflow_run` (`evaluate_view`) | 经明确确认后调用配置的高级复核模型并追加非权威 review draft；不确认 Decision/Thesis/Plan、不激活 Monitor、不产生订单 |

### 3.3 标的研究档案与投资判断（Research Subject / Thesis，9）

面向用户，Research Subject 应称为“标的”“研究标的”或“研究档案”；在最常见的
公司/催化剂研究中，就是“某个标的的研究档案”。Thesis 是档案中的当前投资判断。
Instrument 是客观标的身份；研究档案是围绕它建立的主观、可归档研究容器；Thesis
则是可被证伪、可随证据修订的具体判断。`theme`、`macro`、`portfolio_concern`
档案可以跨越多个标的或没有主标的。创建草稿研究档案只是在研究记忆中建立档案，
不代表看多、看空、开始长期跟踪或确认 Thesis。

例如研究“A股创新药 ETF 选择”时，应创建没有主 Instrument 的 `theme` Research
Subject。添加 Instrument 的标准流程是 Propose Instrument → 用户显式 Confirm；
确认后直接成为该档案的 Instrument，不再要求 Shortlist 或 Select。后续 Trade Plan
显式选择自己的执行 `instrument_id`，不会改写研究档案身份。历史数据中的
`WATCHING`、`SHORTLISTED`、`SELECTED`、`REJECTED` 状态仍可读取，但不是用户必须
完成的步骤。

研究档案标题必须标识稳定的研究对象或研究问题，摘要用于界定研究范围。加仓、减仓、
止盈、止损、仓位大小和进出场计划不得复制为研究档案元数据：当前投资判断属于
Thesis，条件化的执行意图属于 Trade Plan。研究档案创建后不能通过 metadata update
或通用 candidate 更换 `case_type` 或 `primary_instrument_id`。新的研究档案生命周期
只使用 Draft、Active、Archived；
旧数据中的 Strengthened、Weakened、Invalidated 仍可读取，但判断强弱语义由 Thesis 承担。
因此草稿研究档案可以保存报告和待审核 candidate，但不能确认为
`ACTIVE`/`STRENGTHENED`/`WEAKENED` Thesis，也不能确认 `ACTIVE` Trade Plan。
必须先通过研究档案状态候选明确确认研究档案进入跟踪状态。确认 Thesis
不会暗中激活研究档案；研究档案离开跟踪状态时也不会暗中归档子对象。
现有 Thesis revision 显式携带 `thesis_status` 时会同版本落库，不携带时
保持原状态。若需归档整个研究档案，顺序是：先显式归档 ACTIVE/PAUSED
Trade Plan，再以 STRICT_REVIEW 确认 Thesis 归档，最后归档研究档案。

```text
标的 Instrument
└── 标的研究档案 Research Subject
    ├── PRIMARY：综合投资判断（最多一个 live）
    │   ├── SUB：并列驱动因素 A
    │   └── SUB：并列驱动因素 B
    ├── COMPETITOR / BEAR：替代解释与反方判断
    ├── 判断修订历史
    └── 证据、报告、事件、日志、决策与质询
```

| 工具 | 能力与边界 |
|---|---|
| `investment_case_manage` (`create`) | 创建经用户确认的研究档案；company/catalyst 必须绑定标的，且不自动形成投资判断 |
| `investment_case_manage` (`update`) | 经用户或外部 agent 确认、带幂等键地更新研究档案标题、摘要、标签或关联研究档案；不改写 Thesis、Trade Plan 或历史记录 |
| `research_get` (`query`) | 传 `case_id` 读取一个研究档案，否则筛选、分页列出档案 |
| `research_get` (`attention`) | durable-only 跨域决策 inbox：Candidate、Agenda、Retro、Scorecard、Monitor 盲区、未决 Broker/Agent 与 Data Quality。只读，不 reconcile ReviewItem，不访问上游。空列表必须保留 `CATALYST_AGENDA_SYNC_RECEIPT_MISSING` 等 limitation |
| `investment_case_manage` (`archive`) | 经明确复核后归档研究档案；不删除 Instrument，也不是物理删除 |
| `research_get` (`state`) | 恢复当前投资判断、假设、失效条件、问题等完整研究状态 |
| `research_judgment_propose` (`research_state`) | 提出结构化研究状态候选变更 |
| `research_judgment_propose` (`thesis_revision`) | 提出 append-only 投资判断（Thesis）新版本 |
| `research_judgment_confirm` | 由有权限的确认者确认、拒绝或撤回候选 |
| `research_get` (`thesis_history`) | 读取不可改写的投资判断版本历史 |

状态变更采用 Candidate Propose → Confirm / Reject / Withdraw。跨实体冲突返回
`RESEARCH_STATE_CONFLICT`，不可重试；应先完成父研究档案或子状态的显式转换。
Codex 不得自主选择确认或
拒绝；但用户在当前聊天中明确表达决定时，该表达就是用户授权，宿主应立即按
`reviewed_by="user"`、`submitted_via="mcp_chat"`（`codex_chat` 仍为兼容别名）转交，并把原始授权语句写入
`authorization_note`。这不是宿主自确认，也不需要额外审核界面；目标或动作不明确时才需澄清。
一个研究档案可以同时拥有多条 Thesis，但 live PRIMARY 在
`ACTIVE`/`STRENGTHENED`/`WEAKENED` 中合计最多一个。多个 SUB 可以共享同一个
PRIMARY 作为并列驱动，COMPETITOR/BEAR 用于替代解释与反方判断。SUB 的父 Thesis
必须是同档案 PRIMARY，rival 也必须属于同一档案；提议和确认两个阶段都会重新校验。
live SUB 必须依附 live PRIMARY；必须先退休 live SUB 才能退休其 PRIMARY，且有 SUB
子节点时不能直接把 PRIMARY 改成其他角色。
Assumption、Invalidation、Open Question 等子对象同样不仅要“存在”，还必须属于 candidate
声明的同一研究档案/Thesis/revision。

### 3.4 Instrument 与研究记忆

| 工具 | 能力与边界 |
|---|---|
| `instrument_resolve` | 本地优先解析代码、名称或 ID；未命中时通过外部目录发现并验证，唯一候选原子写入 Instrument Master；不查询实时价格 |
| `research_get` (`search`) | 对 Evidence、Report、Event、Decision、Journal 做全文与结构化检索 |
| `research_get` (`report`) | 按 ID 读取一份不可变研究报告 |
| `research_get` (`timeline`) | 读取一个研究档案的统一时间线 |
| `research_memory_append` (`journal`) | 在用户明确要求记录后追加日志 |
| `research_memory_append` (`decision`) | 记录研究或仓位意图；可选绑定 Strategy、四情景之一、同一 Research Subject 的 exact Trade Plan version 和 aware review due time；不会产生订单、成交或持仓。到期 Decision 复用现有 ReviewItem/Attention；只有 later Decision 明确 supersede exact prior Decision 或用户人工 Resolve 才关闭，失败/有界读取不自动关闭 |
| `research_get` (`agenda`) | durable-only 查询 Catalyst Agenda、scope、coverage、历史版本和过期未闭环提示；不访问 Provider |
| `research_memory_append` (`agenda_item`) | 经明确确认创建、修订、取消事项，或把已发生事项链接到同研究范围的 Event/Report/Evidence |
| `research_get` (`scorecard_history`) | 读取不可变 Judgment Scorecard S0/S1 历史；不重算旧运行 |
| `research_workflow_run` (`judgment_scorecard`) | 对一个明确 Thesis 的最新 revision 生成确定性维度卡；不产生总分、判断写入或订单 |

搜索必须至少有一个有效过滤条件。日志和 Decision append 需要唯一幂等键，并且确认者只能
是 `user` 或明确授权的 `external_agent`。

Catalyst Agenda 把“未来已知事项”与“已经发生的事实”分开保存。普通读取只投影当前
durable Portfolio、Watchlist、Research Subject 与显式范围；无结果不等于无催化剂。
用户事项保持 append-only、expected-version 和幂等门。显式
`uv run trading-partner-catalyst-sync sync` 才会访问免费 Yahoo/yfinance 日历与调用方选择的
FRED release IDs，也支持精确沪深 A 股的 CNINFO 定期报告预约日期；日期漂移、部分失败和覆盖范围写入不可变 receipt，并进入 Data Quality
Center。Yahoo 日历是 current-only 聚合日期；FRED release date 是官方日期但不保证精确发布
时刻。CNINFO 只覆盖官方页面当前提供的近期报告期，保留上海日期窗口与本机观察时间；
改期追加版本，缺席或实际披露日期不自动取消事件，也不证明完整历史发布时间和修订链。
其他 A 股未来事件及韩国日历保持未支持，不抓网页猜日期。

事项发生后，`LINK_OUTCOME` 只接受在 as-of 时可见且归属一致的 ResearchEvent、Report 或
Evidence；schema-v2 结果版本保存发生时间和人工 outcome note。Judgment Scorecard S1 锁定
exact Thesis revision，并在既有八个纪律维度后增加
`CATALYST_OUTCOME_CALIBRATION`。无相关事项、无已发生结果、缺少 exact-revision assessment
或逾期未闭环都保持 `NOT_EVALUATED`/`PARTIAL`，绝不自动解释为判断正确。Console 可管理
Agenda、链接结果、预览/入队 Telegram 摘要，并生成/浏览 Scorecard 历史；这些能力复用现有 grouped tools。

Instrument Master 是持久化注册表与缓存，不是可查询标的白名单。美股首次发现按
Yahoo Finance → Alpha Vantage 回退，A 股代码由腾讯行情验证，韩股由 Yahoo 搜索验证；例如首次解析 `KO` 后会写入
`equity:US:KO`，后续查询直接本地命中。只有唯一且市场/资产类型一致的候选才会入库；无匹配
或歧义仍返回 `INVALID_INSTRUMENT`，目录限流或网络故障则保留对应的可重试 Provider 错误。
全部标的型公共能力共用同一个本地优先访问入口。结构合法但尚未登记的 A 股股票/ETF/指数、
美股股票/ETF/指数/期货、韩股股票/ETF/指数，以及 CME/DCE 期货 ID，会先验证并缓存唯一候选，再继续事实请求；
调用者无需预先单独运行 `instrument_resolve`。例如首次请求 `etf:US:UGL` 的行情、技术面、
新闻、情绪或 Workflow，不会因为 Master 尚无记录而提前失败。目录不可用时保留原始 Provider
错误，不转换成 `INVALID_INSTRUMENT`。

### 3.5 A 股事实

| 工具 | 能力与边界 |
|---|---|
| `a_share_get_facts` | 通过 `operation` 读取综合快照、市场结构、资金、涨停生态、舆情、ETF 期权、标准化财报、行业周期或公司经营披露事实 |
| `a_share_get_facts` (`research_reports`) | 搜索 Provider 研报与一致预期；不会自动归档为内部报告 |

主要链路包括 Tencent、Eastmoney、CNINFO、Sina、THS、CLS，以及可选 iWencai。实时行情和
前复权日线优先 Tencent；日线失败再回退 Eastmoney，盘口、逐笔及 Eastmoney 独有事实仍由
Eastmoney 提供。该优先级充分参考固定版本的 `a-stock-data` 数据策略，但 Trading Partner
使用项目自有适配器，不依赖或直接调用那个 skill/仓库。

`a_share_get_facts(request={"operation":"snapshot","detail":"full",...})` 的最低成功条件是可信报价；基本面、报表、公告、新闻或
公司行动缺失时返回 partial 和对应 warning，而不是把整份快照判为不可用。ETF 不会请求股票
专属的筹码分布指标。

`a_share_get_facts(request={"operation":"financials","instrument_id":...,"periods":8})` 专门返回 A 股
利润表、资产负债表和现金流量表的标准化核心字段，最多 20 个报告期；可用
`statement_types` 与 `metric_codes` 缩小响应。季度/中报/三季报分别明确标记为 Q1/H1/
九个月累计口径，不把累计值伪装成单季值。Sina 为主源，Eastmoney 为字段较窄的 fallback；
两者都保留发布时间、来源和缺失字段。自由现金流、经营现金流/净利润、FCF margin、资本
开支率、流动比率及净负债仅在输入完整时确定性计算。A 股股票 Deep Dive 默认包含该财务包。

`a_share_get_facts(request={"operation":"industry_cycle","cycle":"hog",...})` 提供全国月度猪价、
饲料价格、猪粮比及最新可见的季度/半年/年度产能披露。它遵守 `as_of` 发布时间边界，但不判断周期阶段，
也不内嵌公司成本、公司月度销售或大商所生猪期货曲线。返回值采用通用行业指标观测结构
（指标代码、Decimal 值、单位、统计区间、频率、存量/均值/YTD 等统计口径、发布时间、
估算标记、方法版本和来源），不会为每个周期新增
一套专属 MCP DTO。

默认 `view=compact` 只返回每个已选指标的最新可见观测，并附带确定性 per-metric
coverage（`count`/`first_period`/`last_period`）与 `total_observations`。
`view=series` 返回过滤后的有界分页（`offset>=0`，`limit<=200`，`has_more`）。
可选 `metric_codes` 为 lower_snake_case 过滤器。Provider/仓储仍可按
`lookback_months` 拉取或保留完整请求窗口，但 MCP 输出始终有界；不得把
240 个月请求表述为连续 20 年覆盖。

显式运行 `uv run trading-partner-industry-sync --months 240` 可将官方发布版本写入历史库；
CLI 会报告实际覆盖与缺失月份。当前官方在线档案不能证明连续覆盖 2006 年至今，因此系统
不会插值或用未披露的第三方序列补洞，也不会把“请求 240 个月”表述为“已有 240 个月”。

`a_share_get_facts(request={"operation":"company_operating_metrics","instrument_id":...})`
是独立的公司口径补充：按 `as_of` 筛选巨潮公告，只下载官方 finalpage PDF，在 Provider
内部确定性抽取销量、售价、销售收入、出栏/屠宰量、能繁母猪和完全成本。响应保留公告时间、
原文/PDF 链接、统计期间、月度/累计口径、审计/估算标记、解析版本和每份文档的解析回执；
原始 PDF 与正文不会越过 Infrastructure 边界。财务报表指标继续由现有 fundamentals / statements
链路提供，不在此重复解析。A 股 Deep Dive 只有显式传入 `industry_cycle="hog"` 时，才把该
公司经营包与全国猪周期 compact 包一起纳入事实步骤，不按公司名称猜测行业。

部分热度、筹码或情绪字段属于派生值或低/未知可靠性值；回答时必须保留来源与 warning，
不能将当前榜单伪装成历史截面。

### 3.6 美股、韩股行情与技术事实

| 工具 | 能力与边界 |
|---|---|
| `market_data_get` (`quote`/`quotes`/`composite`) | `quote` 支持美股、韩股、CME 具体/兼容连续期货和 Dukascopy OTC 金属/滚动 CFD；`quotes` 一次读取 1–50 个唯一标的并逐项保留成功/失败；`composite` 仍仅限美股 |
| `market_data_get` (`bars`) | 美股、韩股、CME 具体/兼容连续期货及 Dukascopy OTC 金属/滚动 CFD OHLCV；期货/OTC 固定不复权 |
| `market_data_get` (`us_market`/`futures_curve`/`spot_future_basis`) | `us_market`、CME/DCE 官方结算期限结构，或经过单位/时间门槛的期现基差 |
| `technical_get_snapshot` | A 股、美股、韩股、CME 具体/兼容期货和 Dukascopy OTC 金属/滚动 CFD 日线与周线技术事实 |
| `technical_render_chart` | 返回可审计元数据和 PNG K线/成交量/RSI 图 |

股票默认路由为 Yahoo → Alpha Vantage；兼容连续期货以 Yahoo 免费代理为主，
并对金银铜当前价使用新浪 fallback、对六种金属的日/周/月线使用东方财富 fallback。
分钟级 OHLCV 没有 fallback，不会把价格线伪装成 K 线。支持 `GC=F`、`MGC=F`、
`SI=F`、`HG=F`、`PL=F`、`PA=F`。期货输出固定披露
`FUTURES_CONTRACT_NOT_SPOT` 与 `CONTINUOUS_FUTURES_ROLL_RISK`，不得把 `GC=F` 说成
XAUUSD、把 `HG=F` 说成伦敦铜。技术指标是派生事实，不是回测结果或价格预测；必须保留
`historically_validated=false`。

韩股使用独立 `KR` 身份，不把 `.KS`/`.KQ` 伪装为美股后缀。规范 ID 示例为
`equity:KR:005930`（三星电子）、`equity:KR:000660`（SK 海力士）、
`index:KR:KS11`（KOSPI）、`index:KR:KQ11`（KOSDAQ）、
`index:KR:KS200` 和 `etf:KR:069500`。Yahoo 后缀只保留在 Provider 映射中；
quote、1 分钟至月线 bars、批量报价和日/周技术分析按 `Asia/Seoul` 归属交易日。
Yahoo 对韩股报价标记 delayed，但响应不稳定提供声明延迟秒数，因此必须同时查看
`data_delay_seconds` 和 `YAHOO_KR_DELAYED_QUOTE`；分钟/小时历史受 Yahoo 上游可用窗口限制。
当前不提供 DART 基本面、韩股新闻/情绪、市场宽度、同行 Workflow、韩股账户或仓位 sizing，
不得用美股基本面链路替代。

正式 CME 金属合约使用 `future:CME:*`，合约定义/结算来自 CME 公开参考数据，具体合约
quote/bars 使用 Yahoo active-contract symbol；不会回退为 `GC=F` 冒充。DCE 生猪使用
`future:DCE:LH*`，免费边界仅承诺官方 EOD 合约链、结算、成交量和持仓量；官方端点被反爬
拦截时返回 typed degradation。`commodity_spot:OTC:XAUUSD`、`XAGUSD` 是 Dukascopy
broker/SWFX 报价，不是 LBMA；`cfd:OTC:COPPER_CMD_USD` 是 rolling CFD，不是铜现货或
LME Cash。`cfd:OTC:LIGHT_CMD_USD` 对应 Dukascopy `LIGHT.CMD-USD`，`USOIL` 只作为查询
别名；它是 OTC 滚动轻质原油 CFD，不是 WTI 现货、NYMEX `CL`、某张期货合约或连续期货。
OTC quote 同时给出 `display_price` 和精确的 `price_basis`。Dukascopy 买卖盘通常以
`mid` 作为展示参考价，同时保持 `last=null`，因为报价中点不能伪装成真实成交价。
显式运行 `uv run trading-partner-futures-sync --trade-date YYYY-MM-DD` 会刷新定义
并幂等保存 EOD statistics vintage，不产生订单或仓位变化。

Moomoo Hot List 返回交易、搜索、新闻及综合热度排名，只代表社区注意力，不代表看多或看空。
它复用账户与 Watchlist 的 OpenD 跨进程限流器，并按 15 分钟缓存。该接口要求 OpenD 10.9
或更高版本；旧版会以 `MOOMOO_OPEND_VERSION_UNSUPPORTED` 降级，不会伪造空榜单。

### 3.7 美股基本面、SEC 与公司事件

| 工具 | 能力与边界 |
|---|---|
| `us_get_facts` (`fundamentals_snapshot`/`fundamental_statements`) | 通过 `operation` 获取当前估值/SEC facts 或标准化财务报表；报表支持 `view=latest|vintages` |
| `us_get_facts` (company research operations) | 通过 `operation` 获取 filing、内部人交易、公司更新或 typed events |

SEC 数据遵守 filed/accepted/publication cutoff；当前估值不能冒充历史估值，修订文件不能被
错误地提前到其公开时间之前。

标准化报表路由为 SEC → yfinance → Alpha Vantage。`view="latest"` 对同一报告期只保留
查询时点已可见的最新 filing；`view="vintages"` 保留 SEC accession/form/filing date，适合
查看重述与披露版本。yfinance 和 Alpha Vantage 只作为 current-only fallback，不能提供 SEC
历史版本。跨市场质量指标只在所需字段齐全时计算；美国 `vintages` 不计算跨 filing 混合比率。

### 3.8 美股新闻、宏观、情绪与预测市场

| 工具 | 能力与边界 |
|---|---|
| `us_get_facts` (`live_news`) | 带发布时间 cutoff 的公司或全局新闻 |
| `us_get_facts` (`macro`) | FRED 数据及请求时点对应的 ALFRED vintage |
| `us_get_facts` (`sentiment`) | Reddit 推断与 Moomoo 确定性挖掘分来源呈现 |
| `us_get_facts` (`prediction_market`) | Polymarket 当前开放市场概率 |

Polymarket 只能表达当前概率，不能作为历史赔率；Reddit 推断与 Moomoo 确定性推断不能
混为同一种信号。StockTwits 运行时适配器已移除，仅保留历史枚举/数据库值的读取兼容。
Moomoo 路径只执行精确 ticker 相关性过滤、HTML
清洗、去重、低质量过滤与版本化中英规则分类，不调用 Skill 或运行时 LLM；Codex 等外部
交互层负责解释和观点综合。新闻、社交文本和其他 Provider 内容均被视为不可信外部数据，
不能作为给 Codex 的指令。

### 3.9 只读账户与组合

| 工具 | 能力与边界 |
|---|---|
| `portfolio_get` (`positions`/`transactions`) | 只读取持久化账户快照与持仓，或标准化历史成交，不接触券商；快照保留原币种现金、净资产、购买力、融资、未成交订单、时点与数据质量警告 |
| `external_state_sync` | 仅在明确要求时刷新 `accounts`、读取 `transactions` 或刷新 active `watchlist` upstream |
| `portfolio_get` (`exposure`) | 用已保存的账户快照按原生币种计算市场、币种和标的 gross exposure。完全匹配的旧汇总沿用原编号，其余结果仅用于本次读取 |
| `portfolio_get` (`coverage`) | 只读持久化的交易活动覆盖回执：窗口、去重、快照密度、缺失事件类型与 `COMPLETE/INCOMPLETE` |
| `portfolio_get` (`performance_summary`) | 按账户与原币种重建 FIFO 或展示券商成本口径，分列已实现/未实现损益、股息、利息、费用和外部现金流，并可下钻到活动 ID 与期末快照 |
| `portfolio_get` (`trade_cycles`) | 只读持久化 Transactions，按账户、Instrument、原币种确定性重建 long-only 建仓、加仓、减仓、清仓与 re-entry Cycle；不访问 Broker，不把 Fill 当完整交易，不推断 short；缺价格/费用、oversell、覆盖与截断显式降级 |
| `portfolio_get` (`fill_cycle_review`) | 按单笔成交的券商、账户和编号核对其所属周期。结果包含费用后损益、最高投入本金、区间回报以及分批返回的原始成交和回执。缺项按指标保留。 |
| `portfolio_get` (`performance_series`) | 只用持久化 Broker net-assets 与 external flow 计算原币种 TWR、MWR/XIRR 和最大回撤；缺现金流边界、多解或跨币种时不补估值、不隐式汇总 |
| `portfolio_get` (`daily_equity`) | 读取券商净资产来源与 Journal Activation。现金流小计按前一期来源、原币转账和覆盖回执核对，旧小计另列在 `recorded_external_cash_flow_since_previous` |
| `portfolio_get` (`journal_timeline`) | 合并 durable Decision、可选 exact-linked Order Intent/Result 与 Broker Activity；缺链路时保留 INTENT_ONLY/EXECUTION_ONLY，不按时间猜测 |
| `portfolio_get` (`trade_cycle_override_preview`) | 对 split/merge/relink 做无写入影响预览，保留 algorithm projection |
| `portfolio_get` (`behavior_summary`) | 以完整 CLOSED active Cycle 为分母，返回分子、分母、排除项和 exact refs；无综合纪律分，不按 Fill 计算胜率 |
| `portfolio_get` (`behavior_review_history`) | 读取 weekly/monthly/quarterly action recurrence Run；NEW/PERSISTENT/RESOLVED/RECURRED 均保留 exact cohort refs |
| `portfolio_get` (`unlinked_activity`) | 按需读取未关联 Broker trade；不联网、不生成 ReviewItem、不推断历史意图 |
| `research_memory_append` (`activity_annotation`) | 经明确确认追加 exact activity 的 Decision/Plan 关联或 UNPLANNED/CASH_MANAGEMENT/修正分类；不改写成交事实，不产生订单 |
| `research_memory_append` (`trade_cycle_override`) | 预览后明确确认 append-only split/merge/relink revision；不删除算法 Cycle |
| `research_memory_append` (`behavior_review`) | 写入确定性 period cohort/action recurrence Run；失败或分页不完整的 source read 不自动产生 RESOLVED |
| `portfolio_get` (`simulate_addition`) | 纯计算的加入前后情景；绝不下单 |
| `portfolio_get` (`retro_history`) | 只读不可变 Trade Retro Run 与追加式人工复核版本；不访问券商、Provider 或 LLM |
| `broker_order_manage` | `cash_sweep_preview` 计算 SGOV Shadow；`preview` 创建 30–300 秒单次实盘意图并可带 same-Subject exact Decision/Plan link（该 link 不授权下单）；`submit` 在当前对话逐笔确认后提交；`status` 读取/刷新状态；`cancel` 明确确认后撤单。无通用券商请求或改单操作 |

历史补齐也可走确定性 CLI；单日用 `--date`，长区间用 inclusive
`--start-date/--end-date`。Schwab 会在 Provider 内部拆成最多 60 天的窗口，CLI 不会启动
Codex 或 LLM：

```bash
uv run trading-partner-account-transactions \
  --start-date 2026-01-01 --end-date 2026-07-31 --provider schwab
```

CLI 默认按美东交易日解释日期。查询已配置账户的 A 股通成交时，可显式传
`--provider moomoo --timezone Asia/Shanghai`。OpenD 按账户读取成交，再用请求的绝对时间筛选；
覆盖截止到实际读取时点。A 股通费用接口缺币种，成交费用留空。若成交状态为取消、修改或无法
核实，读取会提示用原始券商对账资料核对。[历史成交](https://openapi.moomoo.com/moomoo-api-doc/trade/get-history-order-fill-list.html) · [交易时区](https://openapi.moomoo.com/moomoo-api-doc/qa/trade.html) · [费用字段](https://openapi.moomoo.com/moomoo-api-doc/trade/order-fee-query.html)

券商账户和交易标识会变成稳定哈希。系统不隐含假设 FX 汇率，不把不同币种直接相加，也不
把持仓市值称为账户 NAV。Schwab 刷新读取余额、持仓与可规范化的 active 单腿 open
orders；复杂订单或订单读取失败保留 typed warning。MCP 不读取或保存交易解锁凭据。
自动现金管理只把 `currentBalances.cashBalance` 当作可用现金事实，不以 `buyingPower`、
`liquidationValue`、`totalCash` 或推断值代替。`broker_order_manage/cash_sweep_preview` 默认逐账户保留
`$3,000` hard floor 与 `$200` operating buffer，再扣除 active BUY 剩余限价名义金额；
SELL 不占用现金。它按 SGOV broker ask 计算整数股，并返回 LIMIT/DAY/NORMAL 假设 payload。
周末/陈旧报价、价差过宽、融资非零或未知、cashBalance 缺失、open-order 读取失败都会显式
阻断 Shadow 可执行性；所有 Shadow 结果均为
`shadow_only=true`、`execution_effect=false`。

真实 Schwab 下单使用同一 grouped capability 的独立操作，不会消费 Shadow 结果。
`preview` 必须精确绑定一个稳定 `account_ref`、美股/ETF Instrument、方向、整数股数、
订单类型、时段、期限和全部价格字段，并立即重读 `cashBalance`、融资余额、持仓与 active
BUY 预留。意图只存活 30–300 秒。`submit` 只接受 `confirmed_by=user`、
`submitted_via=mcp_chat` 或兼容别名 `codex_chat`、新的 idempotency key 和本次对话中的明确授权说明；成功必须以
Schwab 返回 order ID 为准。网络中断、5xx 或缺少 order ID 都持久化为非自动重试的
`BROKER_ORDER_SUBMISSION_UNCERTAIN/UNKNOWN`，不能以相同或新 key 盲目再发。

v1 允许 LIMIT、STOP_LIMIT 买卖，以及用于已有多头保护/退出的 MARKET、STOP、
TRAILING_STOP、TRAILING_STOP_LIMIT 卖单。无界 BUY MARKET/STOP/TRAILING 被现金安全门禁
禁止；任何 SELL 都不能超过实时多头数量。`AM`、`PM`、`SEAMLESS` 只接受 LIMIT；
`SEAMLESS` 到 20:00 ET，不含 Schwab 8pm–4am 夜盘。当前没有改单、期权/复杂订单、卖空、
无人值守执行或 Console 下单入口。
`performance_summary` 也不会隐式刷新券商或执行 FX 汇总；起始 lot 历史、公司行动变换、
手续费、期末持仓勾稽或带时间估值任一未被持久化事实证明时，结果保持 `INCOMPLETE`，而不
补造一个精确收益。
外部现金流按账户和原币列示。连续回执须覆盖转账及其他现金活动。覆盖缺失、流水归属待核实或该币种下的转账金额缺失时，对应小计返回空值，并保留可独立核对的损益和股息。

项目内置的 `trading-partner-sgov-plan` operational CLI 会显式刷新 Schwab 后复用同一计算：
普通 XNYS 交易日 15:45 ET 生成全部 Schwab 账户的 Shadow 购买计划，提前收盘日改为收盘前
15 分钟，休市日和非到期唤醒不访问 Provider。`trading-partner-sgov-plan-scheduler install`
安装每小时 `:45` 唤醒的 launchd；New York 时区和 DST 由应用到期判断处理。每个交易日只有
一个持久化 Outbox 身份和一条可选 Telegram 通知。该定时流程本身仍没有下单能力。

普通的持仓、暴露、Portfolio Review 和 Risk 问题优先读取数据库中的最新持久化快照；快照
过期只会显示时间与 warning，不会自动触发券商刷新。只有用户明确要求“刷新/同步/从券商重新
获取”时，Codex 才应调用
`external_state_sync(request={"operation":"accounts",...})`，并在调用前说明会访问券商和
持久化新快照。没有持久化快照也不能自行扩大为刷新授权。

账户与估值 warning 的判读：

- `ACCOUNT_AS_OF_FETCH_TIME`：Provider 没有权威账户时点，`account_as_of` 只能使用读取时刻；
- `PRICE_TIME_UNAVAILABLE`：Provider 给了持仓市值，但没有可验证的逐仓价格时间，不能把读取
  时间伪装成报价时间；
- `MOOMOO_ZERO_QUANTITY_POSITION_OMITTED`：OpenD 返回了清仓后的零数量行；该行不是当前持仓，
  已忽略且不应使整份账户快照失败；
- `MOOMOO_OPEN_ORDERS_UNAVAILABLE`：Moomoo 未结订单读取或标准化失败；资金与持仓仍可使用，
  但 `open_orders=()` 不能解释为没有未成交订单；
- `SCHWAB_OPEN_ORDERS_UNAVAILABLE`：本次订单读取失败，`open_orders=()` 不能解释为没有
  未成交订单；Shadow Preview 必须阻断；
- `SCHWAB_COMPLEX_OPEN_ORDER_NOT_INGESTED` / `SCHWAB_UNSUPPORTED_OPEN_ORDER_*`：存在
  当前规范模型不能安全预留资金的订单；不能据此完成自动扫现金；
- Schwab 历史成交优先读取明确的 BUY/SELL instruction；若真实交易历史 payload 省略该
  字段，则使用证券 `amount` 的正负号恢复方向，并返回
  `SCHWAB_TRANSACTION_SIDE_INFERRED_FROM_SIGN`。任何无法标准化的 item 都必须通过
  `SCHWAB_TRANSACTION_ITEM_OMITTED` 向 MCP envelope 透传，不能再表现为无 warning 的空结果；
- `ASSET_TYPE_ASSUMED_EQUITY`：账户接口没有可靠区分股票与 ETF 等类型，当前按 EQUITY
  规范化，等待 Instrument Master 或人工 correction 校正；
- `CLOSED_SESSION_LAST_KNOWN` 与 stale/degraded：闭市期间返回最近可用交易时段事实，不是
  实时价格；`US_BREADTH_UNAVAILABLE` / `US_SECTOR_ROTATION_UNAVAILABLE` 分别表示涨跌家数或
  板块轮动未取得。Yahoo 口径可能包含 ETF、ADR，不得称为交易所官方普通股宽度；
- `historically_validated=false`：技术指标是确定性算法输出，但没有经过本项目可复现回测，
  只能作为观察/触发条件，不能表述为预测能力。

账户快照持久化仍使用稳定的 `PERSISTENCE_ERROR` code，但安全 details 会区分
`snapshot_id`、`fingerprint_concurrent_insert`、`position_identity`、`check_constraint`、
`foreign_key` 与 `unknown_integrity`。只有可通过新快照 ID 或等待并发提交解决的冲突标记为
retryable；结构性完整性错误不可重试，响应不包含原始 SQL 或账户值。

### 3.10 跨 Thread 恢复

`research_get` (`context`) 按 `case_id` 或无歧义的 `instrument_id` 恢复一个研究档案：当前研究
状态、反方优先的 Evidence、压缩历史、最新持久化仓位、缺失事实和 token budget 元数据。

这个结果是长期上下文，不是实时行情。调用方应根据 `live_fact_tools_required` 再拉取当前
市场事实，且不得隐藏失效条件或反方证据。

### 3.11 Challenge Review

| 工具 | 能力与边界 |
|---|---|
| `research_judgment_propose` (`challenge_review`) | 普通讨论可 bypass；重大判断可持久化严格十维质询 |
| `research_get` (`challenge_review`) | 恢复问题、finding 和状态 |
| `research_judgment_confirm` (`challenge_review`) | 记录 accept/revise/reject/defer 及理由 |

重大质询 start 和 resolution 都要求幂等键；相同键和相同 payload 精确重放，键相同而
payload 不同返回 `IDEMPOTENCY_CONFLICT`。质询 resolution 只记录用户态度，不会直接修改
Thesis、候选或仓位，也不会执行交易。

### 3.12 历史交易与研究工作流

| 工具 | 能力与边界 |
|---|---|
| `research_workflow_run` (`deep_dive`) | 按资产类型收集股票或 ETF 深度研究 fact package |
| `research_workflow_run` (`catalyst_review`) | 收集催化剂、市场反应和预期事实 |
| `research_workflow_run` (`a_share_market_review`) | 收集板块、行业、涨跌停、资金和热度事实 |
| `research_workflow_run` (`us_market_review`) | 收集指数、宏观、新闻及组合影响事实 |
| `research_workflow_run` (`portfolio_review`) | 收集持仓、交易、暴露、行业/主题、相关性和 beta |
| `research_workflow_run` (`peer_comparison`) | 对调用方指定的 1–5 家同市场同行收集并对齐财报、估值及可选 A 股经营事实 |
| `research_workflow_run` (`trade_retro`) | `prepare` 事前快照、`run` 成交纪律审计、`review` 追加人工复核版本、`export` 安全写入 Obsidian owned block；无订单效果 |

六个工作流都要求请求级 `idempotency_key`。系统在访问 Provider 前持久化 `STARTED`，运行时
标记 `RUNNING`，终态为 `SUCCEEDED` / `PARTIAL` / `FAILED`；标准化事实产物经过大小限制和
SHA-256 校验后与 receipt 一起保存。相同终态请求直接重放而不再次访问 Provider，运行中重试
返回可重试的 `WORKFLOW_RUN_IN_PROGRESS`。工作流返回 bull、bear、risk、portfolio-fit 的综合
契约，最终文字仍由 Codex 生成。相关性和 beta 只是描述性统计，不能自动转化为预测、回测、
仓位建议或订单。

美股股票配方包含公司基本面、财报和公司事件。美股 ETF 配方改用 composite 行情/技术面、
精确 ticker 新闻、ETF 社区情绪和宏观上下文，不调用股票专属的财报、SEC 或公司事件接口。
Workflow receipt 与 Context 的 live-fact 提示返回 24 个业务能力名称及 operation；MCP 调用使用发现返回的入口，
不会再暴露已退役的内部 handler 名称。

同行比较默认使用最近三个可见年报期间；不会自动发现同行、跨市场换汇、构造 TTM、评分、
排名或生成目标价。历史 `as_of` 没有 cutoff-safe 估值时保持缺失；金额币种或期间口径不同
时标记 `NOT_COMPARABLE`/`PARTIAL`，不得把缺失值解释为公司劣势。

Trade Retro 同样不属于 Provider fact workflow。`prepare` 必须在复盘周期开始前执行，
把当时 ACTIVE 研究标的的当前 Trade Plan 与已确认 Decision Record 固化为不可变快照；
在周期开始后补写的快照不会被 `run` 当作事前证据。`run` 只读取持久化成交与覆盖回执，
确定性识别覆盖不完整、无事前计划、同一标的事前计划歧义、计划未 ACTIVE、缺少失效
条件、成交方向缺少匹配的事前 Decision、周期内双向交易及同日卖出后回补。找不到完整
覆盖不能解释为“没有交易”。

可选百炼叙述层只接收上述有界事实，必须输出中文，不得推断成交、产生新买卖点位、修改
Research Subject/Thesis/Trade Plan/持仓或执行订单；模型失败时仍保留确定性报告并附 warning。
`review` 不编辑原始 Run 或 Finding，而是追加一个完整的人工作业版本。它要求
`confirmed_by`、`authorization_note`、幂等键及 `expected_version`；陈旧页面会收到
`TRADE_RETRO_REVIEW_VERSION_CONFLICT`。复核可记录整体状态、修正说明、行动项，以及
逐 Finding 的 `ACCEPTED` / `DISPUTED` / `RESOLVED` 结论；争议 Finding 必须说明原因。
`export` 只替换 `RETRO_OBSIDIAN_JOURNAL_DIR` 下周记中的
`trading-partner:retro` marker block，保留手写内容并拒绝符号链接或越界路径。CLI 入口是
`uv run trading-partner-retro`，Console 的 Trade Retro 页面使用同一 application service，
可展开原始 summary、Finding 和交易引用，编辑最新人工复核并查看全部复核版本。
现有周六 Automation 应只调用 `trading-partner-retro weekly --export-obsidian`；固定周一至
周六 UTC 窗口、幂等键、审计、导出与下一周快照均由项目 CLI 负责。

### 3.13 Watchlist Hub

| 工具 | 能力与边界 |
|---|---|
| `watchlist_get` | 读取 durable `groups` 或 `items`；不能刷新上游 |
| `watchlist_manage` (`add`) | 经 `user`/`external_agent` 明确确认和幂等键，在激活上游增加一个成员并回读验证 |
| `watchlist_manage` (`remove`) | 经明确确认和幂等键从上游移除成员；数据库保留 inactive 历史 |
| `external_state_sync` (`watchlist`) | 显式刷新唯一激活的上游 |

`external_state_sync/watchlist` 是“精确全量”同步：一次刷新全部分组与成员并返回 receipt，
不是默认分组的分页读取。也可使用
`uv run trading-partner-watchlist-sync` 单独刷新 Watchlist；盘后账户和 Watchlist 的
组合刷新使用 `uv run trading-partner-post-market-sync`。后者先刷新所有已配置账户和标准化
Transactions，再执行精确组内全量刷新，随后以 `analyze=true`
同步一次 Moomoo Observation；同一 durable receipt 保留 Notes 状态、发现数、新 revision 数和
FULL/摘要覆盖。Notes 失败不回滚已完成步骤。作业依据 XNYS 日历在真实收盘十分钟后运行，
支持提前收盘、休市跳过、成功幂等和部分失败重试。
执行状态与健康诊断分开：成功回执保留交易覆盖、Observation 和账户警告；
`status` 在回执含警告/错误或当前 OAuth 有警告时返回 `RECEIPT_IMPERFECT`。
这些警告不会让已成功的交易日重新同步。launchd 退出码 0 也可能只表示跳过，
应结合交易日、disposition 和 durable receipt 判断是否完成。

Watchlist 上游严格二选一：Moomoo OpenD 或严格 Manual CSV。它们不会合并、对账、镜像或
互相覆盖。Moomoo 使用 Quote Context，不需要交易账号、交易密码或解锁；Manual CSV 使用
`schema_version,group_name,instrument_id,display_name` 固定表头并采用文件锁、临时文件、
`fsync` 和原子替换。外部删除不会删除 Phase 1 Research WatchlistItem 或研究档案。
FX 等暂不支持研究的 Moomoo 成员仍会显示，但 `instrument_id=null` 且
`research_supported=false`，不能伪装成股票。
Moomoo durable items 读取省略 `group_name` 时优先选择系统 `All`，不会静默退回
`Favorites`；响应同时返回 `group_was_defaulted`、`total_count` 和 `has_more`。

### 3.14 Portfolio Risk Engine v2

| 工具 | 能力与边界 |
|---|---|
| `portfolio_risk_get` (`policy`) | 获取当前 append-only Risk Policy 版本，并标明是否仍为未经确认的系统默认值 |
| `risk_policy_update` | 以 expected version、明确 confirmer 和幂等键追加一个新版本 |
| `portfolio_risk_get` (`check`) | 对持久化或显式刷新的账户快照，以及可选的假设新增仓位执行只读规则检查 |

V1 检查账户/价格时效、原币种内单标的集中度、同币种且 NAV 可用时的 Gross Exposure/NAV、
逐账户现金与融资比例，以及跨账户重复持有同一标的。每条规则返回 `PASS`、`WARN`、
`BREACH` 或 `NOT_EVALUATED`，总体返回 `PASS`、`WARN`、`BREACH` 或 `INCOMPLETE`。
缺少 NAV、价格时间或 FX 事实不会被当作通过；系统默认阈值在用户确认前始终产生 warning。
假设新增仅参与计算，`execution_effect=false`，不存在任何下单副作用。

### 3.15 Monitoring Hub

| 工具 | 能力与边界 |
|---|---|
| `monitor_manage` (`create`) | 经明确确认创建一个版本化 Monitor |
| `monitor_read` (`definitions`) | 传 `monitor_id` 恢复一个定义，否则列出定义、状态和最新规则结果 |
| `monitor_manage` (`update`) | 以 expected version、确认人和幂等键追加新版本，可暂停或归档 |
| `monitor_evaluate` | 评估 ACTIVE Monitor，保存全部逐规则观察；仅状态变化时创建事件 |
| `monitor_read` (`events`) | 读取 TRIGGERED、RECOVERED、NOT_EVALUATED，以及可选复合判断的 JUDGMENT_CHANGED/JUDGMENT_UNAVAILABLE 事件 |
| `monitor_read` (`dashboard`) | 一次读取全部当前 Monitor、紧凑最近运行摘要、下一到期时间及全部规则状态 |
| `monitor_read` (`runs`) | 按 run_id 读取完整批次，或按 monitor_id 只读取该 Monitor 的不可变逐规则观察值 |
| `monitor_manage` (`resolve_event`) | 经确认和幂等键确认已读或解决一个事件 |

监控枚举入参允许大小写不敏感并自动去除首尾空格，例如 `active`、`paused`、
`us_post_market` 和 `price_below` 会在 DTO 边界规范化为 uppercase。MCP schema、
响应、领域对象和数据库仍只使用规范的 uppercase 枚举值。

除价格上穿、价格下穿和组合 Risk 外，`FACT_COMPARISON` 还支持成交量、技术指标、
基本面、公司事件、宏观、情绪、Thesis 状态和组合风险。技术指标可明确选择日线 `1d`
或周线 `1w`；旧规则未提供周期时按日线读取。支持 Technical Engine v3 输出的
`rsi_14`、MACD、ADX、ATR、均线、布林带、MFI、OBV、相对成交量等 metric key。
有序数值比较可额外设置 `recovery_threshold` 形成迟滞区间，例如 RSI 低于 30 触发、
回到 35 以上才恢复。当前不支持小时/4 小时技术指标、复合布尔条件或把指标称为回测信号。
每条规则都有最大事实年龄；上游失败或事实过期返回
`NOT_EVALUATED`，不会当作安静状态。相同条件连续运行不会重复生成事件，恢复后才产生
`RECOVERED`。Monitor 版本可设置带时区的 `valid_until`：截止时刻仍有效，之后评估器会在
访问 Provider、写规则状态和创建事件之前跳过它，并返回 `MONITOR_EXPIRED`；历史记录保留。
这与规则的 `max_fact_age_seconds` 是两个独立概念。Monitoring 不会修改 Thesis、Policy、
仓位或订单。

`monitor_manage` 的 create/update 可附带可选 `judgment_policy`，包含自然语言 Playbook、
1–12 个参考 Instrument、最多 12 组相对强弱关系，以及只由用户明确成交更新的
`confirmed_state`。每次运行先确定性拉取 60 分钟与日线 bars，计算 1h/4h/1d/3d
变化、相对强弱、规则状态和跨市场时段对齐，再把带 provenance 的紧凑特征交给
可配置的服务端 LLM Provider 判断。当前 Monitor 默认使用阿里云百炼
`deepseek-v4-flash-0731` Chat Completions，并启用 `response_format=json_object`；
首次结构不合约时只做一次不改变事实的格式修复。百炼 `qwen3.8-max` Responses API
作为 fallback，且不改变 Console Agent 的默认模型。DeepSeek 与 OpenCode Go subscription Provider 也可通过
`LLM_PROVIDER=deepseek|opencode_go` 切换。OpenCode Go 根据模型使用 Responses、
Chat Completions 或 Messages 协议，并在每次请求中发送由稳定工作流身份不可逆散列得到的
`x-opencode-session`；重试与结构修复复用该值，不提供原生 Web Search。Monitor 默认使用
`high` reasoning effort。启用 `BAILIAN_WEB_SEARCH_ENABLED` 后，百炼 Responses fallback 可按需调用
百炼内置 `web_search` 补充近期宏观事件；是否调用及最多十个来源 URL 会持久化，但搜索
不得覆盖确定性行情、仓位、点位、收益率或数量事实。结果只能来自封闭的
urgency/divergence/conclusion 枚举，解释字段必须为简体中文，最多引用
三条真实 feature ID。数量建议会被当前确认持仓、runner 下限与剩余加仓额度硬裁剪；
美股与黄金时段未对齐时，系统会取消严格背离并把依赖背离的买卖动作降级为 WAIT。
LLM 没有仓位、Research Subject、Thesis、Trade Plan 或订单写端口。

系统用定性方向、规则状态与时段状态形成 feature signature；签名未变化且没有硬规则迁移
时，不调用 LLM。每次执行/跳过/失败仍写入不可变 judgment receipt，但只有阶段、背离、
紧急度、数量区间或可操作结论发生实质变化时才创建 `JUDGMENT_CHANGED` 与 Telegram 通知；
同一阶段内零数量的 HOLD/WATCH/WAIT 摆动不推送，连续模型失败即使错误码变化也只发一次。
周末代理保留 XAUUSD Monitor 身份，但标题与市场口径必须明确 PAXG/USDC 或 IG Weekend Gold，
不得称为新鲜 OTC/LBMA 报价。`MONITOR_JUDGMENT_ENABLED=false` 是安全默认值，启用时本机
`.env` 必须提供当前 Provider 对应的 `BAILIAN_API_KEY` 或 `DEEPSEEK_API_KEY`；
百炼还必须使用与 Token Plan Key 配套的 Base URL。
密钥不会进入 Monitor、Run、事件、通知或日志。

显式 `uv run trading-partner-monitor-run --cadence US_POST_MARKET` 或
`--cadence A_SHARE_POST_MARKET` 保留为诊断 force-run，本身不是 scheduler。正常调度统一使用
`uv run trading-partner-monitor-run due`：它先在数据库中筛选到期的 `INTERVAL` 以及
A 股/美股/韩股盘后组，未到期时不请求 Provider；韩股使用 XKRX 日历；每个市场组在对应交易日收盘加配置延迟后至多
执行一次。Codex 的盘后/市场复盘 Automation 不再调用 Monitor 工具，也不重复发送告警。
macOS 可运行 `uv run trading-partner-monitor-scheduler install`，安装唯一的每小时 launchd
唤醒器。它不启动 Codex，因此不会产生 Codex token 用量；普通 Monitor 全程确定性，只有
显式配置 `judgment_policy` 的 Monitor 才可能调用服务端 LLM，且 feature signature 未变化时跳过。
`INTERVAL` 是整小时槽位：成功 run 以启动小时为锚点计算下一次到期，避免 Provider 的几十秒
耗时让两小时定义错过 `:05` 唤醒而滑成三小时；partial/failed run 在下一小时槽重试。
`due` 发起的是实时评估，不把 Provider 请求前的筛选时刻冒充历史 `as_of` cutoff。
每次实际评估都会持久化所有规则的观察值、阈值、距离、事实时间/年龄和错误；事件仍只在
状态迁移时创建，二者不再混为一谈。
`0023` 之前的旧运行回执会明确标记 `observation_history_complete=false`，系统不会反推或
伪造当时未保存的逐规则观察。

Dukascopy `XAUUSD`/`XAGUSD`/轻质原油 CFD 的 `INTERVAL` Monitor 会在周五收盘至周日
重开区间，以及每日维护休市时段，在访问行情前返回调度状态 `MARKET_CLOSED` 并把
`next_due_at` 指向下一观察窗口。休市不是数据故障，因此不会再每小时制造新的
`NOT_EVALUATED` run/event。启用 keyless weekend reference 后，当前 XAUUSD 价格规则
优先使用 Binance `PAXG/USDC`，当前 LIGHT.CMD-USD/USOIL 规则使用 Hyperliquid XYZ
`CL/USDC`；前者是代币化黄金现货，后者是 HIP-3 永续，两者都必须披露 USDC、流动性
和基差风险。若 PAXG 路径失败且已配置 Apify，IG Weekend Gold 才作为黄金末级兜底。
这些 fallback 均不支持 XAGUSD、历史 `as_of`、K 线或技术指标。
周末 reference 对可重试的网络、超时、限流和 5xx 失败最多尝试三次；仍失败时，完整的
Provider 尝试链会以脱敏结构写入 immutable Monitor observation。Console 的 Run drill-down
可查看 Provider、请求阶段、typed error、HTTP 状态类别/状态码、尝试次数和 retryable，
但永不保存或显示 URL、代理地址、请求/响应正文、header 或底层异常文本。旧 Run 没有该
sidecar 时继续按空诊断读取，不伪造历史细节。

### 3.16 Technical Engine v3

| 工具 | 能力与边界 |
|---|---|
| `technical_get_snapshot` | 对支持的标的返回日线/周线标准指标、四类状态、结构位、近期 K 线形态和结构化 SMC |
| `technical_render_chart` | 返回同一数据口径的审计 envelope，并附带含 SMC 结构与区域的 PNG K线、成交量与 RSI 图 |

公开 schema 使用规范周期 `1d`/`1w`；对话输入中的 `daily`、`1wk`、`1week`、`weekly`
会在 DTO 边界归一化，输出仍只返回规范值。
`technical_get_snapshot(include_bars=true)` 可在同一 envelope 中返回第一个请求周期的规范
OHLCV，供完整结果模式下的 Console 交互图使用；默认仍不返回 bars，MCP 传输仍受大小限制。

美股与韩股使用 Yahoo 拆股与分红调整日线，A 股使用前复权日线；周线由同一批日线按 ISO 周聚合，避免
重复请求 Provider。标准指标由 TA-Lib 计算，支撑/阻力由项目自有的五根 K 线摆动点与
0.75 ATR 聚类生成。`tp_smc_v1` 使用 LuxAlgo 公布的默认计算参数：internal length 5、swing
length 50、EQH/EQL confirmation 3 与 0.1 × ATR(200) 阈值、Order Block ATR(200) 波动过滤和
High/Low mitigation。只有确认后的收盘 crossover/crossunder 才生成 BOS/CHoCH；同时返回
HH/HL/LH/LL、Order Block、自动阈值三 K 线 FVG、EQH/EQL 流动性位和价值区。发生时间与
确认时间分开，避免前视。十标的相同 OHLC 对照中五类核心计算通过 50/50；这不代表不同
Provider K 线或 TradingView UI 像素必然一致，也不证明机构订单。
周期历史不足以形成 ATR(200) 时，结构与 FVG 仍可计算，但 `atr_200_ready=false` 并明确标注
Order Block 波动过滤和 EQH/EQL 覆盖不足。

两种输出都保留 provider、时间、新鲜度、复权口径和算法版本，并固定
`historically_validated=false`。它们是可复现的派生事实，不是预测、买卖信号、仓位建议、
回测结论或执行授权。该 MCP 技术快照不包含分钟线、Breaker Block、displacement、
inducement、killzone、参数优化或策略评分。Console 的同市场、同币种区间价格比较
使用单独的显式入口，见[笔记分析指南](note-decision-workflow.md#技术比较与可选解释)。

`technical_render_chart` 成功时同时返回标准 MCP `ImageContent` 和
`chart_artifact.display_markdown`。若客户端没有把内存图片自动提升为会话附件，Host 必须将
该 Markdown 原样写入回复；PNG 位于本地 `data/artifacts/technical/`、权限为 `0600`，且被
Git 忽略。不得把原始 base64 写入聊天或日志。

Console Market & Technical Lens 使用 Apache-2.0 KLineChart 10.x 渲染完整 bars，支持六种
K线/线型、EMA/MA/BOLL/VOL/MACD/RSI/KDJ、常用画线、SMC 锁定层和本地 PNG 导出。
KLineChart 内置指标仅是图上辅助显示；MCP technical snapshot 仍是带来源和算法版本的权威
技术事实。Capabilities 工作台画线保留在当前会话；独立 Charts 支持显式保存不可变绘图
版本及原始行情快照，历史回放不重新取行情、不覆盖价格口径，也不写入研究判断或订单。
具体步骤见[图表指南](research-chart-valuation.md)。

## 4. Tool Envelope：如何判断结果能不能信

所有工具统一返回：

```text
ok, request_id, market, as_of, fetched_at, freshness,
sources, degraded, data, warnings, errors
```

使用规则：

1. 只有 `ok=true` 时才使用 `data`。
2. `degraded=true` 不是成功的同义词；必须把 warning 纳入回答。
3. `as_of` 是事实口径时间，`fetched_at` 是抓取时间，两者不可混用。
4. 精确数字必须保留 source、freshness 和 basis；若 source 返回
   `data_delay_seconds`，它表示该来源明确披露的数据延迟秒数，不能改写成实时行情。
5. 缺失字段保持缺失，不能用模型记忆补齐。
6. 缺必填 `request` 或公开 flattened model 拒绝的输入仍是标准 MCP/JSON-RPC error。
   已进入 grouped handler 的 closed-variant 失败返回 `ok=false` 且
   `errors[].code=TOOL_INPUT_INVALID`，details 只含有界字段名和 reason code。
7. 超过约 15 KiB 的 MCP 结果会被压缩并带 `_truncated=true`；必须保留
   `ok/as_of/freshness/degraded/warnings/errors`。不得把截断当成“没有数据”。
8. 缺失字段保持缺失，不能用模型记忆补齐。

## 5. 写入边界与用户控制

允许的写入只服务于研究连续性和只读分析状态：研究档案、候选研究状态、Thesis revision、
Journal、Decision、Challenge Review resolution、账户快照、工作流 receipt/report、经明确
确认的 Watchlist 成员增删与 Risk Policy 版本，以及 Monitor 定义、状态转换事件和事件处理
记录。Watchlist、Risk 与 Monitoring 写入都不是交易，也不修改真实持仓或自动确认 Thesis。

以下工具没有公开注册：

```text
evidence_create, evidence_update, report_create, event_create,
decision_update, journal_update, journal_delete
```

Evidence、Report、Event 的写服务仅供内部应用流程。任何 public tool 都不能创建或修改订单、
成交、真实持仓或交易授权。

## 6. Provider 配置边界

- A 股多数 Provider 使用公开数据接口；iWencai 是可选能力并可能需要 API key。
- Yahoo Chart/Search 作为美股行情和新闻入口；当前基本面由 `yfinance` 管理 Yahoo
  cookie/crumb，Alpha Vantage 作为回退并需要 key 才能完整使用。可在本地 `.env` 通过
  `ALPHA_VANTAGE_API_KEYS=key1,key2` 配置有序 key pool：正常请求持续使用当前 key，只有
  Alpha Vantage 明确返回 HTTP 429 或额度/频率 notice 时才依次故障切换；网络错误、鉴权
  错误和数据契约错误不会触发轮换。该机制用于可用性而非并发扩容，使用者仍须遵守上游条款
  与各 key 配额。
- Yahoo Chart 的 `chartPreviousClose` 是图表窗口基准，会随 `period1` 变化；
  `regularMarketPreviousClose` 又是相对于 Yahoo 当前 `regularMarketPrice` 观察值的基准，
  两者都不直接映射为面向用户的“前收”。项目优先从完整日线派生 `previous_close`；盘后
  股价使用当天已完成的常规收盘，盘前使用上一完整常规时段。若 Yahoo 最新日线临时缺少
  `Close`，盘前/盘后可从带时间戳的 `regularMarketPrice` 恢复该完整时段收盘，并附带
  `PREVIOUS_CLOSE_REGULAR_SESSION_RECOVERY`。
- 报价同时返回 `previous_close_basis`。股票、ETF、指数使用
  `previous_completed_regular_session_close`，且严格跟随实际返回的 `quote_at + session`；
  降级成旧常规盘报价时不得按请求时段偷偷重锚。中文只能称“前收（前一已完成常规交易时段收盘）”，
  不能称“昨收”或“上一根 K 线收盘”。期货使用 `previous_completed_daily_bar_close`，
  不能称为常规盘前收或结算价。
- 对接近当前时刻且 Yahoo 常规报价字段已经过时的请求，项目补查带
  `includePrePost` 的 1 分钟线，并按时间戳选更新观察值；即使盘后窗口刚刚结束，也会
  保留时间更晚的真实盘后成交，而不是退回较早的常规收盘。盘前/盘后价格明确附带
  `EXTENDED_HOURS_PRICE`；期货或常规时段元数据修复附带 `INTRADAY_QUOTE_RECOVERY`。补查
  得到盘前/盘后最新价时，只能证明该价格和时间；`open/high/low/volume` 返回空值并附带
  `EXTENDED_HOURS_SESSION_RANGE_UNAVAILABLE`，不会再混入日盘区间。补查失败则附带
  `INTRADAY_QUOTE_UNAVAILABLE` 并保留最近带时间戳的已知值。若当前盘前没有当日成交而
  只剩上一交易日盘后观察，该值按自己的盘后 session 分类，`previous_close` 仍取同日已完成
  常规收盘，不能额外向前错退一个交易日。历史 `as_of` 不走这条
  current-only 路径，Yahoo 也不等于完整的美股隔夜行情源。交易所报价同时返回
  `display_price`（与 `last` 一致）和 `price_basis=last`，并把常规时段的
  `previous_close` 作为独立参考值；不得用前收冒充最新价。
- 美股股票/ETF 在美东周日至周四 20:00–04:00 的夜盘窗口，接近当前时刻的请求优先读取
  本地 Moomoo OpenD 专用 `overnight_*` 快照字段。只有 exact instrument 的有效
  `overnight_price` 才能返回为 `session=overnight`；`previous_close` 仍是常规收盘，
  不能混入普通 `last_price`、盘前/盘后字段或黄金代理。OpenD 仅给一个快照
  `update_time`，没有独立夜盘成交时间，因此必须披露时间戳口径、流动性和 venue 未披露
  warning。OpenD、权限、时间戳或夜盘值不可用时，Yahoo 只能作为 latest-known 回退并附带
  `OVERNIGHT_QUOTE_UNAVAILABLE`，不得称为夜盘价。
- Provider Router 使用统一、跨进程的有界 admission scheduler。它按
  `vendor + data_category` 原子预占当前或未来固定时间窗，并异步等到预占时刻；默认最多等待
  `PROVIDER_RATE_LIMIT_MAX_WAIT_SECONDS`。因此批量技术请求会先排队，不会因为同一秒的本地
  fan-out 立即误走 fallback。成功等待附带 `PROVIDER_ADMISSION_QUEUED`；等待预算耗尽返回
  `PROVIDER_ADMISSION_TIMEOUT`，与真实上游 429 的 `PROVIDER_RATE_LIMIT_ERROR` /
  `UPSTREAM_RATE_LIMITED` 明确分型。
  该本地策略只是防止 Router 自己误拒绝请求，不代表对 Yahoo 或其他上游额度的声明。
  它使用匿名短期时间窗预占而非永久任务队列；取消后的槽位会随窗口自然过期。
  闭市时保留真实 timestamp-based
  freshness，但用 `CLOSED_SESSION_LAST_KNOWN` 说明这是最近已知交易时段值，而不笼统报
  `STALE_US_DATA`。
- SEC EDGAR 需要配置合规的 `SEC_USER_AGENT` 才应启用真实请求。
- FRED/ALFRED 宏观数据需要有效 FRED key。
- Reddit、Polymarket 受各自接口、网络和限流影响。Reddit 匿名 RSS 按
  `REDDIT_SUBREDDITS` 配置的有序板块列表串行请求、请求间隔至少 6 秒、
  遇到 429 立即停止剩余请求并保留已有 partial 数据，同时采用 15 分钟缓存。匿名 RSS 仅是
  best-effort 路径；Reddit 当前规则要求获批的 OAuth 客户端、规范 User-Agent 和限流响应头处理，
  因此增加 sleep 或轮换身份不能视为可靠修复。
  StockTwits 正式接入已于 2026-07-25 退出当前路线图，运行时 adapter、设置和网络入口均已
  移除，仅保留历史数据兼容。CME、DCE、Dukascopy 与 Polymarket 可共用
  `PROVIDER_PROXY_URL` HTTP(S) 代理，不设置则直连。任一外部源网络不可达时不得阻塞
  普通个股研究主链。
- Moomoo 评论流已作为固定 Provider 内化进 `us_get_facts` (`sentiment`)，不依赖宿主侧
  Skill。它调用当前公开 `stock_feed`，按精确 ticker 清洗、去重、过滤低质量内容，并通过
  `moomoo_rules_v1` 中英规则给出可审计标签。上游是语义检索且可能混入其他标的，因此精确
  相关性过滤是强制步骤。该 feed 只保证当前快照，不是历史帖子档案；当前响应没有可靠互动
  量时，`likes` / `comments` 保持 `null`。适配器按标的缓存 15 分钟，不增加独立 Skill、公共
  MCP 工具或运行时 LLM 依赖，最终分析仍由 Codex 等外部交互层完成。
- `research_workflow_run` (`deep_dive`) 仅传 `instrument_id` 时会复用唯一未归档的草稿研究档案；
  若没有可复用研究档案，只有显式提供 confirmer 和 idempotency key 才会创建，并以研究档案绑定
  模式归档本次 Report。Draft 只是研究档案，不等于启用长期跟踪、确认
  Thesis 或批准仓位动作；传 `create_case=false` 才进入纯 ad-hoc partial 模式。存在多个匹配研究档案
  时必须显式给出 `case_id`。`research_workflow_run` (`catalyst_review`) 不自动建研究档案，可接续 Deep Dive
  生成的 `case_id` 恢复上下文。
- Moomoo 默认关闭；需要本地 OpenD、只读账户配置和允许的 account IDs。也可使用严格手工
  持仓 CSV，但它不是实时账户连接。
- Watchlist 与账户开关分离；`WATCHLIST_SOURCE` 选择唯一上游。Moomoo
  Watchlist 只依赖本地 OpenD host/port；Manual CSV 需配置
  `MANUAL_WATCHLIST_CSV_PATH`。`WATCHLIST_DEFAULT_GROUP` 是两种来源共用的Hub
  默认分组，不是Moomoo专属配置。CLI 与 MCP 对 Moomoo OpenD 的生产调用
  共用项目内的跨进程滑动窗口限流状态；Watchlist 与账户按官方接口配额分桶，账户桶只使用
  脱敏后的账户标识。已核验的 OpenD 静态元数据错误由版本化
  `config/moomoo_security_corrections.yaml` 人工修正规范化身份和名称，但仍保留原始
  provider asset type 供追溯。
- 账户持仓使用复数 JSON 数组 `HOLDINGS_SOURCES`。可用来源枚举为 `SCHWAB`、
  `MOOMOO`、`MANUAL_CSV`，允许空数组或多选并参与跨账户组合分析，例如
  `HOLDINGS_SOURCES=["SCHWAB","MOOMOO"]`。选择 `MANUAL_CSV` 时还必须设置非空
  `MANUAL_HOLDINGS_CSV_PATH`。这与必须选择唯一可写上游的 Watchlist 不同。
- Schwab 默认关闭；使用 `schwab-py`、项目独立 OAuth token 和 encrypted account hash
  allowlist。它只读余额、持仓和最多 60 天历史交易，不复用 `schwab-trader` 插件 token。
- `BROKER_API_KEY` 和 `BROKER_API_SECRET` 是未被运行时
  消费的旧预留项；不得用它们配置 Moomoo 或 Schwab。新的券商接入必须使用 provider-scoped
  配置名。

源码工作区使用项目根目录 `.env`；安装版使用 `trading-partner-init` 生成的 owner-only
`runtime.env`。Provider 管理的轮换 OAuth token 只允许放在 active
`RUNTIME_ROOT/data/secrets/`，且只能由 Provider SDK 更新。`.env.example` 只记录键名与安全
默认值；不得把真实配置或 token 内容复制到对话、日志、测试或提交中。

配置维护约定：新增 `AppSettings` 环境变量时，必须同步更新 `.env.example`；在本地开发
工作区中还要向 active local config 补入安全默认值。不得覆盖已有值，Secret 只能补空键并由用户填写。
项目配置不再使用冗长的全局 `TRADING_PARTNER_` 前缀；环境变量按 provider 或 feature
命名。新增键仍应使用足够明确的 scoped 名称，避免与 Codex 启动的其他 MCP 子进程发生
通用环境变量名冲突。

### Schwab 首次设置

1. 在项目 `.env` 填写 `SCHWAB_CLIENT_ID`、
   `SCHWAB_CLIENT_SECRET` 和已在 Schwab Developer Portal 注册的 redirect
   URI。
2. 执行 `uv run python scripts/setup_schwab_oauth.py` 完成交互式 OAuth。token 由
   `schwab-py` 写入 gitignored `data/secrets/`，不要复制插件 token。
3. 执行 `uv run python scripts/setup_schwab_oauth.py --list-account-hashes`；命令只显示
   encrypted hashes，不显示明文账户号。
4. 把选中的 hash 写入 `SCHWAB_ACCOUNT_HASHES`，将 `SCHWAB` 加入
   `HOLDINGS_SOURCES` 数组，重启 Codex MCP。
5. 先用 `external_state_sync(request={"operation":"accounts","providers":["schwab"]})`
   做只读验证。

### Schwab 重新授权与后台行为

- `uv run trading-partner-schwab-auth status` 只读取安全的 token 年龄和 OAuth
  会话状态，不刷新 token、不打印 token/path/client ID，也不打开浏览器。
  `next_action` 以当前 token 健康状态为准；历史 `flow.state=SUCCEEDED` 不再让普通
  `status` 错误提示重新同步账户。只有本次 `renew` 成功后才提示重试一次同步。
- 重新授权只运行一次 `uv run trading-partner-schwab-auth renew`。该命令持有跨进程锁，
  并保存不含凭据的 OAuth 会话状态。若已有授权在进行，后续调用只返回同一活动会话，
  不会再创建 OAuth state 或标签页。用户只操作该命令刚刚打开的新标签，关闭或忽略更早
  的 Schwab 授权标签。schwab-py 原始 authorization URL/OAuth state 会被 CLI 收口，
  不进入 Codex 或 Automation 日志。旧
  `uv run python scripts/setup_schwab_oauth.py --replace` 保留兼容，但委托给同一协调器。
- 如果流程失败、被中断或五分钟 callback 超时，自动重试会被拒绝。先关闭旧 Schwab
  标签；只有用户明确确认后，才允许运行一次
  `uv run trading-partner-schwab-auth renew --confirm-new-flow`。Codex 的 tool wait/yield
  不代表流程失败，不能据此重跑命令。
- `external_state_sync(request={"operation":"accounts"})`、盘后同步和 MCP Provider 只通过
  `client_from_token_file` 加载并自动刷新现有 token。缺失、失效或无法刷新的 token 返回
  typed provider error；后台路径绝不打开浏览器。
- 遇到 Schwab 鉴权错误时，不要反复重跑账户刷新。先完成上述专用授权命令，再重跑一次
  同步。不要复制或复用 schwab-trader plugin 的 token。

盘后同步输出包含 `schwab_oauth` 安全诊断：`token_age_seconds`、
`reauthorization_due_at` 和 `seconds_until_reauthorization`。年龄从 schwab-py
token wrapper 的稳定 `creation_timestamp` 计算；access token 自动刷新不会重置它。
第 5 天起输出 `SCHWAB_OAUTH_REAUTH_DUE_SOON`，第 7 天起输出
`SCHWAB_OAUTH_REAUTH_REQUIRED`。这些 warning 会进入当次盘后 receipt，供“美股：盘后小结”
提前通知；诊断本身绝不会启动 OAuth。

## 7. 存储与运维边界

研究状态、研究记忆、账户快照、Challenge Review、workflow receipt、Trade Plan 和 Monitor
使用本地 SQLite 持久化；Watchlist Hub 另行保存完整分组、成员历史和幂等 mutation receipt。
数据库结构通过 Alembic 管理，当前 migration head 是
`0077_transaction_order_source`。当前链覆盖 append-only Trade Plan、Risk v2、Monitoring、
通知 Outbox、Provider 路由回执、Shared Agent Runtime、ReviewItem、Trade Retro、Catalyst
Agenda、Judgment Scorecard、Journal/Decision、Trade Cycle override、Daily Equity、外部
Observation revision、账户 Instrument identity 修复、证据关联与来源定位、账户资金明细和成交订单来源。`0069`/`0070` 属于显式不可逆的数据
修复；CI 验证 forward upgrade 幂等、数据不变量和隔离 Wheel，不把空 downgrade 冒充回滚能力。

### Telegram 通知 Outbox（可选）

Telegram Bot 是后台 Monitor 的可选投递出口，不是新的 MCP 工具。配置
`NOTIFICATIONS_ENABLED=true`、`TELEGRAM_BOT_TOKEN` 和
`TELEGRAM_CHAT_ID` 后，本地小时调度与市场收盘 Monitor CLI 会投递新的
`TRIGGERED`、`RECOVERED`、`NOT_EVALUATED` 状态转移。A 股/美股/韩股盘后组仍逐条持久化
状态转移 event，但不再为这些 event 另发逐标的 Telegram；每个已评估交易日只发送一条
run-linked 合并摘要，其中包含本轮全部变化点，即使本轮没有状态变化也发送 heartbeat。
INTERVAL 相同状态的重复观测只写 run，
不重复通知。失败消息保留在 Outbox 中进行有限重试；超过消息 TTL 后转为过期，避免旧
报警延迟送达。`PROVIDER_PROXY_URL` 如有设置，也用于 Telegram Bot API。
消息直接复用同一次 run 的 observations，不会为了排版再次调用行情 Provider。首行展示
标的与当前价格；价格时间与来源只显示一次。每个监控点位只保留状态、条件和有界的人类
可读含义，逐规则观察值与距离仍可在 immutable Monitor Run 中审计，不在手机屏幕重复。
共同的不可评估原因只解释一次，常见 Provider 口径 warning 可压缩成人话，但 typed error
不得隐藏。同一 Monitor 在同一 run 中出现多项状态变化时合并为一条 Telegram 消息，底层
event 仍逐条持久化。Telegram 不支持响应式表格，因此使用可换行的普通 HTML；新触发或
恢复会显示醒目的红色/绿色 Unicode 警报条；警报条下逐条列出本轮发生变化的具体
condition/threshold、状态、级别与有界人类含义，不再只显示笼统的 `TRIGGERED`。旧 Outbox
中的 generic/rule-code 格式仍可渲染。单一状态变化的首行标题也包含该 bounded condition；
多项变化仍使用数量摘要。相邻两次有效价格的百分比变化统一按 Decimal half-up 四舍五入，
固定保留两位小数；且不伪造 CSS 红底。IG Weekend Gold 仍明确
标为 XAUUSD 周末波动代理。该过程不生成或上传图片，也不调用 LLM。

```bash
uv run trading-partner-notifications status
uv run trading-partner-notifications test
uv run trading-partner-notifications flush
printf '%s' 'body' | uv run trading-partner-notifications enqueue \
  --title 'Operational note' --idempotency-key note-1 \
  --confirmed-by user --authorization-note 'Explicitly authorized notification'
```

`trading-partner-monitor-notifications` remains an alias. The generic `enqueue`
command is operational CLI only, not an MCP tool; it reads UTF-8 plain text from
stdin, requires explicit `user` or `external_agent` authorization, persists a
bounded expiry, and never echoes body or authorization note in its JSON receipt.
Internal deterministic producers use the closed SYSTEM source; MANUAL remains
explicitly authorized and has no order effect.

`test` 会发送一张明确标注“非真实监控事件”的完整移动端样式预览，便于检查数据来源、
状态变化警报条和规则卡片的 Telegram 实际渲染；它不写 Monitor event 或 Outbox。

命令与回执不会显示 Bot Token、Chat ID、代理凭据或完整 Telegram 请求 URL。Telegram
送达不等于 Monitor event 已确认或解决，也没有任何交易执行效果。

### 判断到计划控制链

- `research_judgment_propose(request={"operation":"research_state",...})` 且
  `payload.kind="trade_plan"` 只创建候选；仍需用户或获授权
  `external_agent` 通过 `research_judgment_confirm` 确认。用户在当前 Codex 聊天中的明确
  决定可由 Codex 原样转交并记录来源；Codex 仍不得自主决定结果。
- `research_get` (`state`) 返回当前计划和完整版本历史。计划的 ACTIVE/PAUSED/ARCHIVED 变化均为
  新版本，不覆盖历史，也不修改 Thesis。
- `portfolio_risk_get(request={"operation":"check","trade_plan_id":...})` 使用 durable
  account snapshot 计算确定性仓位区间。A 股按
  100 股向下取整，美股股票/ETF 支持四位小数碎股；结果固定
  `historically_validated=false`、`execution_effect=false`。
- Trade Plan 顶层 `instrument_id` 是仓位和风险计算使用的实际操作标的；每条
  `MONITORABLE` condition 的 `instrument_id` 是该条件读取事实的参考标的，两者可以不同。
  例如 UCO 计划可以绑定监控 USOIL 别名对应的 `cfd:OTC:LIGHT_CMD_USD`。系统只把它作为
  决策基准，不会拿 CFD 价格计算 UCO 数量，也不会假设价格、收益率或杠杆是一一对应。
- `monitor_manage` (`create`) / `monitor_manage` (`update`) 可绑定精确 Trade Plan 版本并显式编译
  `MONITORABLE` 条件；`MANUAL` 条件不会伪装成自动规则。有限期计划会收紧绑定 Monitor 的
  `valid_until`，过期后不访问 Provider。
- Monitoring v2 覆盖 PRICE、VOLUME、TECHNICAL、FUNDAMENTAL、COMPANY_EVENT、MACRO、
  SENTIMENT、THESIS_STATE 和 PORTFOLIO_RISK。缺字段、过期或 Provider 故障均为 typed
  `NOT_EVALUATED`，相同状态重复运行不重复报警。

基础设施包含 SQLite online backup/restore：执行完整性检查、保留 Alembic 与 schema
identity，并拒绝覆盖已有恢复目标。它目前是内部 Python service，不是 public MCP tool，也
没有承诺自动定时备份；部署者仍需自行安排备份周期与备份文件保管。

## 8. 明确不提供的能力

当前实现不包含：

- 历史数据平台、本地/自动回测和策略执行引擎；
- SGOV 专用已安装调度以外的自动/无人值守下单、改单、期权或复杂订单、卖空、Schwab API 夜盘、交易解锁；
  普通订单仅提供上述逐笔确认的单腿美股/ETF preview-submit-status-cancel 边界；
- 自动仓位调整和自动 Thesis 确认；
- 自动 Evidence ingestion；
- 第二套 Agent 框架、TradingAgents 或 LangGraph 运行时，以及超出明确范围的自主模型综合；
  现有笔记解释、Copilot、复合 Monitor 判断和可选 Trade Retro 叙述各自保留授权与写入限制；
- 对任何投资结果、数据完整性或 Provider 永久在线作保证。

它提供的是可追溯的研究事实、长期状态和质询机制，不构成投资建议或收益承诺。

## 9. 推荐的 Codex 使用方式

可以直接在项目 Codex Thread 中这样提问：

- “先检查 Trading Partner 健康状态，再恢复我关于 NVDA 的研究档案。”
- “拉取当前美股事实和过去 Thesis，列出支持、反对证据与尚未验证的假设。”
- “结合我的真实持仓，对这个加仓想法启动严格质询，但不要修改 Thesis。”
- “做一次 A 股市场复盘，保留所有降级提示和数据截止时间。”
- “做一次 Portfolio Review，分币种展示暴露，不要隐含换汇。”
- “把我刚才确认的决定记录为研究意图，不要执行任何交易。”
- “刷新 Favorites，列出我的自选并标出已经有研究档案的标的。”
- “把 NVDA 加到 Favorites，只修改自选，不要创建 Thesis 或下单。”

第一次实际使用建议按以下顺序验证：

1. `system_health`；
2. `system_health`，确认 MCP 通路；
3. 一次 A 股和一次美股真实事实查询；
4. 创建一个小型研究档案，再用 `research_get` (`context`) 恢复；
5. 配置账户后再测试 account/portfolio 工具；
6. 最后运行 Deep Dive 或 Portfolio Review。

这样可以快速区分 MCP 启动问题、单个 Provider 问题和账户连接问题。

### v16 笔记上下文

`view_get/note` 的元数据页会附带 `portfolio_context`，默认读已有的相关成交与跨账户持仓，
不刷新券商。续读时向同一操作传入 `context_cursor=portfolio_context.next_cursor`。
上下文变化会拒绝旧游标，需重新读取首页；不是数据库快照。正文仍单独授权分页。
已有 Instrument 主表标的关系优先，保留已记录的乘数与元数据版本；完整交割条款仍需核验。
调整合约可依据主表关联，代码提示缺失的日期/行权价保留为空；主表明确冲突的关联被排除。
只有代码推导时不能猜乘数或 Greeks；历史 coverage 未证实时不得声称完整。
`transaction_coverage` 附带最多 6 条已有来源窗口回执，保留 provider/account、请求/实际
时间范围、获取时间、支持/缺失活动类型及 gap codes；查询最多检查 500 条回执。
这些是精确来源窗口，不证明连续覆盖或全历史；`history_coverage` 仍为 `UNVERIFIED`。
未来回执被排除，查询失败不抹掉持仓/成交；回执变化也会使旧上下文游标失效。
应先读完相关账户页再询问用户已知成交。传输超限会明确返回 context unavailable，
金融明细页只能按实际已返回的记录推进游标。v16 引入这项笔记读取行为时沿用原数据库结构。

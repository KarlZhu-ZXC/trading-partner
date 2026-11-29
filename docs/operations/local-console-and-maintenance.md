# 本地操作控制台与数据维护

## 控制台

控制台完全在本机运行，API 只允许绑定 `127.0.0.1` 或 `localhost`。普通页面读取不调用
Provider 或 LLM；只有用户显式运行 Agent、启用复合判断的 Monitor、Observation 分析等入口
才调用配置好的服务端模型。它不是只读看板：用户可以主动运行到期 Monitor、账户/交易同步、收盘后任务、通知、
备份和缓存清理，也可以从 MCP 工作台调用全部 24 个业务能力（MCP 首层为 9 个工具）。它不会在页面加载时隐式
访问 Provider 或自动下单；订单边界见[产品说明](../product.md#orders-and-unattended-work)，
内置 Copilot 不提供订单执行权限。

终端一：

```bash
uv sync --extra console
uv run trading-partner-console
```

终端二：

```bash
cd console
npm ci
npm run dev
```

打开 `http://localhost:3000`。浏览器前端会自动取得当前 Console 进程的短期会话令牌，
正常页面操作不增加登录、复制令牌或二次配置步骤；API 进程重启后，前端也会自动刷新令牌。
为保持本机授权边界，前端 Origin 固定为 `http://localhost:3000` 或
`http://127.0.0.1:3000`，不要接受开发服务器自动换用其他端口。直接编写脚本调用写接口时，
需先读取 `GET /api/session`，再把返回的令牌放入
`X-Trading-Partner-Console-Token` 请求头；只读 GET 不需要该请求头。

Schwab 授权在 macOS 上由独立 SDK 进程执行：优先保留已配置的 HTTP/HTTPS/ALL 代理，
没有这些代理时使用系统 SOCKS 代理；本机 callback 始终绕过代理。`accounts-schwab`
依赖组包含 SOCKS 支持。浏览器显示收到 callback 仅表示收到重定向，最终以 Console 的
`SUCCEEDED` 和新 token 创建时间为准。失败信息只保留封闭原因码，不包含授权码、OAuth
state 或原始响应；关闭旧标签后再显式确认新流程，不自动重试。

在 Operations 的 **Authorization Health** 查看当前状态。显示 **Action required** 时，点
**Reauthorize Manually**，再点 **Open Authorization**。若页面保留上一次成功的流程，
当前状态仍以 Authorization Health 为准。页面菜单的 **Refresh** 会重新读取当前状态。

### 能力调用统计

Capabilities 页面显示公开工具、业务能力和操作的独立数量，并展示最近 30 天观测到的
高频操作。统计只记录渠道、已注册能力/操作、封闭结果码、调用次数和毫秒耗时，
不记录参数、正文、返回内容、账户值或凭据。新版本运行后开始积累，不补造历史调用。

`GET /api/capability-usage` 可导出统计；读取不存在的统计库不会创建文件。
本地数据位于 `RUNTIME_ROOT/data/diagnostics/capability-usage.sqlite3`，仅所有者可访问，
是可丢弃的统计侧文件，不属于业务数据库迁移。记录失败不重试业务操作、不改变业务结果。
统计不覆盖直接应用服务/CLI 调用及进入 Registry 前被拒绝的请求；没有观测不等于未使用。
详见[能力统计与审计](../guide/capability-usage-and-audit.md)。

### 更新待审阅队列

Overview 的 **Update Review Queue** 从本地已有来源重建待审阅投影；普通刷新和页面
加载保持只读。该操作不会刷新券商、调用模型、确认研究判断或提交订单。局部来源失败
或达到读取上限时，保留已有待办并显示覆盖不完整；不会把未读到的记录自动视为已解决。
接口为 `POST /api/review-items/refresh`，请求体为
`{"confirmation":"refresh_review_items"}`，仍需当前 Console 会话令牌。

显式更新会对每类来源分页扫描并核对两遍，单源最多 5,000 条；达到边界后仍会探测是否
存在后续记录。来源变化、失败或截断会保留 PARTIAL/UNAVAILABLE，不能据此关闭未见待办。
Overview 的 Last Queue Refresh 展示最近保存的逐源回执，和当前页面的有限列表分开。
各源是在所示时间窗口内独立核对，并非同一数据库快照。若更新成功但回执保存失败，
界面明确提示；不要因此重复已完成的研究确认。

### Console 与 Agent 本机 supervisor

需要让 Console API（回环 `127.0.0.1:8765`）和 Next production 前端由 macOS
launchd 管理时，使用共享 Agent CLI。安装前会检查或安全执行 `console` 的 production
build；两个 job 均设置 `RunAtLoad`、`KeepAlive` 和短 `ThrottleInterval`，日志只写到
`data/logs/`，plist 为 owner-only。命令不会杀宽泛进程，也不会把环境变量或密钥写入状态：

```bash
uv run trading-partner-agent console install
uv run trading-partner-agent console status
uv run trading-partner-agent console restart
uv run trading-partner-agent console uninstall

```

`status` 只报告 `installed`、`loaded`、`running`、`pid`、`start_time` 和
`last_exit`。`restart` 明确使用 `launchctl kickstart -k`。Agent 的持久偏好通过
`/preferences` 读取；写入必须显式携带 `version`、`idempotency_key` 和
`authorization_note`，且仅允许语言、回答密度、来源代码、风险风格和默认图表等
presentation 字段。Web Search 默认开启，不提供偏好开关：所有 Agent 模型通过私有
`tp_web_search` 使用服务端 Tavily Search sidecar。回答模型不会收到 sidecar API key，
搜索不会额外调用百炼模型；网页只作不可信背景，不能覆盖 Trading Partner 事实。Console
对应接口为：

```text
GET  /api/agent/preferences
PUT  /api/agent/preferences
POST /api/agent/preferences/reset
GET  /api/agent/preferences/history?limit=100
GET  /api/agent/conversations/{conversation_id}/metrics
```

偏好会以明确标注的 presentation-only system context 注入 Agent，不得被模型当作事实、
记忆、授权或交易意图。Metrics 只从 durable `model_receipt_json` 与 turns 汇总，最多采样
500 条；超限时返回 `truncated=true`，畸形 receipt 被忽略并计入 warning。

行为门禁使用真实 Agent runtime 的确定性 fake fixtures，覆盖版本化 catalog cases：

```bash
uv run trading-partner-agent eval
```

默认不访问网络、不调用券商，也不放开订单；回执包含每个 case 的 pass/fail、tool trace、
逐场景行为断言、schema repair 结果、失败原因和关键 prompt/runtime/capability 源码
fingerprint。真实 Provider smoke 由操作者单独以有界只读请求执行；`--live` 当前 fail closed，
不会意外联网或调用 LLM。

### 本机更新与回退

1. 核对 Console 两个 launchd 作业实际使用的源码目录。在 `/api/runtime-identity` 查看启动及磁盘源码指纹、运行库迁移头和 Web 构建编号。API 从提供自身模块的检出目录读取源码及配套 Web 构建身份。对照运行中 API 的 `/openapi.json` 查入口，查 `/api/capabilities` 核对变更的参数。同一应用版本可以对应不同源码和构建。
2. 在仅所有者可访问的目录保留 SQLite 在线备份、原 Web 构建与配套后端源码或安装包。把备份恢复到新的临时路径，检查完整性、外键和迁移头。在独立回环端口用恢复副本启动回退版本，经 Web 代理取得会话，再读一条本次发布涉及的原记录，确认回退后仍可使用哪些入口。
3. 从固定的源码副本构建候选版本，记录源码指纹和 Web 构建编号。用合成数据验证依赖前后端配合的交互。例如为三个研究档案各记一条 NO_ACTION，从单档案进入 Journal 应读到一条，选两个应读到两条，清空筛选后应读到三条。核对页面所示样本及其原判断。运行库已经是目标迁移头时跳过迁移。
4. 获得本机更新授权后，将已验的构建和配套后端切到日常入口，核对 Journal 页面、静态资源和新接口。需要回退时切回已验过的组合。确需恢复旧库时，先停用写入、保全当前数据并核对备份后新增的记录，再单独决定恢复范围。

从 Web 请求 `GET /api/console/api/runtime-identity` 时，响应头 `X-Trading-Partner-Web-Build` 是提供该响应的生产 Web 进程在启动时读取的构建编号。对照响应正文中 API 读到的 `next_build_id`，再读取 `/_next/static/<build-id>/_buildManifest.js` 核对静态资源。开发服务器和早期 Web 构建可能没有该响应头。

SQLite 备份和恢复在发布目标文件前检查完整性、外键及迁移记录。Alembic 必须只有一条非空迁移头，版本台账也须包含有效记录。回退版本能否使用该迁移头，仍由启动时的版本检查核对。目标路径及同名的 `-wal`、`-shm`、`-journal` 文件须为空缺，即使主文件已移走也应另选干净路径。残留文件会保留供核查。用源码副本启动回环服务时，随源码保留交易日历、CNInfo 映射等仓库内配置，并单独配置恢复库路径。

备份目录位于外部卷时，先复制并校验旧 Web 构建。做隔离回退演练时，把归档的构建实际复制到演练 Console 的 `.next`，使服务端模块可以从该目录向上找到 `node_modules`。切换用的候选构建和回退构建放在与日常构建相同的文件系统，以便用目录重命名完成切换。

运维页先显示运行版本、数据库和调度状态。需要查看备份数量及最近一份备份时，在 **Data Protection** 点 **Read Backup Inventory**。库存包含正式备份目录中的日常 `.db` 和发布回退包中的 `.sqlite3`。外盘目录扫描可继续在后台运行。

若已有 Alpaca 历史 SIP 权限，可在当前运行配置中填写 `ALPACA_QUOTE_KEY_ID` 和
`ALPACA_QUOTE_SECRET_KEY`。两个值均填写并重启 Console API 后，精确 Schwab 成交可显式读取 SIP 对照。

launchd 直接运行源码时，数值和图表模块会在首次请求时延迟加载。候选 Python 修改应先保存在隔离源码副本中，核验后与 API 重启一并切换，以保证同一进程内的数据模型和计算模块属于同一版本。增加存档结果字段时，回退包一并保留兼容读取契约，实测回退组合能打开新增前后的记录。

估值回退包须能读取使用较新方法保存的 `valuation_v1` 记录。若当前版本缺少对应计算方法，**Saved History** 仍显示保存的每股结果、原始来源、假设及敏感度。恢复假设只适用于当前版本支持的方法。

Console 更新不会重载对话宿主已经建立的 MCP 进程。使用 Codex 时，在 Settings → MCP servers 对 Trading Partner 选择 Restart，再重新发现本次变更的精确操作 schema；不要仅凭网页更新或安装包版本判断当前会话已更新。[Codex MCP 设置](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)

日净值 v2 沿用现有数据库。旧记录可直接按原始转账流水核对，无需批量重算。若曾为同一来源快照显式生成 v1 和 v2，当前列表优先显示 v2，两个原始编号都保留。回退验证时按来源快照编号核对：旧版列表会列出两个版本，不能把它们计作两个估值时点。

### Copilot 研究模型选择

使用 Composer 的 Provider、Model、Reasoning Effort 选择器，按后端返回的目录选择。
目录可见、实际请求可用和解释质量分别核对；通过一次合成场景不构成通用模型排名。
需要比较时使用下文的显式验收，记录模型、档位、协议、时间预算和人工语义结果。
模型与档位按浏览器保存，不会更改 Monitor 或私人笔记分析的共享服务配置。
Research 事实由程序按字段引用生成，解释保持推断；精确数值和日期由引用对应的字段呈现。

### Copilot 真实模型验收（显式执行）

开发验证默认使用无模型调用的回归测试。需要检查已配置模型对 Research 引用协议的
实际遵循情况时，在源码目录运行：

```bash
uv run python scripts/evaluate_copilot_research_live.py
uv run python scripts/evaluate_copilot_research_live.py --live
uv run python scripts/evaluate_copilot_research_live.py --live --reasoning-effort high
```

第一条只列出案例；`--live` 才调用配置的 Agent 模型，可能产生模型费用。
`--case inline_quote` 可只选一个案例，也可重复 `--case` 选择多个。四个固定场景覆盖
内联价格/日期、跨币种持仓、费用缺失和年度财务反方审查。每个案例最多五次顶层模型
调用、六次工具调用及一百八十秒；Provider 内部尝试和实际费用不由这些上限保证。

验收使用内存会话和封闭的合成数据读取，不构建业务容器、不读取私人笔记/账户数据、
不连接市场 Provider 或网页搜索，也不能写入业务记录或下单。配置通过正常设置加载，
凭据不写入输出。报告默认写入被 Git 忽略的 `artifacts/copilot-research-live.json`，
可用 `--output` 指定本地位置；报告保留合成回答、调用/用量信息与代码指纹。
报告还区分每次调用的耗时、工具调用、返回或中断状态；中断调用的用量仍为未知。
`--reasoning-effort` 只选择本次验收的推理强度，不修改配置或用户偏好。
推理档位可能影响能否在预算内完成，预算停止必须保留为未完成，不能算作通过。
实际结果随本次模型、配置和来源记录，不沿用历史小样本作为当前质量证明。

自动通过只表示必需字段与解释保留、引用检查通过且流程完成。仍需人工核对回答是否
混淆标的、币种、时点、费前/净收益及年度/单季口径；报告不会把这些语义标成自动验证。
失败案例保留封闭的错误类别、有效的 HTTP 错误状态及研究停止原因；鉴权、限流、请求拒绝、超时与研究预算停止可分别核对。Provider 自定义错误码、原始错误内容及其他详情不会进入报告。它是小样本验收，不是研究
质量排名或投资效果证明。

针对投资过程的五道冻结题可用同一个隔离的 Copilot Research 运行环境收集答案。下例中的模型和档位应与本次授权一致，输出目录必须是源码目录以外的新路径。先省略 `--live` 核对任务范围。取得本次模型调用授权后才追加该参数。

```sh
uv run python scripts/evaluate_copilot_research_live.py \
  --workflow-holdout "$review_dir/capture" --expected-model opencode_go/deepseek-v4.1-flash \
  --reasoning-effort max --run-id "$run_id"
```

每题使用独立的内存会话，只能读取本题的合成事实。题目与来源各有固定指纹，逐项判读标准留给评审人。每题最多五次顶层模型调用，五题总计最多 25 次。工具读取、协议诊断和人工结论分开计数。结果写入权限为 0600 的 `answers.json`；同目录的逐题运行记录保留可见的合成草稿和封闭诊断，用于定位被拦下的回答，不保存传输原文、凭据或隐藏推理。若提供商返回的模型不匹配，后续题目保留待处理。中断时，已完成的回答可继续评阅，在途题标为 `OUTCOME_UNKNOWN`，再次执行会保留原目录。用[独立判读流程](../guide/architecture-and-performance.md#workflow-acceptance-scope)核对各题。

### OpenCode Zen / Go Provider（可选）

OpenCode Zen 与 Go 在 Console 中是两个独立 Provider，拥有不同的模型目录、Base URL
和计费/entitlement 路径，但默认共用同一把 OpenCode 账户 API key。按
[OpenCode Zen](https://opencode.ai/docs/zen/) 或 [OpenCode Go](https://opencode.ai/docs/go/)
的控制台连接流程复制 API key，再写入项目私有 `.env`：

```dotenv
OPENCODE_API_KEY=
OPENCODE_GO_BASE_URL=https://opencode.ai/zen/go/v1
OPENCODE_GO_MODEL=deepseek-v4.1-flash
EXTERNAL_NOTE_ANALYSIS_MODEL=deepseek-v4.1-flash
EXTERNAL_NOTE_ANALYSIS_TIMEOUT_SECONDS=300
OPENCODE_ZEN_BASE_URL=https://opencode.ai/zen/v1
OPENCODE_ZEN_MODEL=gpt-5.6-luna
```

Go 当前默认使用目录中的 `deepseek-v4.1-flash`，与[官方模型清单](https://dev.opencode.ai/docs/console/go/#endpoints)一致。旧的 `deepseek-flash` 名称在本次最小请求中返回 HTTP 400，而确切的 V4.1 名称返回成功。升级源码不会覆盖显式保存的模型选择；遇到同类问题时，先核对目录及最小合成请求，再由所有者决定更新相应模型字段，避免把服务拒绝请求误判为笔记或研究答案质量问题。

配置公共 key 后，Console Agent 下拉框同时显示 `opencode_go` 与 `opencode_zen`，并从
各自服务端短时缓存 `/models` 目录。`OPENCODE_GO_API_KEY` 与
`OPENCODE_ZEN_API_KEY` 仅作为可选的 Provider 专用覆盖。目录可读不等于某个付费模型已有
推理 entitlement；401/403 仍作为 typed Provider error 返回。若要让 Monitor 以其中一个
作为主判断层，另设：

```dotenv
LLM_PROVIDER=opencode_go
MONITOR_JUDGMENT_ENABLED=true
```

Go 的 `muse-spark-1.2-contributor`、`muse-spark-1.3-contributor` 以及 Grok 4.5/4.6
使用 Responses API。Contributor 模型允许使用提示词和补全训练未来模型，并受 Meta 地域
政策限制；只有所有者明确接受该条款并配置
`EXTERNAL_NOTE_CONTRIBUTOR_TRAINING_OPT_IN=true` 后，才允许任一 Contributor 模型接收
私密研究内容。订阅限额、模型
entitlement、地域限制与上游故障会保留为 typed Provider error，
不会静默切换成行情事实或安静规则。该适配不会读取 `~/.local/share/opencode/auth.json`，
不会把任一 API key 发给浏览器，也不发布原生 Web Search。

所有 OpenCode Go HTTP 请求（Chat Completions、Responses、Messages、流式响应与模型
目录）都会携带 `x-opencode-session`。Agent 对话使用 Conversation ID，笔记解释/升级复核
使用 Note ID，Monitor 判断使用 Monitor ID，Trade Retro 使用幂等键作为稳定工作流身份；
适配器发送前统一做不可逆散列，所以这些内部 ID 不会原样离开进程。同一工具循环、重试或
结构修复复用同一值，不同工作流不会有意共用会话。该要求仅适用于 Go，Zen 请求不附加此头。

日常入口是首页 **Your Notes**：先在 Moomoo 写笔记，再按 **Sync Moomoo Notes**
同步。该入口只捕获笔记，不解释正文、不刷新券商；无需先创建研究档案。随后可在 Codex
明确请求读取并讨论指定笔记，需要留存时再请求记录本次结论。升级后请重连 MCP。

Journal 的 `Refresh Sources` 是另行授权的解释流程：扫描本机 Moomoo 缓存并快速返回；
在已有私人正文处理授权下，新 revision 的正文会在
后台发送给单独配置的 OpenCode Go 模型，默认 `deepseek-v4.1-flash / max`，使用
300 秒单次超时；首次解读模型和推理档可按下文独立配置。该授权只覆盖笔记结构化草稿，关闭 Web Search，且不能确认 Research 状态、
创建 Monitor 或授权订单。未署名段落确定性视为本人观点，明确姓名前缀保留为外部观点。

默认主调用使用 `deepseek-v4.1-flash / max`。设置 `LLM_PROVIDER=opencode_go` 后，Monitor、
事件解释、复盘与 Agent 复用 `OPENCODE_GO_MODEL`；笔记的两个模型字段独立配置。
复合 Monitor 持续记录 `PROVIDER_REQUEST_REJECTED` 时，可先用完全合成的请求核对当前模型
标识。旧的 `deepseek-flash` 在本机 Go 端点返回 400，改用 `deepseek-v4.1-flash` 后
同一端点可返回有效判断。改动共享配置后重启 Console API，再查看下一次 Monitor 定时运行的回执。
[OpenCode Go 模型目录](https://opencode.ai/docs/console/go/)

首次笔记解读另有 `EXTERNAL_NOTE_ANALYSIS_REASONING_EFFORT`，留空沿用 `max`；
该值同时用于实际请求和结果回执。例如显式配置 GPT6 Luna high 与 Beam 免费备用：

```dotenv
EXTERNAL_NOTE_ANALYSIS_MODEL=gpt-6-luna
EXTERNAL_NOTE_ANALYSIS_REASONING_EFFORT=high
```

笔记首次意图解读可显式启用官方 OpenCode CLI 备用路径，Beam 示例：

```dotenv
EXTERNAL_NOTE_CLI_FALLBACK_ENABLED=true
EXTERNAL_NOTE_CLI_FALLBACK_MODEL=beam-free
EXTERNAL_NOTE_CLI_SECONDARY_FALLBACK_MODEL=deepseek-v4.1-flash-free
EXTERNAL_NOTE_CLI_EXECUTABLE=/opt/homebrew/bin/opencode
```

需要本机安装 OpenCode 1.18.0 或更新版本；升级 Homebrew 安装可运行
`brew upgrade opencode`。模型仅允许 Space Bunny、Cat Jam、LongCat 2.5 Preview、
Step 5 Preview、DeepSeek V4.1 Flash（`deepseek-v4.1-flash-free`）、
GLM-5.3-Flash（`glm-5.3-flash-free`）、MiniMax M3.1 Flash Free
（`minimax-m3.1-flash-free`）、Beam Free（`beam-free`）的免费 ID，
默认 Space Bunny。Beam 不用于训练、保留 30 天，使用前需核对账户及实际使用地区是否受支持。
主模型限流、超时、服务不可用、额度或
本地排队失败，以及一次格式修复后仍未通过校验，才进入备用路径；鉴权、配置、
授权失败和取消不触发切换。升级复核草稿与 Monitor 使用各自已有配置。
`EXTERNAL_NOTE_CLI_SECONDARY_FALLBACK_MODEL` 留空不启用第三级；上面的配置按
Luna → Beam CLI → DeepSeek Flash Free CLI 顺序切换。每一级使用同一份原始笔记、
上一版解释和澄清上下文，各自保留最多一次结构修复；不会把失败输出传给下一级。
任一级成功即停止，鉴权/配置错误或取消也立即停止；两级 CLI 都受总开关控制。

CLI 通过标准输入接收文本，使用所有者临时目录隔离配置、会话、缓存和日志，结束或
取消后清理；不会复用个人 OpenCode 会话。官方客户端保留工具声明，所有操作均要求
审批，非交互运行自动拒绝审批且不传 `--auto`。出现工具事件的结果直接拒绝。
文本 JSON 转为笔记提取参数后仍通过原 schema、作者归属校验及最多一次结构修复。
结果记录实际 `opencode_cli` 来源、模型 ID 和 `provider_default` 推理档；不将客户端
默认推理冒充为 `max`。主调用失败码只写入无正文诊断。免费额度和模型可用性由上游决定。
CLI 同样使用 `PROVIDER_PROXY_URL`：显式代理覆盖桌面继承的代理和通配绕过设置，
仅保留 localhost 回环通信直连。未配置时沿用进程代理。代理凭据只进入子进程环境，
不进入命令行或诊断。保留 TLS 证书校验，允许继承 `SSL_CERT_FILE`、`SSL_CERT_DIR`
及 `NODE_EXTRA_CA_CERTS`，不继承关闭证书校验的开关。
失败诊断区分 TLS 校验、上游 HTTP 错误、工具操作拒绝、子进程退出、输出超限和响应未完成，
只记录封闭类别、HTTP 状态及是否已有部分输出；不保存错误正文、请求头或代理地址。
证书校验失败、截断或未知结局不通过自动重试隐藏；先检查代理路由和本机信任配置。
Cat Jam、DeepSeek、GLM-5.3-Flash、LongCat、MiniMax 与 Beam 免费 CLI 模型的推理与最终 JSON 共用输出预算；
为它们预留 32,000 token，
其他 CLI 模型仍为 8,000。原有单次超时、正文大小、schema、作者归属和一次格式修复
上限保持有效。客户端因 `length` 结束时记录 `token_limit` 并拒绝未完成结果，
不再与连接失败混为一类。
Go 的 Chat Completions 与 Responses 请求不发送客户端输出 token 上限，包括服务内原有的
384/5000/8000 预算；普通调用、流式和重试策略一致。平台自身限制、超时与输出结构校验保留。
Messages 协议仍保留其必需的 `max_tokens`；Zen 和其他 Provider 的预算不变。
Console 会保留浏览器中主动选择的 Provider/模型；默认值更新不覆盖已有选择，需在模型菜单
选择 `opencode_go` → `deepseek-v4.1-flash` 才会改变该浏览器的既有选择。

升级复核默认配置：

```dotenv
EXTERNAL_NOTE_REVIEW_MODEL=deepseek-v4.1-flash
EXTERNAL_NOTE_REVIEW_REASONING_EFFORT=max
```

Contributor 是可选替代模型。所有者明确接受训练条款时，才可使用：

```dotenv
EXTERNAL_NOTE_REVIEW_MODEL=muse-spark-1.3-contributor
EXTERNAL_NOTE_REVIEW_REASONING_EFFORT=high
EXTERNAL_NOTE_CONTRIBUTOR_TRAINING_OPT_IN=true
```

示例使用 `high`；Muse 1.3 的模型菜单也提供 `xhigh`，选定档位原样发送到
Responses API。当前 Go 路由拒绝 `reasoning.effort=max`（HTTP 400），因此菜单不发布
该档位，也不把它静默映射成 `xhigh`；待上游支持后再更新能力目录。
OpenCode Go 的 `omen-alpha` 从实时模型目录发现，显式使用 Chat Completions 路由，
可在 Agent 模型菜单选择，也可作为独立配置的 review model；接入本身不会切换生产模型。
关闭 opt-in 或将其遗漏会在配置阶段 fail closed，不会静默把私人正文发送给 Contributor。
升级复核的结构错误最多修复一次；忠实度守卫拒绝的时间、数字或行动条件立即失败，
保留精确错误码，不进入结构修复重发。失败草稿不被采纳；复核任务数不等于模型请求数。

该入口现已扩展为 provider-neutral `Refresh Sources`。可用
`uv run trading-partner-observation-sync` 同步全部配置来源，或通过 `--source MOOMOO_NOTE`
限制单个 adapter。不能直接读取的来源可按
`docs/contracts/observation-source-v1.schema.json` 将完整正文 JSON 放入
`data/observations/inbox`；文件保留原 source code，进入同一不可变 revision、作者归属、模型草稿
与 Decision review 链路。列表摘要不能通过该 bridge 冒充全文。

`data/observations/` 是 owner-only 运行数据并被 Git 整体忽略。安装版的相对路径统一从
`runtime.env` 所在的 runtime root 解析，而不是从 Wheel/虚拟环境目录解析。账户成本校正同样只
允许保存在 runtime `data/secrets/account_basis_checkpoints.yaml`；仓库中的
`config/account_basis_checkpoints.example.yaml` 仅为空结构示例。

Moomoo 笔记还支持一个不控制桌面 UI 的可选只读增补层。它使用用户主动提供的原始 Cookie
header 请求内部 note-list 与 editor HTML，并从 `window.__INITIAL_STATE__` 读取正文。Cookie
只保存在 owner-only 的 `data/secrets/moomoo_notes_cookie.txt`，不进入 `.env`、数据库、日志、
错误信息或 Console payload。不要把 Cookie 作为命令行参数；从标准输入写入，避免 shell history：

```bash
# Copy a Cookie header from a separately authenticated Moomoo Web session.
# The desktop app's CEF Cookie database contains only locale/presentation state.
pbpaste | uv run trading-partner-moomoo-notes-cookie set
uv run trading-partner-moomoo-notes-cookie status
uv run trading-partner-observation-sync --source MOOMOO_NOTE
```

`MOOMOO_NOTES_PROXY_URL` 可单独指定笔记链路的 HTTP(S)/SOCKS 代理，留空继承
`PROVIDER_PROXY_URL`；不会改动其他 Provider。SOCKS 支持随 `all` 安装，
单独安装需 `httpx[socks]`。

每个 HTTP 请求前都会在
`MOOMOO_NOTES_REQUEST_DELAY_MIN_SECONDS`–`MOOMOO_NOTES_REQUEST_DELAY_MAX_SECONDS`
之间重新抽取随机等待，全部串行执行，并受 stock/note 数量上限约束。缺少或过期 Cookie、429、
网络错误或内部页面结构变化只产生闭合 warning 并回退缓存；缓存原文仍为 `SUMMARY_ONLY`，可通过 Open Note 或授权的 `view_get/note` 分页读取，
不再隐藏为只有元数据。每次同步都刷新已知标的的远端列表并跟随分页，达到扫描上限
会明确报缺口；后续认证失败保留此前成功读取的结果。该接口
不是 Moomoo OpenAPI，可能随版本变化，不得用于写回、发帖或任何交易操作。
Moomoo 桌面原生桥接注入的会话票据不会写入标准 CEF Cookie 数据库。禁止用 Computer Use、
坐标点击或 UI 自动化读取 Moomoo；经用户明确授权，可只读分析进程元数据、本地 IPC 与网络协议
形态，但不得修改应用、系统代理/证书、账户或交易状态，也不得显示或持久化恢复出的凭据。
缓存中的完整 editor HTML 仍可只读恢复。

Agent 模型请求失败会在对话区显示专用通知卡，并随 durable turn 保留。通知只包含
Provider、模型、内部错误码、安全 HTTP 状态、是否可重试、尝试次数与固定说明。例如
HTTP 400/422 显示不可重试的 `PROVIDER_REQUEST_REJECTED`，HTTP 401 表示 Key
认证失败，HTTP 403 明确表示模型 entitlement/地域/账户策略拒绝，HTTP 429 显示
`PROVIDER_RATE_LIMIT_ERROR`，HTTP 503 显示 `PROVIDER_UNAVAILABLE_ERROR`。通知不会显示
endpoint URL、响应正文、异常文本、请求体、headers 或 API key。
通知固定显示在会话滚动区上方，关闭后会在本机保留最近 50 个 turn 的展示偏好；关闭
通知不会删除失败 turn、错误码或 Provider 审计，新失败仍会自动出现。

曾配置的 Ox Alpha Free 使用模型 ID `x-preview-f-free`。11 月 15 日复核时该 ID 已不在
Zen 公开目录中。选择备用模型前，先核对当前目录并用合成请求验证可用性和输出结构。
[Zen 模型目录](https://opencode.ai/zen/v1/models)

### 复合 Monitor 模型

Composite Monitor 与 Agent 的默认模型分开配置。Monitor 默认使用：

```dotenv
MONITOR_JUDGMENT_MODEL=deepseek-v4-flash-0731
MONITOR_JUDGMENT_FALLBACK_PROVIDER=bailian
MONITOR_JUDGMENT_FALLBACK_MODEL=qwen3.8-max
MONITOR_JUDGMENT_FALLBACK_REASONING_EFFORT=high
```

主模型走百炼 Chat Completions 并携带 `response_format=json_object`。若首次内容不是完整
合约 JSON，只允许一次 structure-only 重试；重试不得改变 feature snapshot、确认状态或
事实判断。备用 Qwen 继续走百炼 Responses。

选择 OpenCode Go/Zen 作为 Monitor Provider 时，Chat Completions 路由优先使用唯一的
function call 及其参数 JSON Schema，Responses 路由优先发送 strict JSON Schema；若兼容网关
明确拒绝结构参数，才降级为 JSON-object 模式。系统只投影 schema 已声明字段，再执行本地
闭合枚举、必填字段、长度、数量与证据校验；不合约输出只允许一次 structure-only 修复，
不能从自由文本猜测或补造判断。

主模型输出通过结构校验后，若本地发现引用了不存在的证据等问题，已配置的备用模型会收到同一份输入。
备用结果仍需通过本地证据校验。备用模型引用无效证据时，本次复合判断标为失败，确定性规则结果仍然可用。
每个适配器最多做一次结构修复。百炼 Responses 的修复仅使用原材料。备用适配器返回失败时，
Monitor 将该失败作为本轮结果。
近期判断失败后，下一轮会重新判断，即使确定性特征回到先前成功时的状态。Monitor 或提示词版本变化时也会重新判断。

### 笔记解析的模型选择与忠实度

Go 模型目录是可选模型清单，不代表每个模型都适合笔记解析或支持相同请求协议。
Grok 4.7 与 GPT 6 Luna 使用官方指定的 Responses 路径；目录发现本身不切换现用模型。
模型更贵或输出更长不能作为升级依据。比较应使用同一输入、作者归属、网络配置、超时
与结构校验，并分别记录内容忠实度、请求兼容性和服务可用性；连接失败属于明确失能，
不归类为理解错误，但必须留在端到端通过率的分母。

初步解释与进一步复核共享原文忠实度要求：四情景只是固定输出槽位，缺失条件明确标记
“原文未给出”；不复活已撤回的历史计划，不把独立价位拼成震荡区间，不把已有持仓
改写为新的 HOLD 指令。只观察不操作的最新 USER 声明维持 NO_ACTION；重新评估是否
加仓保留 REVIEW；明确失效退出只属于 INVALIDATION。不得用外部作者的条件填补
USER 的确认条件或风险边界；用户明确采纳时只保留其采纳的部分。方向、持有周期、
成交状态分别取证，不由操作记录推断涨跌方向或当前仓位；旧条件未重申不等于撤销。
只有真正互斥的断言才列作矛盾，其余有效性疑问保留为缺失证据。
模型草稿仍需原有校验与用户审阅，不保证完全正确。

TP/take profit 须结合上下文区分意图、挂单和成交，未知成交状态不能抹掉明确计划。
保留 USER 自述意图并限制外部观点的采纳范围；更保守的输出也可能遗漏原意。
超时、服务错误和无效结构分别记录，不从端到端分母中剔除。完整方法、回归集与恢复要求见
[笔记模型评测](note-model-evaluation.md)，历史结果保留在所有者私有目录。
现用模型配置不随比较自动改变；评测草稿不修改正式判断，不扩大 Contributor 授权。

### 受保护的局域网访问（可选）

需要从同一可信局域网中的手机或另一台电脑访问时，后端仍保持在
`127.0.0.1:8765`，只把 Next.js 前端绑定到 `0.0.0.0:3000`。前端通过同源代理访问后端，
浏览器不能直接连接数据 API；所有页面和代理接口先验证 HttpOnly、SameSite 会话 Cookie。

先按上文在终端一启动后端。终端二用非空密码启动 LAN 模式：

```bash
cd console
read -rs "TRADING_PARTNER_CONSOLE_LAN_PASSWORD?LAN password: " && echo
export TRADING_PARTNER_CONSOLE_LAN_PASSWORD
npm run dev:lan
```

启动信息会列出可用的 `http://<Mac局域网地址>:3000`。其他设备打开该地址后先进入登录页；
登录会话有效 12 小时，也可从左下角主动退出。可用
`TRADING_PARTNER_CONSOLE_LAN_PORT` 改用其他 1024–65535 端口。

这个模式面向可信家庭/办公局域网，使用普通 HTTP，不适合公网、访客 Wi-Fi、端口映射或
云服务器。密码不要写入 URL、`NEXT_PUBLIC_*`、Git 或聊天记录。使用结束后按 `Ctrl-C`
停止前端并执行 `unset TRADING_PARTNER_CONSOLE_LAN_PASSWORD`。需要跨不可信网络访问时，
应另行使用带 TLS 和设备身份的私有网络方案。
密码至少 16 个字符；登录失败按客户端在有界窗口内限流，跨站 Origin 会被拒绝。

若希望 Console supervisor 每次启动时同时开启受保护的 LAN Web，安装持久模式：

```bash
uv run trading-partner-agent console install --lan
```

密码生成或复用于 owner-only 的 `data/secrets/console-lan-password`，LaunchAgent 只持有文件路径。
本机可用 `cat data/secrets/console-lan-password` 读取登录密码。此后普通
`uv run trading-partner-agent console restart` 会一起重启 loopback API 与 LAN Web；后端仍不
绑定 LAN 地址。可用 `--lan-port 3001` 选择其他端口。

页面包括：总览、全部
研究档案/Thesis、Journal、Judgment Scorecard、Catalyst Agenda、Trade Retro、Monitor 定义/Run/事件、24 个 MCP 能力、持久化账户、
同步/OAuth/通知/数据库/保留策略。

总览 Review Queue 是内部持久化决策闭环，不增加公开 MCP 工具。Acknowledge 可选填期限；
Resolve 必须填写关闭依据并可记录 resolution ref。每次写入带 Console session、expected
version、idempotency key 和用户授权说明。只有成功完成的 durable source projection 才能
触发自动关闭；Provider/数据库读取失败只显示降级，不得解释为问题已消失。

Research 页面使用研究标的索引和单个研究档案工作区：默认包含已归档研究档案，并展示所选研究标的的
Thesis、当前版本、假设、失效条件、开放问题、Trade Plan 与待审候选。读取只通过现有
`research_get/query` 与 `research_get/state` 聚合，不会请求行情 Provider。
用户可以创建、编辑或归档研究档案；研究档案编辑只修改标题、摘要、标签和关联研究档案。Thesis
修改始终先产生候选，再由用户显式确认或拒绝，不能覆盖已确认 revision。单个研究档案的研究
状态读取失败时，该研究档案仍保留并显示局部错误，不会让其他研究档案从页面消失。

Portfolio 页面使用 Holdings、Activity、Performance、Risk 四个稳定标签页。初始加载只聚合
持久化账户快照、交易、暴露、覆盖回执和风险状态，不访问券商或其他上游。账户和交易各有
独立的显式同步按钮；同步失败只影响对应区域。Holdings
按账户展示原币种现金、净资产、购买力、融资、快照时点、警告和持仓；Activity 保留交易与
覆盖缺口；Performance 只做可追溯的 FIFO/券商成本口径计算；Risk 支持当前政策、确定性检查、
手工假设新增或已确认 Trade Plan 试算。Watchlist 暂不在 Portfolio 前端展示，相关 MCP 能力
仍可在 Capabilities 工作台中使用。
所有写入继续经过 compact Registry 的 expected-version、confirmation 与 idempotency 校验，
页面不提供订单、隐含 FX 汇总或后台自动刷新。

Trade Retro 页面读取不可变的历史运行，不会刷新券商。用户应在周期开始前点击
`Prepare next week` 固化当前 Trade Plan 和 Decision Record；周期结束后点击
`Run previous week`，用持久化成交与覆盖回执做确定性纪律审计。可选模型只叙述已计算
Finding，失败不会丢失确定性结果。每个 Run 可展开查看完整摘要、Finding 和交易引用；
`Review` / `Edit review` 会追加一个人工复核版本，可修改整体复核状态、纠正说明、行动项和
逐 Finding 结论。保存需要显式确认，并以 `expected_version` 拒绝陈旧页面覆盖。原始 Run、
模型摘要和 Finding 始终不可改。`Export to Obsidian` 只替换配置目录中周记的 Trading Partner
marker block，并包含最新人工复核，不覆盖手写正文。命令行等价入口为：

```bash
uv run trading-partner-retro prepare \
  --start 2026-08-10 --end 2026-08-17 \
  --idempotency-key retro-plan-2026-w33
uv run trading-partner-retro run \
  --start 2026-08-10 --end 2026-08-17 \
  --idempotency-key retro-run-2026-w33 --export-obsidian
uv run trading-partner-retro history
uv run trading-partner-retro weekly --export-obsidian
```

如果不传日期，CLI 使用上一完整 UTC ISO 周。Obsidian 导出需要配置
`RETRO_OBSIDIAN_JOURNAL_DIR`；不开启 `TRADE_RETRO_LLM_ENABLED` 或模型不可用时，
确定性中文报告仍然可用。面向现有周六定时任务，`weekly` 使用固定的周一 00:00 UTC
至周六 00:00 UTC 窗口，完成审计/可选导出后再固化下一周同口径快照；Automation
不再自行解析周记或重建交易纪律结论。

Catalyst Agenda 页面只在用户点击时运行免费 Provider 同步；普通加载读取持久化 scope、
coverage、事项版本和 sync receipt，不刷新行情、账户或 Watchlist。用户可创建、修订、取消
事项，或把已发生事项链接到同研究范围的 Event/Report/Evidence；每次写入要求确认、幂等键
和 expected version。结果表单可从 durable timeline/search 选择候选事实，也可直接输入 ID；
OCCURRED 结果的补充或纠正会追加新 version。Yahoo/yfinance 日期是 current-only，FRED release date 不保证精确发布
时刻，失败和日期漂移不会被解释为“无催化剂”。页面可预览或入队一条移动端 Agenda
Telegram 摘要，发送仍复用 generic durable Outbox。

CLI 同样可在一次显式同步后入队并尝试发送摘要：

```bash
uv run trading-partner-catalyst-sync sync --window-days 30 --notify --flush
```

Judgment Scorecard 页面选择 Research Subject 与明确 Thesis 后生成不可变校准 run，并浏览
历史。S1 展示 revision 定义、evidence、失效条件、Trade Plan/Monitor、行动时序、Trade
Retro 和 Catalyst outcome 九个维度；它不生成总分，不回写 Thesis/Plan，也不调用 Provider
或 LLM。历史 run 按其原 algorithm contract 原样读取，不用当前事实重算过去。

已有历史周记可做一次性迁移：

```bash
uv run trading-partner-retro import-markdown \
  --path /absolute/path/to/WeekNN.md \
  --start YYYY-MM-DD --end YYYY-MM-DD \
  --idempotency-key legacy-retro-YYYY-wNN
```

该命令只提取 `## 2. Retro` 到下一个二级标题之间的原文，保存为明确标注的
`trade-retro-legacy-markdown-import-v1` 不可变 Run。它不会把旧文字伪造成结构化 Finding，
也不会宣称重新验证了成交覆盖；后续修订仍通过 Console 的 append-only Review 完成。

Monitor 页面提供专用编辑器，不需要手写 MCP JSON：可按市场和代码/名称解析规范
`instrument_id`，选择按需、整点间隔或 A 股/美股收盘后 cadence，并添加多条价格、
组合风险或事实比较条件。事实比较覆盖价格、成交量、技术面、基本面、公司事件、宏观、
情绪、Thesis 状态和组合风险；页面会根据事实类型提示 `metric_key`，并在提交前检查
必需标的、阈值、事件比较方式和数据时效。编辑现有 Monitor 会创建新版本，不覆盖历史。
事件流显示真实 `event_type`、严重度、观测值和阈值；用户可在页面填写审计说明后执行
`ACKNOWLEDGE` 或 `RESOLVE`，两者仍通过 `monitor_manage` 的确认与幂等门。
每条 Monitor 规则在创建和更新时必须填写具体释义；规则卡片将释义与机器 `rule_code`、
方向/阈值、严重度、当前观测和状态一起展示。Monitor 卡片分别显示原始创建时间和最近运行时间。
总览及 Monitor 页的最近 Run 会显示本次 observation 实际记录的标的代码；只有 Run 版本
与当前 Monitor 版本一致时才附带当前名称，避免 Monitor 改版后把旧运行误标成新标的。
失败 observation 的详情会直接展示结构化 Provider 诊断链：Provider、请求阶段、typed error、
HTTP 状态、attempt 和 retryability。诊断是为定位“解析失败、主源失败还是 fallback 失败”而
设计的，不保存 URL、代理地址、请求头、响应正文或异常原文。迁移 `0036` 之前的 Run 没有
诊断 sidecar 时，页面明确显示缺失，不能从顶层 warning 猜测具体失败环节。

能力工作台按选定 operation 的 schema 预填必需字段，并把
`technical_render_chart` 返回的 PNG image block 直接显示在结果区。账户页只按原币种汇总
持仓市值和未实现损益，不把持仓市值描述成 NAV，也不隐式做 FX 合计。

外部访问和写入操作要求用户明确点击确认。MCP 工作台仍经过原工具 schema、候选确认、
actor gate、expected version 和 idempotency 校验；前端不能把“点击运行”伪装成 Thesis、
Trade Plan 或研究记录的确认。缓存删除另有二次确认；Console 仍不提供真实下单，
确认门禁的 Schwab 下单只存在于 `broker_order_manage` MCP。

Console 的 MCP 工作台与 Codex MCP 不是两套业务实现：两种 transport 都由同一份
24-tool Capability Registry 提供 handler、请求 schema 和 effect policy。健康、账户、
自选、Research 及 Monitor 等一一对应的前端查询也通过 Registry 调用；`overview`、
`research`、`monitors` 等路由
只负责把多项读取合并成适合页面的 BFF 响应。收盘任务、通知、备份和缓存维护仍是
Console/CLI 专用 operational capability，不会为了接口对称而扩入公开 MCP。

通知同样保持在 operational CLI 边界：`trading-partner-notifications` 提供
`status`、`test`、`flush`，以及从 stdin 读取 UTF-8 正文的显式授权
`enqueue`；旧的 `trading-partner-monitor-notifications` 仍是别名。MANUAL
enqueue 必须带 `title`、幂等键、`user`/`external_agent` 确认者和授权说明，
JSON 回执不会回显正文或授权说明，也不会产生订单或其他交易状态效果。
内部确定性生产者使用封闭的 `SYSTEM` source；`MANUAL` 仅用于显式授权的调用者写入。

投递语义：durable Outbox 携带 Monitor 告警和显式授权的手工文本；重复的 Monitor
观测只留在 Run 历史，不会重复通知。每小时本地 dispatcher 重试 pending 消息，不打开
Codex 任务；统一 dispatcher 同时负责 A 股/美股/KR 收盘后 Monitor 执行，Codex
market-review Automations 不得重复 Monitor 评估或告警。真正产生状态转换的 Monitor 会在
通知末尾增加一次不超过 160 个中文字符的模型分析；同一 Monitor 同轮多个事件合并一次，
无变化不调用模型，使用 `max` 推理强度；80 秒超时或格式失败不会阻止确定性通知。显式启用 composite judgment
policy 的 Monitor 会复用同轮成功判断摘要，避免第二次调用。Trade Retro 叙述只接收已持久化的
确定性事实；搜索用量与有限来源 URL 会被持久化，价格/账户事实始终由确定性 Provider
所有。完整契约见 AGENTS.md。

独立的美股盘后编排任务在交易日收盘十分钟后运行账户、Watchlist、Observation 与
`US_POST_MARKET` Monitor 链路，并以交易日回执保证幂等。launchd 使用精简环境；外层任务
可由绝对 `uv` 路径启动，但 Python 编排器的子任务必须通过当前 `sys.executable -m` 调用，
不得再次依赖 `PATH` 查找 `uv`。运维验收需要同时检查最新 durable receipt 与 launchd
`last exit code = 0`，其中任何一项成功都不能单独证明自动链路完整。

Schwab SGOV 自动现金管理属于 operational capability，不增加 MCP 工具：

```bash
# 立即刷新 Schwab 并在终端显示所有账户的购买计划表（不通知）
uv run trading-partner-sgov-plan preview

# 安装即持久授权；检查 SGOV-only launchd 自动买入调度
uv run trading-partner-sgov-plan-scheduler install
uv run trading-partner-sgov-plan-scheduler status

# 撤销后续自动买入授权
uv run trading-partner-sgov-plan-scheduler uninstall
```

普通交易日 15:45 America/New_York 只做准备检查；15:55 再刷新并自动提交合格账户的
`SGOV BUY LIMIT · DAY · NORMAL`，官方提前收盘日分别使用收盘前 15 和 5 分钟。
launchd 每小时 `:45` 与 `:55` 只做本地到期判断，休市日和其他时段不访问 Schwab。
每账户按 `$3,000 + $200 + active BUY reserve` 保留现金，且提交前再次检查 margin、
现金、bid/ask、30 秒报价年龄和 `$0.02` 最大价差。每账户/交易日使用稳定的 preview/
submit 幂等键；`SUBMITTING`/`UNKNOWN` 不会自动重试。完成结果通过 SYSTEM Outbox
发送，回执延长至收盘后 24 小时；不调用 Codex/LLM。此授权不包含卖出、撤单、改单、
其他标的或盘前盘后/overnight 订单，其他实盘动作继续逐单确认。

## 数据维护

查看状态和保留策略：

```bash
uv run trading-partner-maintenance status
```

创建 owner-only SQLite 在线备份：

```bash
uv run trading-partner-maintenance backup
```

备份与恢复先在目标目录内的私有临时目录复制和核验，再以仅所有者可读写的单文件发布。目标文件或符号链接已存在时保留原目标。同名并发任务只有一个能成功。备份卷需要支持同目录硬链接，例如 APFS。

缓存清理默认 dry-run，只有显式 `--apply` 才删除超过保留期的已过期 Provider/Reddit 缓存：

```bash
uv run trading-partner-maintenance prune-cache --retention-days 30
uv run trading-partner-maintenance prune-cache --retention-days 30 --apply
```

Monitor Run/observation/event、研究记录、交易和账户快照都不自动删除。

### 备份自动保留

自动清理须由所有者显式安装，可先预览。它只操作备份及发布暂存文件，不启动业务服务、
刷新券商或执行迁移。数据库备份和带时间戳的发布回退包分别保留最近 3 份，再按
`Asia/Shanghai` 的自然日、周、月各保留最近 7／4／3 个周期内的最新一份；同一份可同时
满足多个周期，没有备份的周期不会补造历史恢复点。所有备份至少保留 1 小时。
带时间戳的备份按文件名中的 UTC 创建时间归档，访问核验不会改变其日／周／月分组。

网页 `.next-release-*` 和 `.next-design-preview` 保留最近 2 份；当前 `.next` 始终保留。
显式配置的暂存目录中，`任务名.六位随机码` 及 `build-staging/` 下同格式的临时目录保留
3 天。旧 `data/state/console-deploy-rollback/` 回退包纳入发布备份策略。未知名称的文件
不自动删除，也不跟随备份内的符号链接。

迁移前专用备份、`retained-*` 恢复点和手动标记的重要备份不自动过期。固定保留一个目录，
在其内创建 `.keep`；固定保留数据库文件，创建同名的 `<filename>.keep`。执行回退或继续
使用暂存目录前先标记 `.keep`，结束后可移除标记。正在被进程引用、存在打开文件、目录内
近期仍有写入，或清理前发生变化的文件会跳过。每日备份和候选检查结束后，删除前再扫描一次文件占用。
占用检查失败时整次停止删除。无法完整读取的目录单独报错并保留。

```bash
# 预览默认运行库的保留结果（不创建备份、不删除文件）
uv run trading-partner-maintenance backup-retention preview

# 安装每小时一次的本机任务；加载后即运行，休眠期间错过的执行在恢复后合并补跑
uv run trading-partner-maintenance backup-retention install

# 查看任务是否已加载及最近一次执行结果
uv run trading-partner-maintenance backup-retention status

# 立即执行一次，或撤销后续自动清理
uv run trading-partner-maintenance backup-retention run
uv run trading-partner-maintenance backup-retention uninstall
```

使用 `--staging-root <owner-only-path>` 显式纳入外置发布暂存目录；`--backup-root` 可指定
备份位置。当前源码或运行库不在默认位置时，传入 `--source-root`、`--runtime-root` 和
`--database-path`。安装任务会固定解析后的路径、当前 Python 解释器及全部保留参数，
不依赖 launchd 的 shell、`uv` 查找或隐式环境加载。可通过 `--recent`、`--daily`、
`--weekly`、`--monthly`、`--grace-hours`、`--staging-days`、`--web-recent` 和 `--timezone`
调整后重新安装。

回退演练、测试账本和带依赖的测试检出统一放在外置 `build-staging/`。先确认配置中的卷确实挂载，
再在该目录用 `mktemp -d "$staging_root/build-staging/task.XXXXXX"` 创建工作目录。把 Playwright
输出放入同一目录，并给会写入大缓存的子进程设置该目录为 `TMPDIR`。验证结束后删掉可重建的副本，
正式回退点写入现有备份目录。外置卷不可用时推迟这些重型操作。

每个当地自然日首次执行会先生成一份经过完整性、外键和迁移记录校验的 SQLite 在线备份；
当日已有通过校验的普通数据库备份时复用。备份失败不删除。外接盘未挂载或备份根目录
不存在时跳过。对 `/Volumes` 下的路径，任务会检查对应卷的挂载状态，即使系统盘还留有同名目录。
独立暂存卷未挂载时跳过该卷，继续核对已挂载的备份目录。跨进程锁避免重复执行，最近一次结果仅覆盖写入
owner-only 的 `data/state/backup-retention/last-run.json`，不累计任务日志或保存进程参数。

### 补齐历史日净值

`backfill-daily-equity` 按券商和 UTC 日期范围预览缺少日净值的实盘快照。命令从原快照读取券商净资产，只输出条数。预览范围确认后，备份正式账本再加 `--apply` 写入，重复执行会跳过已补齐的快照。

```bash
uv run trading-partner-maintenance backfill-daily-equity --provider schwab --start-date 2026-11-01 --end-date 2026-11-14
```

补录后重新读取 **Portfolio → Performance**。收益区间仍按原流水、覆盖回执和估值来源核验。

### 核对 Schwab 账户内现金分类

`reconcile-schwab-internal-cash` 按 UTC 日期显式读取 Schwab 历史交易，预览已保存流水中可核实的银行现金归集与同账户现金／融资子账户划拨。
命令只输出计数。先预览并备份账本，需要更正时再加 `--apply`。应用时重新读取券商来源，按整批核对原金额、时间及身份，只更新已存在流水的分类和映射版本。证据冲突或批次截断时终止。重复执行会跳过已更正的记录。

```bash
uv run trading-partner-maintenance reconcile-schwab-internal-cash --start-date 2026-01-01 --end-date 2026-11-14
```

补齐日净值和更正分类后，可在 **Portfolio → Performance** 重新计算可验证的无转账区间。跨账户转账仍需双边入账证据。

### 券商对账草稿（owner-only）

`trading-partner-performance-reconciliation` 只接受 `data/artifacts/reconciliation/`
目录下的相对 CSV 路径，读取时把文件限制为 owner-only 权限，输出哈希与脱敏账户摘要，
不回显原始行或账户标签。`compare-schwab-realized` 是 durable-only 对账：不刷新 Schwab，
把逐标的费后 FIFO 残差和 typed 缺口写入 `receipts/` 下的 owner-only JSON 草稿；相互抵消的
标的残差不能被账户级零总额掩盖。草稿匹配或命令成功都不构成 A1 sign-off，账户与标的
残差仍需人工复核。

## 数据集维护脚本

`scripts/` 下的两个生成器用于维护内置数据集快照，均无订单效果：

```bash
# A-share 交易日历候选（确定性：2024–2026 固定节假日 + 周末排除，无网络访问）
uv run python scripts/generate_a_share_trading_calendar.py --check
uv run python scripts/generate_a_share_trading_calendar.py --stdout
uv run python scripts/generate_a_share_trading_calendar.py --write --force

# CNINFO orgId 映射快照（--check 离线校验；--refresh/--write 拉取官方清单并重写版本化快照）
uv run python scripts/generate_cninfo_org_map.py --check
uv run python scripts/generate_cninfo_org_map.py --refresh --write
```

两者默认拒绝覆盖已跟踪文件，需显式 `--force` / `--write`；刷新后按 diff 审阅再提交。

### Console account aliases

Console reads optional owner-managed labels from `RUNTIME_ROOT/data/console/account-aliases.json`
through the read-only `/api/account-aliases` endpoint. The JSON object maps exact durable
`account_ref` values to display labels (at most 80 characters). Keep the file owner-only
and outside Git. Portfolio, Journal account filters, Cycles, activity paths, Cycle
adjustments, and Overview account notices share these labels. Unmapped accounts retain
the Provider and a short reference suffix. Aliases never change identifiers, broker
account types, filters, or transaction attribution; bind them once rather than recalculating
them from changing balances. Reload Console after changing the file.

### Journal result and filter scope

Journal keeps aggregate result metrics in Behavior; Overview does not recalculate a
second Results panel. Period and Account filters remain available while durable reads
refresh. Custom ranges require both dates and reject reversed ranges before querying;
Clear Filters restores all-history/all-account scope. Date changes reset browser
pagination. Behavior receives exact account references and aware start/end timestamps;
account aliases affect labels only. The Cycle browser uses close time (open time for
open Cycles), while transaction lists use activity occurrence time. Existing bounded
history and coverage warnings still apply; filtering is not a broker refresh.

### Observation → Research draft carryover

**Open Research** from a selected Observation keeps its exact revision as the source.
Research displays the stored model draft, source version/model, USER judgment, level
references, other speakers, and the complete parsed review. It reuses a successful
escalated draft when available and otherwise the first-pass interpretation; navigation
never invokes a model or adopts a Decision.

After **Create Research Subject**, the DRAFT Thesis editor opens with the parsed
USER statement and supporting text. **Use Review in Thesis** and **Use Review in
Plan Draft** prepare editable drafts for a matching existing Subject. The Plan draft
keeps point text in notes and USER scenarios as manual review conditions; reference
price, stop, sizing, and monitor thresholds are not guessed from untyped level text.
Existing plan settings and conditions are retained, and an open editor is not replaced.
Source content is kept in page memory, not URL parameters or browser storage; the
opaque revision ID in the URL allows the source to be read again after refresh.

### Observation refresh progress and recovery

Journal's **Refresh Sources** submits a durable `observation.refresh` run and returns
its request identity before source/model work finishes. Journal and Operations show
capture/save, interpretation, and escalated-review receipts. The browser remembers
only the opaque request identity; reloading reads progress and does not replay a
write. Use **Resume Failed Stages** after FAILED/INTERRUPTED to reuse the same run:
completed stages and successful interpretations are retained. A new refresh is a
new explicit request; it may retry failed drafts. Existing CLI/source-specific sync
contracts remain available.

Model stages have a ten-minute deadline each and at most 100 candidate calls per
stage. The current intake view is bounded to 200 notes; exceeding that boundary is
reported as degraded, not complete coverage. Provider capture uses its existing
bounded request policy. A cancelled threaded capture keeps its process lock until
the worker stops. API shutdown waits for that cleanup before closing resources.
No cancellation UI is offered for requests that cannot be stopped reliably.

Execution and quality are separate: a terminal SUCCEEDED execution can carry
`OBSERVATION_REFRESH_DEGRADED` when coverage or a draft is incomplete. Disabled
analysis is explicit, and rejected drafts do not become Decisions. A successful
process exit or a not-due scheduler skip does not certify a complete business run.
Operational diagnostics persist closed codes rather than provider payloads.

**Load Review Context** reads the exact Observation revision alongside current
confirmed Thesis/Plan/Decision references and coverage. It is explicitly current
context, not a point-in-time reconstruction of the portfolio on the note date.
Revision history remains the source for old note text and differences. None of
these reads confirms a judgment or invokes a model.

Operations shows the on-disk Git revision, working tree status, Next build ID,
and actual and expected database revisions. **Python Source Check** compares
the checkout's Python files at API startup and at the time of the read. A change
calls for a verified API restart. The check measures file contents at those two
times and is unavailable for installations without a source checkout. Non-test
startup performs a read-only migration-head preflight before repository
construction. The expected head is centralized in `application.ports.database`.

Post-market completion markers derive from the same runtime configuration as child
commands. An installed runtime without an explicit root fails closed rather than
writing under site-packages. Only the attributable default owner runtime may reuse
an owner-only legacy macOS marker for the exact same session; custom runtimes never
inherit another installation's completion marker.

### Explicit capture versus analysis

The compatibility Console sync routes (`/api/observations/sync` and
`/api/moomoo-notes/sync`) and `/api/observations/import` honor `analyze=false`:
only capture runs, with `analysis_started=false` and no implicit background batch.
`analyze=true` retains the service's explicit analysis behavior. For the complete
capture/interpret/review flow, use Journal Refresh Sources and its durable progress;
for an exact revision, use its Analyze/Retry action.

`trading-partner-moomoo-notes-sync` is a compatibility entry to the same implementation
as `trading-partner-observation-sync --source MOOMOO_NOTE`. Existing analysis flags
and receipt fields remain; the shared receipt additionally identifies source and
source capabilities. The Moomoo command cannot override its source.

### 持仓自选分组自动同步

在 Moomoo 手动建立一个名称唯一的自定义分组后，在活动配置中设置
`HOLDINGS_WATCHLIST_GROUP=<分组名称>` 即授权现有盘后任务管理该分组；留空关闭。
每个美股交易日实际收盘十分钟后，账户刷新完成即按各账户非零股票/ETF 持仓并集
添加新成员、移出已清仓成员，再回读验证。该分组应专用于持仓，手工加入的非持仓
会在完整同步时被移出；其他分组保留。账户缺失、未知质量警告、不支持的证券、
分组不可用或分页不完整时不修改，失败码记录在盘后回执中。
操作通过既有确认/幂等流程，归属于该配置代表的用户授权，按交易日去重。
移除仅使用 MOVE_OUT，不使用会影响其他分组的删除操作。
源代码运行的已安装任务下次启动直接读取新配置，无需重装调度器。

### 显式分析最新缓存片段

所有者要求分析当前可见笔记原文时，可运行
`trading-partner-observation-sync --source MOOMOO_NOTE --reanalyze-all --include-excerpts --analysis-limit 100`。
此选项允许对尚未核验完整性的列表原文生成解释，并在结果中保存范围说明。
当编辑器正文落后于列表内容时，新版本保留最新片段及完整性缺口。
经所有者确认的短笔记可通过现有全文导入入口补齐。

# 图表、估值假设与判断校准

## 日常快速复查

从 Overview 的 Today Review 选择待复查标的；同一标的有多个研究档案时，选择确切档案。卡片自动读取已同步 Moomoo 笔记中
你的最近想法、上次确认判断、新变化和持仓快照；原文、模型提取摘要和引用他人的观点
分开显示。这里只读取本地记录，不会因为打开页面而刷新行情、笔记或运行模型。

日常只需选择结果：维持判断后点击 Confirm No Action；暂缓时填写缺口和未来日期后
点击 Save Follow-up。无需再填一次标的、观点版本和计划 ID。已有原判断会被准确引用，
新决定不会覆盖旧记录。没有原判断时先整理草稿；超过卡片历史范围时使用完整研究页。

需要修改时点 Adjust Thesis / Adjust Plan，在同一 Research 页面使用已有编辑器，
点击「返回快速回顾」后原理由和日期仍保留。Review Thinking in Thesis 先展示原观点与可编辑新草稿，核对后点 Use Edited Draft
再进入正式编辑器，不会覆盖已经打开的编辑器。想法日期与同步日期分开显示；
Changes from Previous Thinking 展开上一同步版本的用户段落变化，不把文字变化当作正式观点变更。

笔记已更新但尚未同步时，点 Refresh Notes。后台沿用现有刷新与解读进度；完成后
当前空闲复查卡自动更新，保留你的输入。正式编辑中或已经记录的卡片不会被替换。
最新版本还未解读时展示你的原文片段，绝不拿旧摘要当最新观点。仅有摘要或作者归属
不明确时显示缺口；无年份日期的推断和截断信息保留在 Source Details。

复查上下文有效期二十分钟。提交前原判断或证据发生变化时会提示重新读取，并保留
输入。提交失败可使用同一请求重试恢复结果；刷新页面只读，不会自动再提交。通用
NO_ACTION 不会隐式采纳或关闭笔记的独立审阅，复杂观点修改仍保留原有提议/确认步骤。

卡片会列出本次准备的材料引用、时间和覆盖缺口；准备材料不表示每条资料都已读或采纳。
确认后，Decision 与材料引用一起保存。完成回执中的待审笔记数量是准备时的已知数量，
并非当前队列计数；需要继续处理时点 Open Remaining Notes。材料过多导致引用清单部分
可用时，先逐项检查或记录补证安排，不能使用维持快捷动作。

提交结果不确定时先点 Check Submission。刷新页面也只查原请求回执，查到已记录结果
便展示原材料，不用新资料替换它。Retry Same Review 保留原请求；只有明确未找到回执
后才可放弃该次尝试并重新读取。材料回执缺失不表示 Decision 未保存。

## 编辑研究档案和判断

新建或编辑档案时，在「关联研究档案」中输入标题或标的，选中候选项后才建立草稿关联。
用方向键切换候选项，Enter 选取，Esc 关闭列表。暂时无法读取的原关联会保留，除非手动移除。
修改后点取消可选择继续编辑或放弃修改。

在「研究判断」中添加假设或失效条件后，光标移到新行。已开始填写的行需补全必填项或移除。
如误删，可在编辑器中撤销最近一次移除。提交只生成待审阅提议，正式确认仍需核对具体版本。

## 不依赖模型的笔记审阅

在日志 → 笔记审阅中阅读 FULL 原文及作者归属，选择确切的 ACTIVE 研究档案后，点
「单独记录决策」。即使解释失败或尚未运行，也能打开确认框；理由初始为空，
需要由你填写。确认只记录引用该版本的独立 Decision，原笔记审阅仍保留自己的状态。
SUMMARY_ONLY 资料不能走此路径；同一股票有多个档案时必须明确选择。已有决定草稿
不会被新的来源替换；Notes 中明确选择档案后，后台上下文刷新不会清掉这次选择。
浏览器重载后的原请求恢复适用于 Quick Review；普通 Journal 决定草稿仍限当前页面。

## 今日队列与每周回顾

Today Review 默认只展开当前待办。相同标的的笔记、监控、催化事件和到期复查聚合显示，
各来源与研究档案仍可分别打开。Deferred 与 Reviewed 默认折叠，新证据出现后会重新
进入待办；这不会把底层笔记审阅偷偷关闭。处理失败和独立操作仍会显示。

同一研究档案里的多条 Decision 各自保留复查期限。后续 Decision 明确接续原记录，或本人在 Review Items 手动完成该提醒后，首页会移除对应待办。
在 Review Items 手动改期后，首页和队列使用新日期，刷新仍保留该日期。原 Decision 继续显示当时设定的期限。
展开 Review Items 后，复查提醒直接带入原 Decision 的后续记录入口。新理由、期限和确认
由本人填写。尚未到期的提醒留在 Deferred，组内日期采用仍待复查记录中最早的期限。
在后续表单内点 **Review Original Decision**，可以回看原理由、当时的 Thesis 和历史计划版本，
再关闭原决定继续编辑已填写的草稿。如果重读失败，页面会保留上一次核验通过的原决定、已展开的历史内容和复查草稿。
刷新首页提醒打开的页面后，可回到同一条原判断的空白续写表单。有待核对的保存回执时，Journal 会先显示回执恢复。取消表单后刷新不会重新打开。

切换到「每周回顾」，查看本地时区本周一开始至今的确认观点、原版本差异、未解决问题和
到期复查。日期窗口、来源覆盖和缺口明确显示；没有胜率或模型信心得分。记录 NO_ACTION
同样计入已复查记录，不把没有交易当作失败。这是页面内回顾，不是新增自动推送任务。
可从周报直接打开已确认的 Thesis 修订、指定研究问题或 Decision Replay。历史修订与
当前 Thesis 分开展示。决定回放沿用当时引用的修订和计划版本。若问题已有新版，页面
同时标出链接版本和当前版本。

Quick Review 的理由、结果选择与日期会在当前浏览器会话中保存，最多二十四小时，
再次打开同一标的可以恢复。未确定的提交保留原请求；重载只查询保存回执，不会重复写入。
看到未决结果时先 Check Submission，必要时 Retry Same Review。若回执确认未找到，
可主动 Abandon Attempt and Refresh 后重新核对。浏览器不支持存储时会明确提示。

## 读取财报预约日

打开 **Agenda → Calendar Sync → Configure Provider Calendar Sync**，按需填写 **Instrument IDs (Comma/New-Line Separated)**
（例如 `equity:A_SHARE:600519.SH`），选择天数后点击 **Sync Provider Calendars**。
同步会结合现有持仓、关注和研究范围；打开页面本身只读已保存记录。
A 股首版覆盖上海、深圳股票的巨潮定期报告预约日，使用来源页面返回的最近报告期。
不支持的市场或缺少精确公司身份会明确显示，不按名称猜测。

预约日按上海当地日期显示，仍可能改期。卡片的本机观察时间不代表公司的首次公告时间；
当前网页只提供有限次改期列。再次同步观察到改期时追加历史版本，不覆盖旧日期。
无记录、来源失败或网页出现实际披露日，都不会自动取消或关闭现有事件；
查看同步回执中的来源和覆盖说明，实际结果仍需独立核对并记录。

## 记录催化结果的影响

在 **Agenda** 已发生的事件中点击 **Review Outcome Impact**，核对事件的精确版本、
预期问题、实际结果及发生和记录时间。可选关联同一研究档案内已有的估值版本，
没有估值或研究档案也能记录个人解释。

填写 **Affected Assumption**，按需补充 **Valuation Impact**、**Recheck or Action Condition**，
再填写 **保存理由**，点击 **Save Personal Impact Note**。保存的是个人 Journal 笔记，
保留当时事件和估值快照；后来修改事件不会替换这条历史。正式观点、计划和提醒仍各自审阅。
提交结果未知时保留原内容和保存键，先 **Check Save Receipt**，必要时 **Retry Same Save**。
草稿只在页面内存中保留，离开或切换事件会提示。

## 查看复盘行动的历史

在 **Journal → Reviews** 的决定到期提醒中，点击 **Review Original Decision**，
可只读查看原决定的理由、历史截止时间、固定的 Thesis 修订和假设，以及明确关联的历史计划版本。
在原版 Thesis 下展开 **Historical Invalidation Conditions**，可核对当时确认的失效条件、触发观察项和严重程度。
原决定有可核对的笔记版本时，展开 **Read Original Decision Note** 可逐段读原文。每段沿用同一个 Decision 截止时点，读取失败可重试当前段落。
点击提醒标题可在原列表打开该决定的后续表单。取消后回到同一条提醒，再次打开会开始一份新草稿。
只修改了动作、情景、复查日期或关联计划时，离页或刷新也会提示。选择留在页面即可继续编辑；明确取消表单后，下次新建从默认值开始。
后续判断默认不关联计划。需要引用当前计划时勾选 **关联当前交易计划** 中显示的版本；发起或加仓必须显式选择。原决定的历史计划仍在只读回放中。
从 Journal 队列打开的续写表单沿用原提醒的首次观察时间，仅展示该时点已录入的原判断。来源读取失败时可重试，已填草稿会保留。
同一研究档案中明确接续原决定的后续判断，从实际录入时刻起才会让原决定退出到期列表。
从到期提醒提交后续判断后，若保存结果不明，可在原表单点 **Check Original Receipt**。核对成功后可打开已保存判断，回执暂不可用时仍保留草稿和原请求。
即使浏览器无法保存恢复标记，也能在当前表单核对原回执。若已刷新或关闭页面，需从已保存判断中核对。
来源缺失或时间、身份不匹配时明确提示，并可重读同一条来源。
历史计划保留当时的价格、仓位限额、条件和说明；不使用当前计划替代，也不表示条件已满足。
未关联与历史不可用分别提示，具体时间边界见[历史回放说明](evidence-links-and-research-questions.md#replay-a-decisions-historical-context)。
读取不会确认、处理提醒或覆盖决定草稿。
需要形成新决定时，再使用提醒原有的独立审阅动作。

在 **Journal → Reviews → Behavior Action History** 查看最近已返回的最多 50 次复盘，
每页 8 条。展开 **Inspect Saved Cohort** 查看当时周期和范围，
**Inspect Action Sources** 查看原观察、精确 Retro 审阅、Review Item 来源或按需读取 Decision。
展开 **Read Previous Observation** 可按原引用读取前次观察及其范围，即使前次观察早于列表中的 50 次复盘。列表未包含所引用的 Retro 审阅时，展开 **Read Exact Retro Review**，按原编号和行动的观察时间读取该版。读取失败时可重试同一条引用。
展开 **Read Saved Review Item**，按原行动观察中保存的位置读取待办，队列筛选不影响回查。**Status at observation** 按待办的开启、确认和关闭记录还原。记录有缺口时显示 **Unknown**。标题、说明和最近观察时间来自当前保存的待办。

Observation count 是同一行动文字身份被观察到的次数，不是犯错次数或独立交易次数。
RESOLVED 仅表示一次完整来源读取没有再发现该行动，不证明行为已经改善。
来源不完整、读取失败与成功空结果分别显示。

## 从研究进入图表

Research 的 Open Chart 与 Monitor 的图表快捷入口携带精确 Instrument；有 Research
Subject 时一并携带其 ID。进入「图表」后，点击「读取行情」或在标的代码输入框按 Enter 才会请求行情。更换标的或周期
会先提醒未保存修改，再丢弃旧画布，并忽略迟到的旧请求。价格复权基础由 Provider 返回，界面不虚构可选
复权参数。重新取得不同基础或数据版本时，旧画线不沿用。

日线图可按需「读取成交、笔记与判断」。成交按发生时间，笔记版本按首次观测时间，判断按记录时间，
只列出截至图表截止时点可见的同标的资料。按交易所时区唯一匹配到日线后才可定位；
上下文缺失或当天没有对应日线时不会挪到相邻交易日。成交价保留原币种，不参与图表定价。

从笔记、成交或标的工作区的记录打开图表时，链接可附带不含原始账户和流水号的记录指纹。
显式打开图表并读取本地事件后，只有唯一匹配的可见记录才会标为「本次跳转来源」。
同编号成交按券商与账户区分。没有指纹或当前页没有匹配时仍可自行选取事件。
从图表事件旁可以打开相应的原笔记、成交或正式判断，核对原始记录。

在「图形与指标」切换图形或叠加指标。把指针移到 K 线上方，读数栏会显示对应日期的开、高、低、收和成交量。
点「前一根」或「后一根」后可用方向键逐根查看，Home 和 End 跳到当前区间的首尾。
「查看 K 线明细」按从新到旧排列，每页 10 根。表格和读数栏保留来源数字的精度，图中坐标可能经过舍入。
普通时间按 UTC 展示，仅有日期的来源沿用原始标签。回看、翻页和移动指针都不会刷新行情。

展开「画线」选择工具并点「开始绘制」。清空个人画线需要再次确认。
SMC 图层锁定，用户画线可显式保存版本。点击图层或「检查图表结构」查看发生时间、
确认时间、快照状态、算法版本及源 K 线范围。「回看 → 历史截止时间」按确认时间过滤结构和
K 线；趋势和失效/回补/扫掠状态仍属于当前快照，不是历史状态重建或回测。

在 **画线版本** 填写 **保存理由** 后点击 **保存画线版本**，
保存当时的完整用户画线、原始 K 线、来源与时间、价格口径、算法和截止时间。
**读取本地版本 → 打开版本** 只读取本地历史，刷新或重启后也能恢复原图；
有研究档案时历史按该档案隔离，没有档案时按精确标的保存。打开旧版本后可继续编辑并另存子版本，
也可清空画线后保存空版本；旧版本不被覆盖。**读取行情** 则显式读取新行情并开始新画布。

保存只接受当前服务保管的快照令牌，不能提交自称来自 Provider 的价格。
令牌有效期两小时；过期后可重新打开已保存版本或重新读取行情。
支持七种现有工具，每版最多 100 个完整画线、4,000 个锚点，注释最多 500 字符；
锚点必须在可见源 K 线上。版本总大小上限 200,000 字符，超限明确拒绝，不截断来源或图形。
画布中的数值用于可视化，保存锚点规范化为最多 12 位小数的十进制字符串；源价格保留原值。

写入采用 `chart_drawings_v1` 保留标签和既有 Journal 事务、审计与幂等机制。
普通 Journal 追加不能伪造该标签。失败时保留画布与提交，**重试原保存请求**
查询或重试原请求；重试期间的新画线仍保持未保存。未保存草稿只在页面内存中，离开有提示。
读取新快照期间画布暂不可编辑；请求失败保留原图。此功能不确认 Thesis、Plan 或订单。
Capabilities 工作台中的画线仍限当前会话。

「正式交易计划」单独显示匹配标的的 ACTIVE 版本及条件。当前 Plan 没有可比的复权
基础，故其价位不叠加到算法图层。

点击「带入研究草稿」可附上解读。「前往研究档案」暂存一个与精确标的、
Subject、算法、时间与基础绑定的会话上下文，有效期 24 小时。URL 只有上下文 ID，不含
笔记和价位。Research 展示来源，用户再次接受后才预填可编辑草稿。Thesis 初始为 DRAFT；
Plan 只补充笔记和来源，不从图层推断交易阈值、止损或参考价。已打开的目标编辑器不会
被覆盖。原有提议和确认流程继续负责所有正式写入。

图表的 **末根实体 / 前期 ATR(14)** 用当前来源 K 线的收盘价减开盘价，再除以上一根 K 线结束时的 ATR(14)。例如 −2 表示向下实体长度为此前 ATR 的两倍。历史不足、分母为零或正在查看图表的早期截止时间时不展示读数。周线可能未走完；该数字用于复核位移幅度，不是交易信号。

### 核对订单块翻转

技术结果的 `tp_smc_v2` 增加 `breaker_blocks`。项目的 `tp_breaker_close_v1` 规则先要求原订单块在形成时有效，再在后续 K 线收盘穿过远端边界时确认反向区域。影线越界仍需等待收盘确认。翻转后，后续收盘越过另一端边界会使该区域失效。返回最近最多四个区域，状态属于所取快照。

在 **检查图表结构** 选择带方向的 `breaker_block` 可核对范围、原形成时间和翻转确认时间。图中的 **BB** 从翻转确认时点开始绘制。「回看 → 历史截止时间」先按确认时间筛选，源日期标签、周线边界及快照状态的限制继续随图表展示。原订单块的确认时间保留在来源 `basis` 中。

此规则参考公开的订单块失效后反转定义，并采用本项目明确的收盘判据。来源、价格调整口径及算法版本随存档保留。旧图表沿用原算法，缺少 Breaker 计算时显示未知。回退组合保留新版结果的兼容读取，旧图层继续可用，完整 BB 字段可从来源回执回查。[公开定义](https://www.luxalgo.com/library/indicator/order-blocks-breaker-blocks/)

### 核对流动性价位的越界过程

`tp_technical_v6` 的 `tp_smc_v3` 在已有 EQH/EQL 价位上记录 `tp_liquidity_history_v1`。等高／等低价位由原枢轴确认和 ATR 容差确定。第一次在后续 K 线越过外侧容差边界时，记录该根 K 线的开盘、极值和收盘，并按下表分类。

| 事件 | 价格条件 |
|---|---|
| `wick_reclaim` | 开盘和收盘都位于原价位内侧或价位上，影线越过外侧容差边界 |
| `body_reclaim` | 开盘位于价位外侧，收盘回到内侧或价位上 |
| `close_in_band` | 收盘位于原价位与外侧容差边界之间 |
| `close_break` | 首次收盘越过外侧容差边界 |
| `break_retest` | 首次收盘突破后，后续 K 线开盘在价位外侧、反向影线穿过原价位，收盘仍超出外侧容差边界 |
| `break_failed` | 首次收盘突破后，后续收盘回到原价位或内侧 |

每个已有价位最多保留三条事件，分别覆盖首次越界、首个收盘突破及其第一次回测或失效。回测和失效事件引用精确的突破 K 线时间。事件时间采用来源 K 线标签，日周线收盘边界、周线未完成和期货日期精度的说明随来源保留。来源窗口决定本次可核对的范围。

**检查图表结构** 可选择每条事件并查看价格依据。EQH/EQL 图层延伸到当前截止时间下最新可见事件，点击图层进入对应详情。事件按各自时间进入历史截止视图，价位状态仍按所取快照展示。存档及研究交接保留原算法、来源和事件；旧算法的事件明细显示未知。[参考定义](https://www.luxalgo.com/library/indicator/liquidity-sweeps/)

在 Charts 选择一条已收盘的美股或 ETF 日线事件，点 **核对交易时段** 查看 OpenD 原价的各时段极值，以及它首次出现在哪根分钟 K 线上。EQH 越界看最高价，EQL 越界看最低价。回测和失效改看反向极值。常规分钟线必须覆盖实际时段且汇总后与 OpenD 日线的开、高、低、收一致，缺线、公司行动或价格对不上时留空。复权图表继续按收盘确认，分钟 K 线只定位一分钟区间。[OpenD 历史 K 线](https://openapi.moomoo.com/moomoo-api-doc/en/quote/request-history-kline.html)

盘前和盘后先与已核对的常规分钟线对齐，再按各自完整窗口检查。零成交量分钟计入覆盖，极值只取有成交量的分钟。历史截止时间必须到达盘后收市才会显示该段极值。美东 13:00 提前收市的交易日，盘后窗口到 17:00。页面保留原价、分钟覆盖和独立获取时间。[Moomoo 美股交易时段](https://www.moomoo.com/us/support/topic4_44)

隔夜一栏对应事件日前一晚 20:00 至事件日 04:00 美东时间。起止和极值分钟都显示日期。OpenD 跨日序列需要 480 根分钟线，并与单独获取的盘前及常规分钟线在重叠段一致。序列不完整或对不上时，隔夜极值留空。历史截止仍按日线事件的收盘确认控制整个回看入口。[Moomoo 隔夜时段](https://www.moomoo.com/us/support/topic4_663)

要回查复权价位首次越界的分钟，在 **图表周期** 选择 **日线 · OpenD 前复权**，打开图表后选择事件并点击 **核对交易时段**。系统用 OpenD 的前复权分钟线逐项核对图表留存日线的开、高、低、收。价格或覆盖对不上时，分钟触发留空。突破使用外侧容差边界，回测用反向穿越原价位，失效允许回到原价位。结果同时保留首次满足条件的有成交量分钟和日线收盘确认。前复权结果随来源调整变化，存档始终保留当时的价格口径。[OpenD 复权类型](https://openapi.moomoo.com/moomoo-api-doc/en/quote/quote.html)

### 人工核对 A 股股东会通知

可按已登记的沪深 A 股标的和披露日期查巨潮资讯的股东会公告索引。

```sh
uv run trading-partner-catalyst-sync meeting-notices \
  --instrument-id equity:A_SHARE:600759.SH --start 2026-03-16 --end 2026-07-22
```

每次查询最多 180 个上海自然日、100 条公告。查询会继续读取有后续记录的页，结果用 `pages_read` 标明已核对的页数。总数变化、重复页或后续页失败会保留已核对的部分并标为 `truncated`，可拆短日期窗口再查。结果列出披露日期、公告编号、原件链接和本机查询时间。巨潮返回非零点时刻时，`published_at` 保留北京时间。零点标签按披露日期处理。索引可能包含会议材料、补充通知和决议。小崧股份 2026 年 9 月 21 日的延期通知和补充通知分别为 07:52:08 和 11:36:42，巨潮与深交所索引一致。[深交所公告查询](https://www.szse.cn/www/disclosure/listed/notice/index.html)

需要回到当时的披露窗口时，可用 `--as-of 2026-09-21T07:52:08+08:00`。查询结束日须不晚于截止时刻的上海日期。有确切时刻的记录按该时刻纳入。截止当天仅有日期的记录保留到次日可见，`withheld_by_cutoff` 单独计数。查询时间仍记录实际读取的时点。

加上 `--original-id 1225023943` 可核对洲际油气四月原通知的延期、取消和逐版前置公告。命令从同一证券的官方 PDF 提取发行人公告号、原会议日期和改期后的日期。有原公告号时仍需原日期一致。仅凭原日期衔接时，必须有完整索引且窗口内没有竞争的同届原通知。未核实候选保留编号。这一操作只读，Agenda 仍通过显式确认保存变更。

在 Console 的 **Agenda** 打开保存的会议，点击 **Review Meeting Notices** 可直接查看同一证据链。查阅从第一版引用的原通知开始，最多覆盖 180 天，并列出实际查询窗口、原件链接和披露时间精度。最新版本即使改为引用取消公告，仍按第一版的原通知核对。保存变更时继续使用条目上的 **Revise** 或 **Cancel**。

在 Agenda 以 **Investor Event** 记录实际证券、会议届次、Asia/Shanghai 会议时间和原公告链接。延期时修订同一 Agenda 条目，引用新公告并核对原通知编号。取消时填写 **Cancellation Notice Reference**，这一版本保留取消公告，原版本仍可回查。只有落款日期、没有确切公开时间的公告，可保留本机核验时间并在说明中写明日期精度。后续重新召开的会议需核对是否为新的通知。比如容百科技延期公告明确引用原公告 2026-056；洲际油气的取消公告说明另行通知，不能据此推算新日期。[原会议通知](https://static.cninfo.com.cn/finalpage/2026-09-25/1225583105.PDF) · [延期公告](https://static.cninfo.com.cn/finalpage/2026-10-10/1225599911.PDF) · [取消公告](https://static.cninfo.com.cn/finalpage/2026-04-11/1225095944.PDF)

洲际油气取消四月会议后，七月的新原通知仍使用相同届次名称。确认是独立的新会议时，新建条目，在 **Source Reference** 填入新原通知的巨潮 PDF 链接并勾选 **Use this original notice to identify a separate meeting**。之后修订该条目时可更换出处，条目仍以原通知编号识别。选择 Asia/Shanghai 时，窗口按北京时间输入和回填。[四月原通知](https://static.cninfo.com.cn/finalpage/2026-03-21/1225023943.PDF) · [七月新通知](https://static.cninfo.com.cn/finalpage/2026-07-04/1225410265.PDF)

深市日历适合查当前排期。以小崧股份为例，日历在 2026-09-30 有会议信息，原定
2026-09-28 的日期已无对应条目。金鸿控股原定 2026-03-30 的会议取消后，当天也无对应
条目。遇到日期变化或记录消失，按证券代码查原通知与变更公告。公告日期、日历入库
时间和会议时间各有独立口径。[深市日历](https://www.cninfo.com.cn/new/commonUrl?url=disclosure/tradingTips) · [小崧股份原通知](https://static.cninfo.com.cn/finalpage/2026-09-11/1225558026.PDF) · [延期通知](https://static.cninfo.com.cn/finalpage/2026-09-21/1225573670.PDF) · [金鸿控股原通知](https://static.cninfo.com.cn/finalpage/2026-03-13/1225006913.PDF) · [取消通知](https://static.cninfo.com.cn/finalpage/2026-03-27/1225037515.PDF)

按 Agenda 条目编号读取时，默认返回指定时点可见的最新版本。查看历史时，两个版本各自保留原日期与公告链接。

## 估值假设台账

对银行，在 **Valuation Method** 选择 **Bank Common Book × P/B**，再点 **Retrieve SEC Common Book**。同一份 SEC 年报必须同时提供期末母公司股东权益、优先股账面金额和普通股股数。每股普通股账面价值按前两项之差除以股数计算。确认普通股经济权利口径后，填写 P/B 倍数、敏感度步长及理由。三档情景沿用已有的版本保存流程。[JPMorgan 2025 年报](https://www.sec.gov/Archives/edgar/data/19617/000162828026008131/jpm-20251231.htm)

对保险公司，选择 **Insurance Common Book × P/B**。同样按期末实际普通股股数计算，页面可查看优先股来源及报表单列的累计其他综合收益。母公司权益保留该综合收益。若年报明确报告优先股股数为零，也可核验无优先股账面金额的情形。发行人另行公布的稀释或调整后每股账面值使用各自的分母与调整项。[Allstate 2025 年报](https://www.sec.gov/Archives/edgar/data/899051/000089905126000031/all-20251231.htm)

银行与保险的账面值读取会指出所选财年缺少的报表或字段。Chubb FY2025 的结构化数据缺优先股字段时，系统核对同一 10-K 申报的 Exhibit 4.1 中无优先权股份的声明，并匹配该财年的母公司权益和期末普通股数。页面和保存版本均保留附件出处。其他年度或发行人需要各自的证据。[Chubb 2025 年 10-K](https://www.sec.gov/Archives/edgar/data/896159/000089615926000005/cb-20251231.htm) · [Exhibit 4.1](https://www.sec.gov/Archives/edgar/data/896159/000089615926000005/cb-12312025xex411.htm)

选择 **Insurance Common Book Excluding AOCI × P/B** 可用同一份年报测算剔除全部累计其他综合收益后的情景。系统从母公司权益减去优先股账面金额和带符号的 AOCI，再除以期末实际普通股股数。年报缺少独立 AOCI 时，计算入口会提示缺口。保存版本会保留该口径与原始报表值。若发行人只调整部分投资损益或采用稀释股数，其公布值应按发行人自己的调节表核对。[Chubb 2025 年报](https://www.sec.gov/Archives/edgar/data/896159/000110465926039520/tm263568d1_ars.pdf) · [Allstate 2025 年末调节表](https://www.sec.gov/Archives/edgar/data/899051/000089905126000013/allcorp123125investorsup.htm)

对 REIT，选择 **REIT Reported FFO × P/FFO**，再点 **Retrieve SEC Annual FFO**。系统从指定 SEC 年报读取稀释普通股每股 FFO，并用同一年度对账披露的 FFO 总额与稀释加权平均股数核对精度。分成连续两表时还须核对年份、单位及分子分母的稀释调整。报告明确列出金额和股数单位时，页面会显示原始数值和单位。同一年在两组同比栏重复时，两列须一致才可用于估值。来源无法核实的项目会显示缺口。填写 P/FFO 倍数、步长及理由后，可以计算并保存三档情景。[Realty Income 2025 年报](https://www.sec.gov/Archives/edgar/data/726728/000072672826000011/o-20251231.htm) · [Public Storage 2025 年报](https://www.sec.gov/Archives/edgar/data/1393311/000162828026007696/psa-20251231.htm) · [VICI 2025 年报](https://www.sec.gov/Archives/edgar/data/1705696/000170569626000034/vici-20251231.htm)

EPR FY2025 的稀释 FFO 纳入了两类优先股的假设转换。系统核对普通股 FFO 加回优先股股息，以及稀释 EPS 股数加上假设转换的股数。页面和保存版本保留这一口径。Welltower FY2025 同一表分开列出 FFO 总额、稀释股数和每股 FFO，按表前披露的千为单位核对。[EPR 2025 年报](https://www.sec.gov/Archives/edgar/data/1045450/000104545026000007/epr-20251231.htm) · [Welltower 2025 年报](https://www.sec.gov/Archives/edgar/data/766704/000076670426000010/well-20251231.htm)

Digital Realty FY2025 的报告值是每股及每单位 **6.96 美元**。按年报脚注，将 Teraco 少数股东的 63,566 千美元 FFO 加回 2,399,032 千美元。分母将 345,717 千基本普通股及单位与 8,003 千稀释增量相加。页面与保存版本均保留这两组原值及合计，三档情景沿用同一股与单位口径。[Digital Realty 2025 年报](https://www.sec.gov/Archives/edgar/data/1297996/000110465926015365/dlr-20251231x10k.htm)

Simon Property Group 的年报按普通股与有限合伙人分别列示 FFO。系统以普通股应占 FFO 除以加权平均普通股数，再用合伙企业总 FFO 与股数及单位合计交叉核对。页面保存普通股原始分子、分母及年报出处。FY2024 和 FY2025 分别为每股 **12.99** 和 **12.34 美元**。[2024 年报](https://www.sec.gov/Archives/edgar/data/1063761/000155837025001271/spg-20241231x10k.htm) · [2025 年报](https://www.sec.gov/Archives/edgar/data/1063761/000110465926019419/spg-20251231x10k.htm)

UDR 年报把 Series E 优先股分派加回基本 FFO。稀释分母用普通股、OP/DownREIT 单位和 Series E 转换调整对账。FY2024 与 FY2025 分别为每股及每单位 **2.29** 和 **2.43 美元**，页面与存档保留原值及这一口径。[2024 年报](https://www.sec.gov/Archives/edgar/data/74208/000007420825000010/udr-20241231x10k.htm) · [2025 年报](https://www.sec.gov/Archives/edgar/data/74208/000007420826000013/udr-20251231x10k.htm)

LTC Properties 和 Regency Centers 的 FY2025 年报可与各自的 SEC 业绩附件核对。系统只取全年列。LTC 的 77,328 千美元和 46,560 千稀释股两份文件一致，发行人报告值为 **1.66 美元**。Regency 的 855,725 千美元和其中的 7,069 千美元可交换合伙单位调整两份文件一致，附件的 184,538 千稀释股复算报告值为 **4.64 美元**。页面与保存版本保留年报、附件及附件的 SEC 接收时刻。所选截止须同时覆盖两份文件。[LTC 年报](https://www.sec.gov/Archives/edgar/data/887905/000110465926019178/ltc-20251231x10k.htm) · [LTC 附件](https://www.sec.gov/Archives/edgar/data/887905/000110465926019132/ltc-20260224xex99d1.htm) · [Regency 年报](https://www.sec.gov/Archives/edgar/data/1066247/000119312526051668/reg-20251231.htm) · [Regency 附件](https://www.sec.gov/Archives/edgar/data/1066247/000119312526039477/reg-ex99_1.htm)

American Assets Trust 年报按千美元列示普通股及经营单位应占 FFO，分母采用该表披露的实际稀释股数及单位数。FY2025 的 153,449 千美元除以 76,746,917 股及单位，按披露精度为 **2.00 美元**。估值与存档均保留原始单位。[2025 年报](https://www.sec.gov/Archives/edgar/data/1500217/000150021726000008/aat-20251231.htm)

Federal Realty FY2025 从 Nareit 对账表读取普通股应占 FFO。原表的 624,256 千美元除以 86,498 千股，按披露精度为每股 **7.22 美元**。估值保留原表的两个千位单位，使用该行报告值。[2025 年报](https://www.sec.gov/Archives/edgar/data/34903/000003490326000017/frt-20251231.htm)

Park Hotels & Resorts FY2025 的年报与业绩附件均披露稀释 Nareit FFO 每股 **1.47 美元**。附件的全年稀释股数为 2 亿。FFO 总额 295 百万美元和股数均按百万位取整。系统核对两份文件的全年披露，并用取整区间验证报告值。估值及存档保留每股原值、两个披露单位和附件的 SEC 接收时间。[2025 年报](https://www.sec.gov/Archives/edgar/data/1617406/000161740626000006/pk-20251231.htm) · [业绩附件](https://www.sec.gov/Archives/edgar/data/1617406/000161740626000003/earningsreleaseex991-live.htm)

Vornado Realty Trust 的普通股应占 FFO 包含假设转换。系统读取该行对应的稀释每股数，并用加权平均普通股、股份支付奖励及可转换证券复核 FFO 的专用分母。FY2024 与 FY2025 分别复算为每股 **2.37** 和 **2.42 美元**。[2024 年报](https://www.sec.gov/Archives/edgar/data/899689/000089968925000004/vno-20241231.htm) · [2025 年报](https://www.sec.gov/Archives/edgar/data/899689/000089968926000009/vno-20251231.htm)

在美国股票 Research Subject 的 Valuation 模块显式选择 Retrieve SEC Annual EPS。
首版只接受可见的 SEC 年度 10-K/10-K/A、USD、正稀释 EPS 和完整披露日期；缺参数、
亏损、其他币种及仅有当前快照的 fallback 均显示缺口。银行、保险、REIT 和其他非普通
经营公司不适用；业务类型由用户明确声明，不代表 Provider 已完成行业适用性认证。

来源事实、用户假设与计算结果分开显示。来源保留报告期、披露时间、accession、查询
时点、稀释每股口径以及可得的同期股数。股数只作附注，不用作第二次除数。来源令牌
由当前 API 进程保管，最多一小时；页面刷新、进程重启或过期后，需显式重新取数。
计算和保存均不会隐式刷新 Provider，不调用模型。

方法 `normalized_diluted_eps_pe_v1`：

```text
归一化 EPS = 报告年度稀释 EPS × 用户归一化因子
每股估值情景 = 归一化 EPS × 用户 P/E
```

所有假设输入初始为空。用户填写归一化因子、P/E、两个敏感性步长和理由，生成基值及
上下各一步的九格情景。使用 Decimal、固定精度与舍入，缺值不作猜测。不输出企业价值
或总股权价值，不混用市值、净债务和股本；也不把历史报告 EPS 自动调整为当前拆股口径。
这是一种用户假设下的情景估值，不是客观公允价、价格预测或投资建议。

核对历史拆股时，在 **Historical Filing** 填财年期末和披露截止日（UTC）。系统从
该时点可见的最近五个年度期间中读取指定期间，使用该期间最近可见的 SEC 年报；
超过来源范围或缺项会显示不可用。每股收益和期末股数各按选中报告披露的口径保存，
同时保留披露时点和报告编号。要核对同一财年的两份报告，展开 **Compare With Earlier Filing**，
填较早截止日，再点 **Compare Filing Cutoffs**。表格并排显示各自报告的稀释 EPS、期末股数、净利润
和 accession。某一截止日资料缺失时，另一份仍可查看。对于同一财年的两份报告，如果后续年报明确披露
拆股比例和追溯列示，系统再从两份原始 XBRL 核对稀释 EPS 和期末股数，按各自披露的舍入精度验证比例。
通过时显示比例、发行人披露的日期或月份及两份报告链接。表格始终保留两份报告原值。证据不全时，
股本口径仍显示待核实。通过财报核验后，若 OpenD 公司行动记录、交易日历和原始日线也一致，
可展开 **Split-Day Price Basis**，查看拆股前最后一个收盘价、用新股数口径表示的同一收盘价，
以及新口径首个交易日的原始收盘价。价格换算只使用该次已证实的比例，估值仍采用选中财报的原始数值。

实证样本是 NVIDIA 截至 2024 年 1 月 28 日的财年。截至 2024 年 2 月 21 日可见的
原年报给出稀释 EPS 11.93 美元和 24.64 亿期末股。截止日改为 2025 年 2 月 26 日后，
下一份年报按 10 比 1 拆股追溯列示同一财年的 1.19 美元和 246.43 亿股。已用 SEC
Company Facts 实际读回这两个报告版本，并用各自股数独立复算现金流折现。
[原年报](https://www.sec.gov/Archives/edgar/data/1045810/000104581024000029/nvda-20240128.htm) · [后续年报](https://www.sec.gov/Archives/edgar/data/1045810/000104581025000023/nvda-20250126.htm)

NVIDIA 在纽约时间 2024 年 6 月 7 日收盘后完成 10 比 1 拆股，6 月 10 日开盘起按新股本交易。6 月 7 日的原始收盘价为 1,208.88 美元，换成新股本是 120.888 美元。6 月 10 日按新股本收盘为 121.79 美元。比较报告和股价时，应记录各自的股本口径、交易日和适用的拆股。原年报与后续报告分别公布了已舍入的每股收益，换算比例应取自发行人披露。
[NVIDIA 拆股说明](https://investor.nvidia.com/files/doc_downloads/2024/05/NVIDIA-2024-Stock-Split-FAQ.pdf) · [6 月 7 日原始及换算报价](https://www.sec.gov/Archives/edgar/data/1114446/000183988224018439/ubs_424b2-11021.htm) · [6 月 10 日收盘](https://www.sec.gov/Archives/edgar/data/1114446/000111444624002983/tc9080259f_1fwp.htm)

同一证券的多次拆股要按价格采用新股本的交易日依次核对。对 NVIDIA，Alpaca 公司行动接口返回了相同 CUSIP 的两条记录，分别是 2021 年 7 月 20 日开始按 4 比 1 后的口径交易，以及 2024 年 6 月 10 日开始按 10 比 1 后的口径交易。比例及交易日与发行人公告一致，这两次已核实事件的股数比例合计为 40 比 1。来源的处理日期与发行人生效日分别保留。Alpaca 的默认筛选会排除部分未处理的缺字段记录，来源也可能延迟，因而仍需另行核验目标区间的覆盖和历史可见时点。[2021 年发行人说明](https://investor.nvidia.com/files/doc_downloads/doc_faq/08/Investor-NVIDIA-2021-Stock-Split-FAQ-08.9.2021.pdf) · [2024 年发行人说明](https://investor.nvidia.com/files/doc_downloads/2024/06/nvidia-2024-stock-split_faq_investors.pdf) · [Alpaca 公司行动文档](https://docs.alpaca.markets/us/reference/corporateactions-1)

实际 MCP 的 SEC 年报查询也核对了第一段换算。以 2021 年 6 月 1 日和 2022 年 6 月 1 日 UTC 为查询时点，同一个截至 2021 年 1 月 31 日的财年分别返回原报稀释 EPS 6.90 美元和 4 比 1 后的追溯列示 1.73 美元。净利润均为 43.32 亿美元。计算时用公告比率，复核时保留报告各自的舍入精度和 accession，避免对已追溯列示的 EPS 再应用同一次拆股。[原年报](https://www.sec.gov/Archives/edgar/data/1045810/000104581021000010/nvda-20210131.htm) · [追溯列示年报](https://www.sec.gov/Archives/edgar/data/1045810/000104581022000036/nvda-20220130.htm)

显式请求美股或 ETF 的不复权日、周、月行情时，系统跳过 Yahoo，因为它的历史收盘价可能已经按拆股调整。其余已配置行情源也无法提供原始成交口径时，接口显示行情缺口。

在 **Valuation → Source Facts → Compare Historical Prices** 选两个已收盘的美股交易日。系统对照 OpenD 复权因子和 Alpha Vantage 拆股报告，核对早期收盘后至后期收盘当日的每次拆并股。两份来源的日期、比例和交易日历一致时，按累计股数比例换算较早的原始收盘价，保留两端原价。来源分歧或原价缺失时，换算值留空。页面显示本次读取的历史记录，现金分红和投资收益各有独立口径。[OpenD 复权因子](https://openapi.moomoo.com/moomoo-api-doc/en/quote/get-rehab.html) · [Alpha Vantage 拆股报告](https://www.alphavantage.co/documentation/#splits)

也可选择 **Five-Year Discounted Equity Cash Flow**。需要同一年度、同一份可见美元 10-K/10-K/A 中的经营现金流、现金资本支出和期末普通股数。优先采用单列的固定资产支出。缺少该项时，可采用报告中的生产性资产购建现金支出，包括其中合列的无形资产。两类口径分开显示，结果和保存版本保留采用的 SEC 标签。

NVIDIA 的上述两份报告对同一财年都列出 10.69 亿美元的生产性资产购建支出。按各自报告的期末股数复算，折现结果和九格敏感性均保留所选股本口径。[SEC 现金流量表](https://www.sec.gov/Archives/edgar/data/1045810/000104581025000023/nvda-20250126.htm)

该入口沿用正收益普通经营公司的来源范围。经营现金流扣除所选支出后必须为正。填写前五年现金流增速、股权折现率和永续增速，并明确确认零净举债、股本恒定、单一经济类别普通股且没有优先股或少数股东分流等情景假设。

模型将五期现金流及第五年末的永续价值折现为报告期末股本口径的每股金额。九格敏感性分别上下调整折现率和永续增速一个百分点；每格折现率都须高于永续增速。费用、借债、股东结构或股本实际发生变化时，需要重新核对假设。本口径可查阅[股权自由现金流定义](https://pages.stern.nyu.edu/~adamodar/New_Home_Page/littlebook/cashflows.htm)。

用户核对来源、假设、结果并填写保存说明后，可以显式保存不可变版本。版本复用 Journal
NOTE 的唯一幂等键、审阅者、审计和 Search 机制，以 `journal_id` 为版本身份；不新增
数据库表，不覆盖旧记录。历史恢复只恢复用户假设，重新计算仍需显式取得来源。新版本
可指向一个精确旧版本，允许独立分支而不是偷偷改写“最新”。这不确认 Thesis/Decision。

## 判断校准

Calibration 默认选择最近的用户 Decision，也支持 API 按精确 Decision 选择。
其 Thesis 与 Plan 版本保持锁定，不使用当前版本替换。页面分四组展示：

- 事实预测与已有结果：匹配版本的 Scorecard、Subject 内 Agenda 及其结果来源。
- 计划条件观察：与确切 Plan 条件匹配的 Monitor 变化，以及已有覆盖卡片。
- 执行纪律：匹配 Decision/Plan 的期前快照与 Trade Retro 记录。
- 可归因交易结果：现有记录无法建立归因时明确 UNKNOWN，不新增收益引擎。

四组不合成为胜率。Agenda 同属一个 Subject 不代表因果链接；未到复查日期、NO_ACTION、
未交易及无证据均不等于失败。每个来源独立披露不可用和有界历史的 PARTIAL 状态。
刷新只读持久数据，不生成 Scorecard、Monitor、Retro 或任何正式判断。


## Plan dependency review and execution readiness

In **Research → Trade Plan**, choose a version under **Compare with History** and
expand **Read Saved Plan** to inspect the saved notes, conditions, reference price
and validity dates. The same panel reads the original proposal reason when a
confirmed proposal is linked to that version.
Refreshing or using browser Back and Forward restores the selected version.
Expand the saved version to read its proposal reason again.

After confirming a Thesis or Trade Plan change, open Research → Trade Plan →
Dependency Review. Compare the previous Plan fields and condition definitions,
check the current Thesis revision, and inspect each Monitor's exact Plan binding.
An older bound Monitor remains unchanged. Review Rules or Pause opens that Monitor;
if its version has changed since the link was created, Console warns before you
use its existing edit/lifecycle controls. Create Monitor From Plan prepares a draft
for the current exact Plan version and still requires its normal confirmation.

From Monitor → Overview, **Review Bound Plan** reads the exact version recorded in
that Monitor definition, including its conditions, validity and confirmation actor.
The current Plan identity is shown separately. If the bound historical version is
unavailable, the reader does not replace it with the latest Plan. **Review Current
Research** opens the current Research page; it does not alter this binding. The
Monitor's observation Instrument may differ from the Plan's execution Instrument,
so both identities remain visible. Reading a Plan does not create or update an alert.

Keep Existing Rules and Defer Review record only the choice in the current view.
They do not create a durable review or reminder. MANUAL conditions link to explicit
Journal review and Agenda entry; review before acting and when the relevant evidence
changes. The owner chooses the actual reminder time.

Coverage distinguishes unconfigured, configured without observations, usable
observations, unavailable data and manual conditions. The same calculation supplies
new Scorecards. The age check is conservative elapsed time against the condition's
maximum fact age; historical observation references remain visible. A triggered
condition can be observed and still argue against execution. A read failure is
incomplete coverage, never proof that no dependency exists.

Choose Check Sizing and Risk only when considering execution. The calculation uses
durable account snapshots and the Plan reference price, shows missing NAV/cash/stop
and other constraints, and rejects results for another Plan version. Use Portfolio's
explicit Sync Accounts action if a refresh is needed; a changed price/stop goes
through the existing Plan proposal and confirmation. Optional risk inputs remain
available through the existing Portfolio risk workspace.

Prepare Separate Order Preview opens an editable capability draft with exact Plan
and Subject references. Fill and review the order terms before requesting a preview;
only a separate unexpired preview plus exact authorization can submit. Nothing on
this page grants that authorization. For UNKNOWN outcomes, inspect the existing
order intent/status without resubmitting. Use the Journal timeline and trade cycles
to reconcile partial fills and external activity; unlinked activity remains
execution-only until an explicit attribution is recorded.

# 跨资产免费数据源验证

本 runbook 只做只读请求和显式事实同步，不执行订单。默认链不需要付费订阅或 trial。

## 1. 健康检查

在已完成安装的运行环境中，通过 `capability_read(tool="system_health", arguments={})`
检查健康状态。普通验证不执行数据库迁移；版本不匹配时按
[维护指南](local-console-and-maintenance.md) 单独安排已授权的升级。

`system_health` 应列出 `cross_asset.cme_reference_configured`、
`cross_asset.dce_eod_configured` 和 `cross_asset.dukascopy_spot_configured`。
名称中的 `configured` 是刻意的：这些只验证运行时接线/开关，不代表外部域名、TLS 或
上游服务此刻可达。实际连通性必须用下方只读行情请求验证。

若运行环境不能直连这些公开域名，可在源码运行的 `.env` 或安装环境的 `runtime.env`
设置通用 `PROVIDER_PROXY_URL`。上述跨资产请求中的 CME、DCE、Dukascopy 和周末参考源使用此设置；
不设置时直连。
代理地址属于敏感配置，不得进入日志、错误详情或提交历史。

Dukascopy 默认走与当前 `dukascopy-node` 相同的 keyless Jetta 分桶接口：1 分钟按 UTC
日、1 小时按 UTC 月、日线按 UTC 年请求；每批最多 10 个并发请求，跨批等待 1 秒，
完整历史桶进程内缓存，带 `from` 的活动桶不缓存，Jetta 分桶请求默认不自动重试。
Dukascopy 周末闭市期间使用的独立 current-only 参考链会对可重试失败最多尝试三次，并把
每一跳的 secret-safe 结构化诊断写入 Monitor Run；这不改变 Jetta 历史分桶策略。Dukascopy 未公开
可验证的固定每分钟配额，因此这些是客户端节流策略，不是服务端额度声明。

`DUKASCOPY_API_KEY` 不是默认链必需项，只在 Jetta 失败且用户仍持有旧 Trading Tools key
时启用兼容回退。`cross_asset.dukascopy_spot_configured` 只反映开关/接线，真实可用性仍以
只读 quote/bars smoke 为准。

### 可选 WAF 恢复组件

当 Jetta 返回 AWS WAF challenge 时，可显式安装官方
[`dukascopy-node` 1.51.1](https://github.com/Leo4815162342/dukascopy-node/releases/tag/v1.51.1)。
该版本补齐行情导出页面的 Referer 和浏览器 User-Agent，修复 1.51.0 在 WAF 恢复时
仍收到 HTTP 403 的已知问题；上游明确拒绝访问时仍会报错。
该组件独立安装在实际 `RUNTIME_ROOT` 下，不进入项目根目录或 Console 的依赖。
将以下路径替换为需要使用该组件的运行目录：

```sh
dukascopy_runtime_root="/absolute/path/to/runtime"
npm install --prefix "$dukascopy_runtime_root/data/state/dukascopy-node" \
  --save-exact --ignore-scripts --no-audit --no-fund dukascopy-node@1.51.1
dukascopy_node_executable="$(command -v node)"
ln -s "$dukascopy_node_executable" "$dukascopy_runtime_root/data/state/dukascopy-node/node"
```

Python 接线只在该运行目录存在包时启用，并校验精确版本。此桥接需要 Node.js 24+
（用于环境代理支持）以及本机 Chrome/Chromium；依赖 `playwright-core`，但不要求常驻浏览器。
运行目录的 `node` 链接优先于 `PATH`，避免 launchd 不加载 nvm 配置而找不到 Node。
若已有该链接，先核对目标，不要重复创建；移除所指向的 nvm 版本前，应先更新此链接并重新验收。
已有 Chrome 时不下载新浏览器，不读取日常浏览器用户资料或登录态。SDK 遇到 challenge 才
临时启动隔离的无头浏览器，获取 WAF 会话后关闭，随后走 Node HTTP。CAPTCHA 仍报错。
使用代理时，目前仅支持无认证 HTTP(S) 代理，并让 Chrome 与 Node 使用同一路径。

会话由 SDK 管理在 `data/secrets/dukascopy/waf-session.json`，目录权限 0700、文件 0600；
不读取其内容进行排障，不输出 Cookie、令牌或 SDK 异常原文。桥接每次只处理一个 candle
请求，相邻请求在前次结束后至少等 2 秒，SDK 不自动重试；WAF 失败沿用 5 分钟冷却。
首次恢复允许最多 90 秒子进程预算，超时/取消会清理其进程组。元数据及其他数据源不经过此桥接。

安装和源码修改不代表既有服务已经加载；应在获授权的下一次服务重载后通过 quote/bars
验证。移走该专用安装目录并重载即可回到原 Python 请求路径；无需改变公共 MCP 接口。

## 2. 代表性 MCP 请求

先用 `capability_discover(tool="market_data_get", operation="quote")` 获取精确 schema，
再通过 `capability_read(tool="market_data_get", arguments={"request":
{"operation":"quote","instrument_id":"commodity_spot:OTC:XAUUSD"}})` 调用。
`market_data_get` 等是 capability 身份，不是可直接调用的 MCP 工具名。

分别验证 CME 当前具体合约 quote、OTC 金属和轻质原油 CFD quote/bars、CME/DCE
`futures_curve`、`spot_future_basis` 及 `technical_get_snapshot`。合约身份先通过
`instrument_resolve` 确认，日期与必要参数使用 discovery 返回的 schema，不复用过期合约代码。

WTI 日线可调用 `capability_read(tool="market_data_get", arguments={"request":
{"operation":"bars","instrument_id":"NYMEX.CLmain","start":"2026-11-23",
"end":"2026-11-25","interval":"1d","adjustment":"none"}})`。安装版曾在该区间回退到
Yahoo 的 `CLF27.NYM`，并在 `WTI_MONTHLY_CONTRACT_FALLBACK` 中披露实际合约、
美元／桶口径及主来源失败原因。核对当前行情时选用可验证的单月合约窗口。
过期合约无法读回或跨 Yahoo 换月而无法归到一个月合约时，会返回
`WTI_MONTHLY_CONTRACT_UNVERIFIED`。

检查 `sources`、`as_of`、`freshness`、`data_delay_seconds`、`warnings` 和 `errors`。
不得把 Dukascopy 称为 LBMA，也不得把连续代理称为具体合约。

## 3. 显式 EOD 同步

需要写入结算历史时，按 [行情能力边界](../guide/mcp-capability-boundary.md#36-美股韩股行情与技术事实)
运行已授权的 `trading-partner-futures-sync`，选择所需产品及真实交易日期。
同步会刷新合约定义并幂等保存 publication vintage，不属于普通只读验证。

## 4. 合理降级

- CME 公开端点 TLS/网络失败：typed provider error；不能退化成 `GC=F` 冒充具体合约。
- DCE 返回 401/403/412：`DCE_OFFICIAL_ACCESS_RESTRICTED`，非自动浏览器绕过。
- Yahoo specific contract 缺失：明确 unavailable，不改查连续代理。
- Dukascopy 不可用：XAU/XAG/铜 CFD/轻质原油 CFD 明确 unavailable，不改用期货代理冒充。
- Dukascopy `network_route=direct|proxy` 只披露采用的网络路径，不披露代理地址。Jetta
  使用固定映射 `XAU-USD`、`XAG-USD`、`COPPER.CMD-USD`、`LIGHT.CMD-USD`；旧接口的整数 instrument id
  解析只属于可选 legacy fallback。
- DCE 没有免费分钟 OHLCV：Technical/price Monitor 保持 `NOT_EVALUATED`。
- 周末参考链失败：在 Console 的 Monitor Run 详情检查 Provider、stage、typed error、HTTP
  status、attempt 和 retryability。URL、代理值、header、body 与异常原文不会被持久化；
  迁移 `0036` 之前的 Run 无诊断 sidecar 时不能反推失败原因。

Live smoke 不进入默认 CI，以免公开端点、网络和反爬造成随机失败。

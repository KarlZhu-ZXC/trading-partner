# Trading Partner Local Console

在首页，可从「我的笔记」或「成交复盘」独立开始回顾。日志、研究档案、投资组合和系统
提供进一步核对。普通读取使用已保存资料，刷新来源和写入各自需要明确授权。
当前能力见[产品说明](../docs/product.md)，日常流程见[笔记到决策与复盘](../docs/guide/note-decision-workflow.md)。

开发需要项目支持的 Python／uv 环境及 Node.js 22.13.0 或更高版本；具体依赖以
`package.json` 和锁文件为准。编写前端代码前阅读本目录 [AGENTS.md](AGENTS.md)。

## 启动

已安装日常版时，直接打开 [成交复盘](http://127.0.0.1:3000/?review_window=activity)。
[固定版本与回退](../docs/operations/local-console-and-maintenance.md#将服务和定时任务绑定到同一版本)
说明如何核对运行目录。开发调试请先确认使用独立数据库，并避免占用日常服务的端口。

以下步骤适用于新开发环境。先在项目根目录启动 API。

```bash
uv sync --extra console
uv run trading-partner-console
```

然后在另一终端启动前端。

```bash
cd console
npm ci
npm run dev
```

访问 `http://127.0.0.1:3000`。API 固定只接受 `127.0.0.1` / `localhost`；
前端默认通过同源 `/api/console` 代理读取 `http://127.0.0.1:8765`，需要切换后端时，在 Web 进程中设置
`TRADING_PARTNER_CONSOLE_BACKEND` 指向对应的回环服务。

## 运行与交互规范

- 本机 supervisor、可信局域网认证、备份及恢复使用[操作指南](../docs/operations/local-console-and-maintenance.md)。
- 控件、主题、布局、键盘与窄屏规范使用[Console 设计系统](../docs/guide/console-design-system.md)。
- 合成预览及生产构建采用独立目录，避免覆盖正在运行的 Console；步骤见设计系统。
- Copilot 的模型选择、Tavily 搜索、确认及恢复边界由[Agent 契约](../.agents/references/agent-runtime.md)维护。
- Charts 可以显式保存并回放原始快照上的绘图版本；Capabilities 工作台仍为会话级画线，见[图表指南](../docs/guide/research-chart-valuation.md)。

## 验证

按变化选择最小检查，具体规则见[项目代理指南](../AGENTS.md#verification)。
文案和文档修改只审阅差异；控件修改运行相关 convention 检查及浏览器用例。

```bash
npm test
```

`npm test` 是快速单元／源码检查；`npm run test:full` 包含构建、单元、渲染和浏览器检查，
用于 CI 或确需完整验证的检查点。不要为文档改动运行全套构建。

本控制台依赖本机数据库与机密配置，不部署到公共 Sites Hosting。

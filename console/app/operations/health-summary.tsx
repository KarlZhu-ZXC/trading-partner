import { displayCode } from "../lib/display-code";
import { Card, DescriptionList, Disclosure, ErrorNote, formatDate } from "../components/ui";
import { envelopeData, listOf } from "../lib/api";

type Dict = Record<string, unknown>;
const missingLabels: Record<string, string> = {
  system_health: "系统健康", monitor_read: "监控", maintenance: "数据库维护", identity: "运行版本",
  post_market_sync: "盘后同步", notifications: "通知", observation_review_metrics: "笔记评审",
  sync_receipts: "同步回执", outbox_entries: "投递记录",
};
function knownCount(value: unknown) {
  return Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : null;
}
function versionStatus(identity?: Dict) {
  if (identity?.python_source_changed_since_start === true) return "启动后源码已变动";
  if (identity?.python_source_changed_since_start === false) return "启动与磁盘源码一致";
  return "缺少源码指纹";
}

export function HealthSummary({ data, inventory, loading, error, requested }: {
  data: Dict | null; inventory: Dict | null; loading: boolean; error: string | null; requested: boolean;
}) {
  const identity = data?.runtime_identity as Dict | undefined;
  const maintenance = data?.maintenance as Dict | undefined;
  const sync = data?.post_market_sync as Dict | undefined;
  const delivery = data?.notifications as Dict | undefined;
  const health = envelopeData<Dict>(data?.health);
  const quality = health?.data_quality as Dict | undefined;
  const issues = listOf<Dict>(quality, "issues");
  const accounts = listOf<Dict>(quality, "account_snapshots");
  const ages = accounts.map(a => knownCount(a.age_seconds)).filter((n): n is number => n !== null);
  const automatic = issues.filter(issue => issue.automatic_recovery_expected === true);
  const missing = listOf<string>(data, "unavailable");
  const backups = knownCount(inventory?.backup_files);
  const dead = knownCount(delivery?.dead_letter);
  const backup = !requested ? "尚未扫描" : error ? "读取失败" : loading ? "读取中" :
    backups === null ? "库存未知" : backups ? "已发现 " + backups + " 份" : "未发现备份";
  const scheduler = maintenance?.monitor_scheduler_loaded;
  const exit = maintenance?.monitor_scheduler_last_exit_code;
  const scanComplete = Array.isArray(quality?.issues) && Array.isArray(quality?.account_snapshots);
  return <Card kicker="本机状态" title="系统健康中心">
    {missing.length > 0 && <ErrorNote role="alert">暂不可用 · {missing.map(key => missingLabels[key] ?? "本地状态").join("、")}</ErrorNote>}
    <DescriptionList columns={3} items={[
      { label: "应用与构建", value: String(identity?.application_version ?? "未知"),
        detail: versionStatus(identity) + " · " + String(identity?.next_build_id ?? "构建未知") },
      { label: "数据库", value: identity?.schema_compatible === true ? "迁移版本匹配" : identity?.schema_compatible === false ? "迁移版本不匹配" : "迁移版本未知",
        detail: listOf<string>(identity, "schema_actual_heads").join(" · ") || "未取得迁移头" },
      { label: "备份库存", value: backup, detail: !loading && !error && backups ? "最近 " + formatDate(inventory?.latest_backup_at) : "可在下方按需读取，库存不证明可恢复" },
      { label: "监控调度", value: scheduler === true ? "已加载" : scheduler === false ? "未加载" : "加载状态未知",
        detail: "上次退出码 " + (exit ?? "未知") + " · 盘后同步 " + displayCode(sync?.run_status, "未知") },
      { label: "账户数据时效", value: ages.length ? "最旧快照 " + Math.floor(Math.max(...ages) / 60) + " 分钟前" : "无可核实快照",
        detail: "已核实时间 " + ages.length + " / " + (Array.isArray(quality?.account_snapshots) ? accounts.length : "未知") },
      { label: "异常与恢复", value: scanComplete ? issues.length + " 项数据问题" : "覆盖未知",
        detail: "预计自动恢复 " + (scanComplete ? automatic.length : "未知") + " 项 · 投递失败待处理 " + (dead ?? "未知") + " 条" },
    ]} />
    {issues.length > 0 && <Disclosure title="查看异常和恢复依据" variant="compact">
      {issues.map((issue, i) => <p key={i}>
        {displayCode(issue.scope)} · {displayCode(issue.code)} · {issue.automatic_recovery_expected === true ? "预计自动恢复，仍需后续回执" : "需要核对"}
        {issue.recommended_action_code ? " · " + String(issue.recommended_action_code) : ""}
        {issue.observed_at ? " · " + formatDate(issue.observed_at) : ""}
      </p>)}
    </Disclosure>}
    <p>依据本地检查和已保存的回执。外部服务连通性、备份恢复结果与下次任务是否成功需单独验证。</p>
  </Card>;
}

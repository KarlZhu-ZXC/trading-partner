import { useState } from "react";
import { ActionGroup, Badge, Button, Card, Disclosure, Empty, ErrorNote, LinkButton, Table, displayJson, formatDate } from "../components/ui";
import styles from "./notification-queue.module.css";
import { displayCode } from "../lib/display-code";
import { asObject } from "../lib/coerce";

type Dict = Record<string, unknown>;
const filters = [
  ["ALL", "全部"], ["PENDING", "待处理"], ["DEAD_LETTER", "投递失败"],
  ["EXPIRED", "已过期"], ["DELIVERED", "已送达"],
] as const;

function count(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : "未知";
}

export function deliveryAvailability(status?: Dict) {
  if (status?.enabled === false) return { available: false, label: "发送已关闭", hint: "待处理通知会保留在队列中。重新启用后，仍在有效期内的通知可能发出。" };
  if (status?.configured === false) return { available: false, label: "配置不完整", hint: "请核对 Telegram 配置，刷新后再检查发送状态。" };
  if (status?.enabled !== true || status.configured !== true) return { available: false, label: "发送状态未知", hint: "请刷新系统状态，确认发送开关和 Telegram 配置。" };
  return { available: true, label: "发送已启用", hint: "测试会发送一条真实消息。处理队列只尝试投递已到发送时间且未过期的通知。" };
}

export function NotificationOverview({ status }: { status?: Dict }) {
  const { available, label } = deliveryAvailability(status);
  return <Card className="span-3" kicker="通知发送队列" title="Telegram 通知">
    <div className={`operation-hero compact ${styles.overview}`}>
      <Badge value={label} tone={!available || Number(status?.dead_letter) > 0 ? "warn" : "neutral"} />
      <strong>{count(status?.pending)} 条待处理</strong>
      <span>{status?.configured === true ? "已配置" : status?.configured === false ? "未配置" : "配置未知"} · 最近送达 {status?.last_delivered_at ? formatDate(status.last_delivered_at) : "暂无记录"}</span>
      <span>{count(status?.delivered)} 已送达 · {count(status?.dead_letter)} 失败 · {count(status?.expired)} 过期</span>
    </div>
    {status?.enabled === false && Number(status.pending) > 0 &&
      <p className="card-note">关闭期间不会投递。重新启用后，未过期的通知仍可能发出。</p>}
    <LinkButton size="sm" href="#notification-queue">查看投递明细</LinkButton>
  </Card>;
}

function DeliveryStatus({ entry }: { entry: Dict }) {
  if (entry.status !== "PENDING") return <Badge value={String(entry.status ?? "UNKNOWN")} />;
  const state = entry.delivery_state;
  const expired = state === "AWAITING_EXPIRY" || state === "EXPIRES_BEFORE_ATTEMPT";
  return <>
    <Badge value="PENDING" display={displayCode(state, "待处理，时间未核实")} tone={expired ? "warn" : "neutral"} />
    {!expired && <small>最早尝试 {formatDate(entry.next_attempt_at)}</small>}
    <small>有效至 {formatDate(entry.effective_expires_at ?? entry.expires_at)}</small>
  </>;
}

export function NotificationQueue({ entries, status }: { entries: Dict[] | null; status?: Dict }) {
  const [showIds, setShowIds] = useState(false);
  const [filter, setFilter] = useState("ALL");
  const visible = entries?.filter(item => filter === "ALL" || item.status === filter) ?? [];
  const inView = entries?.filter(item => item.status === "PENDING").length ?? 0;
  return <Card id="notification-queue" className="span-12" kicker="最近 50 条记录" title="通知投递明细"
    action={entries?.length ? <Button size="sm" aria-pressed={showIds} onClick={() => setShowIds(value => !value)}>{showIds ? "隐藏编号" : "显示编号"}</Button> : null}>
    {!entries ? <ErrorNote role="alert">无法读取投递明细，请刷新后重试。</ErrorNote> : <>
      <p className="card-note">筛选仅影响下方记录。已到投递时间的通知仍需核对送达回执。
        {entries[0]?.checked_at != null && <> 核对时间 {formatDate(entries[0].checked_at)}。</>}
      </p>
      {typeof status?.pending === "number" && status.pending > inView &&
        <p role="status">队列共 {status.pending} 条待处理，本页仅包含其中 {inView} 条。</p>}
      <ActionGroup className={styles.filters}>{filters.map(([key, name]) =>
        <Button key={key} size="sm" aria-pressed={filter === key} onClick={() => setFilter(key)}>
          {name} {key === "ALL" ? entries.length : entries.filter(item => item.status === key).length}
        </Button>)}</ActionGroup>
      {!visible.length ? <Empty>最近的记录中没有符合条件的通知。</Empty> :
        <div className={styles.table}><Table aria-label="通知投递记录">
          <thead><tr><th>通知与来源</th><th>投递状态</th><th>尝试与回执</th></tr></thead>
          <tbody>{visible.map(entry => <tr key={String(entry.notification_id)}>
            <td><strong>{String(entry.title)}</strong><small>{displayCode(entry.source_type)} · 创建于 {formatDate(entry.created_at)}</small>
              {showIds && <><small>通知编号 {String(entry.notification_id)}</small><small>来源编号 {String(entry.source_id)}</small></>}
            </td>
            <td><DeliveryStatus entry={entry} /></td>
            <td>{typeof entry.attempt_count === "number" ? `已尝试 ${count(entry.attempt_count)} 次` : "尝试次数未知"}
              {entry.delivered_at ? <small>送达于 {formatDate(entry.delivered_at)}</small> :
                entry.last_attempt_at ? <small>上次尝试 {formatDate(entry.last_attempt_at)}</small> : null}
              {entry.last_error_code ? <small title={String(entry.last_error_code)}>错误 · {displayCode(entry.last_error_code)}</small> : null}
            </td>
          </tr>)}</tbody>
        </Table></div>}
    </>}
  </Card>;
}

export function ActionReceipt({ value }: { value: unknown }) {
  const { action, result } = asObject(value);
  const receipt = asObject(result);
  let summary: string | undefined;
  if (action === "notification_flush") {
    switch (receipt.disposition) {
      case "DISABLED": summary = "通知发送未启用，本次未处理队列。"; break;
      case "NO_PENDING": summary = "当前没有到达投递时间的通知。"; break;
      case "ATTEMPTED":
        summary = `本批次已送达 ${count(receipt.delivered)} 条，安排重试 ${count(receipt.retry_scheduled)} 条，投递失败 ${count(receipt.dead_lettered)} 条，过期 ${count(receipt.expired)} 条。`;
    }
  } else if (action === "notification_test") {
    summary = receipt.delivered === true ? "测试消息已送达。" : "未确认测试消息送达，请查看回执。";
  }
  const raw = <pre>{displayJson(value)}</pre>;
  return summary ? <><p role="status">{summary}</p><Disclosure title="查看原始回执" variant="code">{raw}</Disclosure></> : raw;
}

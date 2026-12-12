"use client";

import { useMemo, useState } from "react";
import { showInstrument } from "../lib/saved-workspace";
import { holdingWeight } from "../lib/portfolio-holdings";
import { compareDecimals } from "../lib/note-position-preview";
import { ActionGroup, Button, Disclosure, Empty, formatDecimal, shortId } from "../components/ui";
import styles from "../styles/allocation.module.css";

type Row = Record<string, unknown>;

export function HoldingAllocation({ account, positions }: { account: Row; positions: Row[] }) {
  const [expanded, setExpanded] = useState(false);
  const [all, setAll] = useState(false);
  const [segment, setSegment] = useState("全部");
  const weighted = useMemo(() => expanded ? positions.map(p => ({
    id: String(p.instrument_id), weight: holdingWeight(account, p),
    group: String(p.instrument_id).startsWith("equity:") ? "股票" :
      String(p.instrument_id).startsWith("etf:") ? "ETF" : "其他",
  })).sort((a, b) => a.weight == null ? b.weight == null ? 0 : 1 :
    b.weight == null ? -1 : (compareDecimals(b.weight, a.weight) ?? 0)) : [], [positions, account, expanded]);
  const filtered = segment === "全部" ? weighted : weighted.filter(r => r.group === segment);
  if (!positions.length) return null;
  return <Disclosure variant="compact" title="查看持仓集中度" onToggle={setExpanded}>
    {expanded && <div className={styles.root}>
      <ActionGroup>
        {["全部", ...new Set(weighted.map(p => p.group))].map(filter => <Button key={filter} size="sm"
          aria-pressed={segment === filter} onClick={() => { setSegment(filter); setAll(false); }}>{filter}</Button>)}
      </ActionGroup>
      <p>绝对市值 ÷ 本账户净资产 · {String(account.base_currency ?? "本币未知")}。图条以 100% 为满格，超出部分以数字为准。未计挂单或基金穿透。</p>
      {filtered.some(r => r.weight === null) && <p role="status">部分持仓的估值、时间、币种或净资产无法核对，保留未知。</p>}
      {!filtered.length && <Empty>当前筛选没有匹配的持仓。</Empty>}
      {filtered.slice(0, all ? undefined : 8).map(row => <div key={row.id} className={styles.line}>
        <Button wrap size="sm" title={row.id} onClick={() => showInstrument(row.id)}>{shortId(row.id)}</Button>
        {row.weight === null ? <span>—</span> : <span className={styles.track} aria-hidden="true">
          <span style={{ width: Math.min(100, Number(row.weight)) + "%" }} />
        </span>}
        <strong>{row.weight === null ? "未知" : formatDecimal(row.weight) + "%"}</strong>
      </div>)}
      {filtered.length > 8 && <Button onClick={() => setAll(v => !v)}>{all ? "收起持仓" : "查看全部 " + filtered.length + " 项"}</Button>}
    </div>}
  </Disclosure>;
}

"use client";

import { displayCode } from "../lib/display-code";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { getJson, postApi, useApi } from "../lib/api";
import { historicalTime } from "../lib/historical-trade-plan";
import { useJournalDraftGuard } from "../lib/journal-draft-guard";
import { matchesProjectedTransfers, matchesSleeveVersion, parseSleeveRecovery, SLEEVE_LABELS, SLEEVE_RECOVERY_KEY, sleeveAllocationDigest, sleeveDraftIdentity,
  type Sleeve, type SleeveChoice, type SleevePreview, type SleeveProjection, type SleeveRead, type SleeveScope,
  type SleeveReceipt, type SleeveRecovery, type SleeveSave, type SleeveSource, type SleeveTransfer, type SleeveVersion } from "../lib/position-sleeves";
import { useScopedRead } from "../portfolio/saved-account-scenarios";
import styles from "../styles/portfolio-budget.module.css";
import { useAccountLabel } from "./account-aliases";
import { ActionGroup, Button, Card, DescriptionList, Disclosure, Empty, ErrorNote, FormActions,
  FormField, Input, Select, Table, Textarea, formatDate, formatDecimal } from "./ui";

const WARNINGS: Record<string, string> = {
  OPENING_BASIS_IS_AGGREGATE_LOT: "开仓成本使用一个已验证的汇总仓单。之前的单个仓单订单不可用。",
  OPENING_OR_ACTIVITY_COVERAGE_UNVERIFIED: "开仓或活动覆盖范围需验证。资金归属未知。",
  ENDING_POSITION_MISMATCH: "重建的持股与保存的仓位存在差异。请检查遗漏的活动或新开的持股。",
  OPENING_LOTS_MISSING: "卖出数量超过可用的已记录开仓数量。",
  FILL_ORDER_UNVERIFIED: "成交记录共享时间戳，且其订单影响此 LIFO 分配。",
  UNSUPPORTED_POSITION_EVENT: "持仓变更需在保存前进行来源核对。",
};
const amount = (value: string | null) => value === null ? "未知" : formatDecimal(value);

function sameSleeveScope(left: SleeveScope, right: SleeveScope): boolean {
  return (["provider", "environment", "account_ref", "instrument_id", "currency"] as const)
    .every(key => left[key] === right[key]);
}

type SourceItemScope = {
  snapshot_id: string; instrument_id: string; scope_hash: string; fingerprint: string;
  source_id: string; role: "buy" | "sell" | "checkpoint";
};
type SourceItem = SourceItemScope & { execution_effect: false; facts: {
  occurred_at?: string; effective_at?: string; quantity: string | null; price?: string | null;
  fees?: string | null; total_cost_basis?: string; currency: string; source_type: string;
  source_ref?: string; mapping_version?: string;
  checkpoint_id?: string; provider_transaction_id?: string; side?: string;
  provider: string; account_ref: string; instrument_id: string;
} };

function SleeveSourceItem({ source, identity, sale = false }: {
  source: SleeveSource; identity: string; sale?: boolean;
}) {
  const role = sale ? "sell" : identity === source.checkpoint_id ? "checkpoint" : "buy";
  const scope: SourceItemScope = {
    snapshot_id: source.snapshot_id, instrument_id: source.scope.instrument_id,
    scope_hash: source.scope_hash, fingerprint: source.fingerprint, source_id: identity, role,
  };
  const { clear, run, result, busy, error } = useScopedRead<SourceItem, SourceItemScope>(
    "/api/portfolio/sleeves/source-item", (data, input) =>
      Object.entries(input).every(([key, value]) => data[key as keyof SourceItemScope] === value)
      && data.facts?.currency === source.scope.currency && data.facts.provider === source.scope.provider
      && data.facts.account_ref === source.scope.account_ref && data.facts.instrument_id === input.instrument_id
      && (input.role === "checkpoint" ? data.facts.checkpoint_id === input.source_id
        : data.facts.provider_transaction_id === input.source_id && data.facts.side === input.role),
  );
  const facts = result?.facts;
  return <Disclosure title={identity} variant="compact" onToggle={open => {
    if (open) void run(scope); else clear();
  }}>
    {busy && <p role="status">正在读取记录的源数据…</p>}
    {error && <><ErrorNote>该子仓版本的来源无法验证。</ErrorNote>
      <Button onClick={() => { void run(scope); }}>重试 源数据读取</Button></>}
    {facts && <DescriptionList columns={2} items={[
      { label: "记录源", value: role === "checkpoint" ? "开仓基准检查点" : role === "buy" ? "买入成交" : "卖出成交" },
      { label: "来源时间", value: facts.occurred_at ?? facts.effective_at },
      { label: "股数", value: facts.quantity ?? "未知" },
      ...(role === "checkpoint" ? [
        { label: "总成本基础", value: `${facts.total_cost_basis} ${facts.currency}` },
        { label: "来源引用", value: facts.source_ref },
      ] : [
        { label: "成交价", value: facts.price == null ? "未知" : `${facts.price} ${facts.currency}` },
        { label: "费用", value: facts.fees == null ? "未知" : `${facts.fees} ${facts.currency}` },
      ]),
      { label: "账目来源", value: [facts.source_type, facts.mapping_version].filter(Boolean).join(" · ") },
    ]} />}
  </Disclosure>;
}

function LedgerTable({ headers, rows }: { headers: string[]; rows: ReactNode[][] }) {
  return <div className="table-wrap" tabIndex={0} role="region" aria-label={headers.join(" · ")}><Table><thead><tr>{headers.map(header => <th key={header} scope="col">{header}</th>)}</tr></thead>
    <tbody>{rows.map((row, index) => <tr key={index}>{row.map((cell, column) => <td key={column}>{cell}</td>)}</tr>)}</tbody></Table></div>;
}

function ProjectionWarnings({ projection }: { projection: SleeveProjection }) {
  const gap = projection.fill_order_gap;
  const event = projection.first_unsupported_event;
  return <>
    {projection.warning_codes.map(code => <p key={code}>{WARNINGS[code] ?? code}</p>)}
    {gap && <DescriptionList items={[
      { label: "未核实的成交订单", value: gap.at },
      ...(gap.purchase_at ? [{ label: "购买时间戳", value: gap.purchase_at }] : []),
    ]} />}
    {event && <Disclosure title="需验证的首个持仓活动" variant="compact">
      <DescriptionList columns={2} items={[
        { label: "活动 ID", value: event.activity_id },
        { label: "活动类型", value: event.kind.replaceAll("_", " ") },
        { label: "记录时间", value: event.occurred_at },
        { label: "记录的标的", value: event.instrument_id ?? "未知" },
        { label: "报告股数", value: amount(event.quantity) },
      ]} />
    </Disclosure>}
  </>;
}

function Projection({ value, source, showWarnings = true }: {
  value: SleeveProjection; source: SleeveSource; showWarnings?: boolean;
}) {
  const { currency } = source.scope;
  const [showSales, setShowSales] = useState(false);
  const sourceItem = (identity: string, sale = false) => <SleeveSourceItem
    key={`${source.fingerprint}:${identity}:${sale}`} source={source} identity={identity} sale={sale} />;
  return <>
    <p>{value.reconciled ? "持股与保存持仓一致。" : "持仓需先核对才能保存。"} 成本基础遵循 LIFO 原则 {currency}.</p>
    {showWarnings && <ProjectionWarnings projection={value} />}
    <LedgerTable headers={["子仓", "股数", `账本成本（${currency})`, "扣费前已实现盈亏", "扣费后已实现盈亏"]}
      rows={value.sleeves.map(row => [SLEEVE_LABELS[row.sleeve], amount(row.quantity), amount(row.cost_basis), amount(row.realized_pnl_before_fees), amount(row.realized_pnl_after_fees)])} />
    <Disclosure title="原始批次及划转成本" variant="compact">
      <LedgerTable headers={["原始批次", "子仓", "股数", `账本成本（${currency})`]} rows={value.open_lots.map(lot => [sourceItem(lot.lot_source_id), SLEEVE_LABELS[lot.sleeve], amount(lot.quantity), amount(lot.cost_basis)])} />
      {value.transfers.map((move, index) => <div key={index}>
        <p>{formatDate(move.effective_at)} · {SLEEVE_LABELS[move.from_sleeve]} → {SLEEVE_LABELS[move.to_sleeve]} · {move.quantity} 股数</p>
        <LedgerTable headers={["原始批次", "移转股数", `持有成本（${currency})`]} rows={move.pieces.map(piece => [sourceItem(piece.lot_source_id), amount(piece.quantity), amount(piece.cost_basis)])} />
      </div>)}
    </Disclosure>
    {Boolean(value.sale_batches?.length) && <Disclosure title="被销售消耗的交易量" variant="compact" onToggle={setShowSales}>
      {showSales && value.sale_batches?.map(batch => <div key={batch.occurred_at}>
        <p>{batch.occurred_at}{batch.sale_source_ids.length > 1 && " · 同时成交合并显示"}</p>
        {batch.sale_source_ids.map(identity => sourceItem(identity, true))}
        {batch.pieces.length > 0 ? <LedgerTable headers={["原始批次", "子仓", "卖出股数", `消耗账本成本（${currency})`]}
          rows={batch.pieces.map(piece => [sourceItem(piece.lot_source_id), SLEEVE_LABELS[piece.sleeve], amount(piece.quantity), amount(piece.cost_basis ?? null)])} />
          : <Empty>无法匹配任何已记录的合约单位。</Empty>}
        {!!batch.realized_by_sleeve?.length && <LedgerTable
          headers={["子仓", `扣费前卖出盈亏（${currency}）`, `扣费后卖出盈亏（${currency}）`]}
          rows={batch.realized_by_sleeve.map(row => [SLEEVE_LABELS[row.sleeve], amount(row.realized_pnl_before_fees), amount(row.realized_pnl_after_fees)])} />}
      </div>)}
    </Disclosure>}
  </>;
}

function SleeveHistory({ scope }: { scope: string }) {
  const [opened, setOpened] = useState(false);
  const [{ offset, cutoff }, setPage] = useState({ offset: 0, cutoff: "" });
  type HistoryPage = { scope_hash: string; offset: number; as_of: string; items: SleeveVersion[]; has_more: boolean };
  const route = `/api/portfolio/sleeves/${scope}/versions?offset=${offset}` + (cutoff ? `&as_of=${encodeURIComponent(cutoff)}` : "");
  const read = useApi<{ data: HistoryPage }>(route, { enabled: opened });
  const [last, setLast] = useState<HistoryPage | null>(null);
  const data = read.data?.data;
  const asOf = historicalTime(data?.as_of);
  const exact = read.dataRoute === route && data?.scope_hash === scope && data.offset === offset
    && asOf !== null && (!cutoff || asOf === historicalTime(cutoff)) && Array.isArray(data.items);
  useEffect(() => { if (exact && data) setLast(data); }, [exact, data]);
  const visible = exact ? data : last;
  const canPage = exact && !read.loading && !read.error;
  return <Disclosure title="已保存子仓版本" variant="compact" onToggle={setOpened}>
    {opened && <>
      {read.loading && <p role="status">阅读已保存的版本…</p>}
      {(read.error || (!read.loading && !exact)) && <><ErrorNote>该页面的保存版本无法验证。</ErrorNote><Button onClick={read.refresh}>重试子仓历史</Button></>}
      {visible?.items.map(version => <Disclosure key={version.version_id} title={`${formatDate(version.created_at)} · ${version.version_id}`} variant="compact">
        <DescriptionList items={[
          { label: "源快照", value: version.document.source.snapshot_id },
          { label: "来源时间", value: formatDate(version.document.source.as_of) },
          { label: "前驱", value: version.document.expected_version_id ?? "首个版本" },
          { label: "复核原因", value: version.document.authorization_note },
          { label: "成本政策", value: "LIFO · recorded_lifo_sleeves_v1" },
        ]} />
        <Projection value={version.document.projection} source={version.document.source} />
      </Disclosure>)}
      {exact && visible?.items.length === 0 && <Empty>无保存的子仓版本。</Empty>}
      <ActionGroup>
        <Button disabled={read.loading || offset === 0} onClick={() => setPage({ offset: Math.max(0, offset - 100), cutoff })}>历史版本</Button>
        <Button disabled={!canPage || !data?.has_more} onClick={() => {
          if (data) setPage({ offset: offset + 100, cutoff: cutoff || data.as_of });
        }}>更多版本</Button>
        <Button disabled={read.loading} onClick={() => {
          if (cutoff || offset) setPage({ offset: 0, cutoff: "" }); else read.refresh();
        }}>刷新子仓历史</Button>
      </ActionGroup>
    </>}
  </Disclosure>;
}

export function PositionSleeves({ active }: { active: boolean }) {
  const accountLabel = useAccountLabel();
  const [activated, setActivated] = useState(false);
  useEffect(() => { if (active) setActivated(true); }, [active]);
  const [cutoff, setCutoff] = useState(""), [through, setThrough] = useState("");
  const contextRoute = "/api/portfolio/sleeves/context" + (through ? `?through=${encodeURIComponent(through)}` : "");
  const context = useApi<{ data: { items: SleeveChoice[]; unavailable_count: number } }>(contextRoute, { enabled: activated });
  const [selection, setSelection] = useState("");
  const [read, setRead] = useState<(Omit<SleeveRead, "source_projection"> & {
    source_projection: SleeveProjection | null;
  }) | null>(null);
  const [transfers, setTransfers] = useState<SleeveTransfer[]>([]);
  const [opening, setOpening] = useState(false);
  const [baseline, setBaseline] = useState(sleeveDraftIdentity([], false));
  const [from, setFrom] = useState<Sleeve>("UNASSIGNED"), [to, setTo] = useState<Sleeve>("TACTICAL");
  const [quantity, setQuantity] = useState(""), [effective, setEffective] = useState("");
  const [preview, setPreview] = useState<SleevePreview | null>(null);
  const [reason, setReason] = useState(""), [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<SleeveVersion | null>(null);
  const [recovery, setRecovery] = useState<SleeveRecovery | null>(null);
  const [receipt, setReceipt] = useState<SleeveReceipt | null>(null);
  const pending = useRef<SleeveSave | null>(null);
  const generation = useRef(0);
  useEffect(() => {
    try { setRecovery(parseSleeveRecovery(sessionStorage.getItem(SLEEVE_RECOVERY_KEY))); } catch { /* In-memory recovery remains available. */ }
    return () => { generation.current += 1; };
  }, []);
  const pendingTransfer = Boolean(quantity || effective);
  const dirty = sleeveDraftIdentity(transfers, opening) !== baseline || pendingTransfer || Boolean(reason);
  useJournalDraftGuard(dirty || Boolean(recovery), Boolean(recovery), "position sleeve draft");
  const locked = busy || Boolean(recovery);
  const priorSourceTime = historicalTime(read?.latest_version?.document.source.as_of);
  const selectedSourceTime = historicalTime(read?.source.as_of);
  const historicalSource = priorSourceTime !== null && selectedSourceTime !== null
    && selectedSourceTime < priorSourceTime;
  const canEdit = !locked && !historicalSource;
  const catalog = context.dataRoute === contextRoute ? context.data?.data : null;
  const available = catalog?.items ?? [];
  const choices = read && !available.some(item => item.snapshot_id === read.source.snapshot_id && item.scope_hash === read.source.scope_hash)
    ? [read.source, ...available] : available;
  const choice = choices.find(item => `${item.snapshot_id}|${item.scope_hash}` === selection);
  function reloadChoices() {
    if (cutoff !== through) setThrough(cutoff);
    else context.refresh();
  }
  function invalidate() { setPreview(null); setConfirmed(false); setSaved(null); setError(null); }
  function applyVersion(version: SleeveVersion) {
    const document = version.document;
    setSelection(`${document.source.snapshot_id}|${document.scope_hash}`);
    setRead({ source: document.source, latest_version: version, source_projection: null });
    setTransfers(document.transfers); setOpening(document.opening_position_zero);
    setBaseline(sleeveDraftIdentity(document.transfers, document.opening_position_zero));
    setSaved(version); setQuantity(""); setEffective(""); setPreview(null); setReason(""); setConfirmed(false);
    pending.current = null; setRecovery(null); setReceipt(null); setError(null);
    try { sessionStorage.removeItem(SLEEVE_RECOVERY_KEY); } catch { /* Receipt is already displayed. */ }
  }
  async function loadSource() {
    if (!choice || locked) return;
    const version = ++generation.current;
    setBusy(true); setError(null);
    try {
      const response = await postApi<{ data: SleeveRead }>("/api/portfolio/sleeves/read", { snapshot_id: choice.snapshot_id, instrument_id: choice.scope.instrument_id });
      if (version !== generation.current) return;
      const current = response.data.latest_version?.document;
      const source = response.data.source;
      if (source.scope_hash !== choice.scope_hash || source.snapshot_id !== choice.snapshot_id
        || !sameSleeveScope(source.scope, choice.scope)
        || (current && (current.scope_hash !== choice.scope_hash
          || current.source.scope_hash !== choice.scope_hash
          || !sameSleeveScope(current.source.scope, choice.scope)))) throw new Error("source mismatch");
      const samePredecessor = read && read.latest_version?.version_id === response.data.latest_version?.version_id;
      const previousOpening = dirty && samePredecessor ? read.source : current?.source;
      const openingUnchanged = previousOpening?.checkpoint_id === response.data.source.checkpoint_id
        && historicalTime(previousOpening?.source_start) !== null
        && historicalTime(previousOpening?.source_start) === historicalTime(response.data.source.source_start);
      if (dirty && samePredecessor) {
        setRead(response.data);
        if (!openingUnchanged) {
          setOpening(false);
          setBaseline(sleeveDraftIdentity(current?.transfers ?? [], false));
        }
        invalidate();
        return;
      }
      if (dirty && !window.confirm("有一个更新的子仓版本可用。阅读并弃用当前的子仓草稿吗？")) return;
      const savedOpening = openingUnchanged && (current?.opening_position_zero ?? false);
      setRead(response.data); setTransfers(current?.transfers ?? []); setOpening(savedOpening);
      setBaseline(sleeveDraftIdentity(current?.transfers ?? [], savedOpening));
      setQuantity(""); setEffective(""); setReason(""); invalidate();
    } catch { if (version === generation.current) setError("无法读取已保存的源数据。当前草稿已保留。"); }
    finally { if (version === generation.current) setBusy(false); }
  }
  function addTransfer() {
    if (!read || !canEdit) return;
    if (from === to || !/^\d+(?:\.\d+)?$/.test(quantity.trim()) || !/[1-9]/.test(quantity)) {
      setError("请选择不同的子仓并输入正的份额数量。"); return;
    }
    const at = effective ? new Date(`${effective}Z`).toISOString() : read.source.as_of;
    setTransfers(old => [...old, { from_sleeve: from, to_sleeve: to, quantity: quantity.trim(), effective_at: at }]);
    setQuantity(""); setEffective(""); invalidate();
  }
  function updatePendingTransfer(setValue: (value: string) => void, value: string) {
    setValue(value);
    setConfirmed(false);
  }
  async function calculate() {
    if (!read || !canEdit || pendingTransfer) return;
    setBusy(true); invalidate();
    try {
      const response = await postApi<{ data: SleevePreview }>("/api/portfolio/sleeves/preview", {
        snapshot_id: read.source.snapshot_id, instrument_id: read.source.scope.instrument_id,
        source_fingerprint: read.source.fingerprint,
        transfers, opening_position_zero: opening, expected_version_id: read.latest_version?.version_id ?? null,
      });
      if (response.data.source.scope_hash !== read.source.scope_hash || response.data.source.snapshot_id !== read.source.snapshot_id
        || !sameSleeveScope(response.data.source.scope, read.source.scope)) throw new Error("preview mismatch");
      if (response.data.source.fingerprint !== read.source.fingerprint) {
        setError("已保存的活动发生变更。请重新阅读已保存的位置来源，并在预览前进行复核。");
        return;
      }
      if (response.data.projection.reconciled && !matchesProjectedTransfers(response.data.projection, transfers)) {
        throw new Error("preview transfer mismatch");
      }
      setPreview(response.data);
    } catch { setError("预览无法整合这些输入。请重新阅读已保存持仓来源，并检查转账日期和可用股数。草稿已保留。"); }
    finally { setBusy(false); }
  }
  async function saveExact(body: SleeveSave, marker: SleeveRecovery) {
    setBusy(true); setError(null);
    try {
      const response = await postApi<{ data: SleeveVersion }>("/api/portfolio/sleeves/versions", body);
      if (!await matchesSleeveVersion(response.data, marker)) throw new Error("receipt mismatch");
      applyVersion(response.data);
    } catch { setError("保存结果尚未确认。请在重试前检查精确回执。"); }
    finally { setBusy(false); }
  }
  async function save() {
    if (!read || !preview?.projection.reconciled || !confirmed || !reason.trim() || !canEdit || pendingTransfer) return;
    setBusy(true); setError(null);
    try {
      const body: SleeveSave = { preview_token: preview.preview_token, slot_key: preview.slot_key,
        request_id: `console-sleeve-${crypto.randomUUID()}`, confirmed: true, authorization_note: reason.trim() };
      const allocation_digest = await sleeveAllocationDigest(preview.source, read.latest_version?.version_id ?? null, opening, transfers);
      const marker = { slot_key: body.slot_key, request_id: body.request_id,
        source_fingerprint: preview.source.fingerprint, allocation_digest };
      pending.current = body; setRecovery(marker); setReceipt(null);
      try { sessionStorage.setItem(SLEEVE_RECOVERY_KEY, JSON.stringify(marker)); } catch { /* Exact retry remains available in this page. */ }
      await saveExact(body, marker);
    } catch { setError("分配无法准备保存，草稿已保留。"); }
    finally { setBusy(false); }
  }
  async function checkReceipt() {
    if (!recovery || busy) return;
    setBusy(true); setError(null); setReceipt(null);
    try {
      const response = await getJson(`/api/portfolio/sleeves/receipts/${recovery.slot_key.slice(7)}/${recovery.request_id}`) as { data: SleeveReceipt };
      const { status, version } = response.data;
      if (status === "RECORDED" ? !await matchesSleeveVersion(version, recovery)
        : (status !== "NOT_FOUND" && status !== "CONFLICT") || version !== null) throw new Error("receipt mismatch");
      setReceipt(response.data);
    } catch { setError("无法读取确切的子仓回执。请保留此恢复标记并重新尝试读取。"); }
    finally { setBusy(false); }
  }
  return <Card kicker="持仓责任" title="持仓子仓">
    <p>将已保存的股票和 ETF 份额分配至长期、战术或未分配类别。销售交易优先消耗最晚购入批次的持仓，遵循 LIFO 原则。内部划转沿用原始成本。每条确认保存记录一个不可变版本。</p>
    {error && <ErrorNote role="alert">{error}</ErrorNote>}
    {recovery && <Card title="子仓保存恢复">
      <p>透明请求标识符在重新加载时保持不变。请检查其回执以恢复保存版本。</p>
      {receipt && <p role="status">回执状态 · {displayCode(receipt.status)}</p>}
      <ActionGroup>
        <Button disabled={busy} onClick={() => { void checkReceipt(); }}>检查子仓回执</Button>
        {receipt?.status === "RECORDED" && receipt.version && <Button variant="primary" disabled={busy} onClick={() => applyVersion(receipt.version!)}>使用已恢复的子仓版本</Button>}
        {pending.current && receipt?.status === "NOT_FOUND" && <Button disabled={busy} onClick={() => { if (pending.current) void saveExact(pending.current, recovery); }}>重试精确子仓保存</Button>}
        {receipt && receipt.status !== "RECORDED" && <Button wrap disabled={busy} onClick={() => {
          pending.current = null; setRecovery(null); setReceipt(null); setPreview(null); setConfirmed(false);
          try { sessionStorage.removeItem(SLEEVE_RECOVERY_KEY); } catch { /* In-memory recovery cleared. */ }
        }}>清除标记并重新检查当前来源</Button>}
      </ActionGroup>
    </Card>}
    {context.error && <><ErrorNote>无法读取已保存的持仓选择。</ErrorNote><Button onClick={() => context.refresh()}>重试已保存的位置</Button></>}
    {context.loading && <p role="status">正在读取已保存的持仓…</p>}
    {!context.loading && catalog && !choices.length && <Empty>无符合条件的已保存股票或 ETF 持仓来源可用。</Empty>}
    {Boolean(catalog?.unavailable_count) && <p>部分已保存的持仓范围需要来源核对。</p>}
    <FormField label="快照截止日期（UTC）"><Input type="date" value={cutoff} disabled={locked}
      onChange={event => setCutoff(event.target.value)} /></FormField>
    <FormField label="已保存持仓" required><Select required value={selection} disabled={locked} onChange={event => {
      if (dirty && !window.confirm("是否切换位置并放弃当前子仓草稿？")) return;
      generation.current += 1; setSelection(event.target.value); setRead(null); setTransfers([]); setOpening(false);
      setBaseline(sleeveDraftIdentity([], false)); setQuantity(""); setEffective(""); setReason(""); invalidate();
    }}><option value="">选择已保存的账户和标的</option>{choices.map(item => <option key={`${item.snapshot_id}|${item.scope_hash}`} value={`${item.snapshot_id}|${item.scope_hash}`}>
      {accountLabel(item.scope)} · {item.scope.instrument_id} · {item.quantity} 股数 · {formatDate(item.as_of)}
    </option>)}</Select></FormField>
    <ActionGroup><Button disabled={locked || !choice} onClick={() => { void loadSource(); }}>{busy ? "读取中…" : "阅读已保存的持仓来源"}</Button><Button disabled={locked} onClick={reloadChoices}>重新加载已保存的持仓选择</Button></ActionGroup>
    {read && <>
      <DescriptionList items={[
        { label: "账户/标的", value: `${accountLabel(read.source.scope)} · ${read.source.scope.instrument_id}` },
        { label: "精确快照", value: read.source.snapshot_id },
        { label: "源窗口（UTC）", value: `${read.source.source_start} → ${read.source.as_of}` },
        { label: "已保存股数/货币", value: `${read.source.quantity} / ${read.source.scope.currency}` },
        ...(read.source_projection ? [{ label: "重建股数", value: amount(read.source_projection.quantity) }] : []),
        { label: "活动/覆盖范围", value: `${read.source.activity_count} 条记录 · ${read.source.coverage_complete ? "记录窗口已完整" : "覆盖范围需要验证"}` },
        { label: "开仓基准检查点", value: read.source.checkpoint_id ?? "零初始持仓需进行所有者验证" },
        { label: "当前版本", value: read.latest_version?.version_id ?? "首个版本" },
        { label: "成本政策", value: "LIFO · recorded_lifo_sleeves_v1" },
      ]} />
      {read.first_coverage_gap && <DescriptionList items={[
        { label: "首次活动覆盖缺口", value: `${read.first_coverage_gap.start} → ${read.first_coverage_gap.end}` },
      ]} />}
      {read.source.snapshot_warnings.map(code => <p key={code}>{code}</p>)}
      {read.latest_version && <Disclosure title="当前已保存的分配" variant="compact"><p>保存的源时间 · {formatDate(read.latest_version.document.source.as_of)}</p><Projection value={read.latest_version.document.projection} source={read.latest_version.document.source} /></Disclosure>}
      {read.source_projection && <>
        <ProjectionWarnings projection={read.source_projection} />
        <Disclosure title="转账前已记录的交易手数" variant="compact">
          <Projection value={read.source_projection} source={read.source} showWarnings={false} />
        </Disclosure>
      </>}
      {historicalSource && <p role="status">此快照早于当前保存的子仓版本。要继续分配，请阅读该版本源时间点或之后的快照。</p>}
      {!historicalSource && !read.source.checkpoint_id && <FormField label="开仓前持仓复核"><Input type="checkbox" checked={opening} disabled={locked} onChange={event => { setOpening(event.target.checked); invalidate(); }} /> 我立即在该来源窗口之前核实了零股数。</FormField>}
      {!historicalSource && <>
      <Card title="在子仓间调拨股份">
        <div className={styles.fields}>
        <FormField label="来自子仓" required><Select required value={from} disabled={locked} onChange={event => setFrom(event.target.value as Sleeve)}>{Object.entries(SLEEVE_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</Select></FormField>
        <FormField label="至子仓" required><Select required value={to} disabled={locked} onChange={event => setTo(event.target.value as Sleeve)}>{Object.entries(SLEEVE_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</Select></FormField>
        <FormField label="转账股数" required><Input required inputMode="decimal" maxLength={64} value={quantity} disabled={locked} onChange={event => updatePendingTransfer(setQuantity, event.target.value)} /></FormField>
        <FormField label="有效时间（UTC）"><Input type="datetime-local" value={effective} disabled={locked} onChange={event => updatePendingTransfer(setEffective, event.target.value)} /></FormField>
        </div>
        <p>空置有效时间使用指定的源数据截止时间。该时刻的成交先于划转处理。同一时刻的划转按列出顺序执行。</p>
        <FormActions><Button disabled={locked || transfers.length >= 500} onClick={addTransfer}>添加转至草稿</Button></FormActions>
      </Card>
      {transfers.length > 0 && <LedgerTable headers={["生效时间", "起始", "截止", "股数", "草稿操作"]} rows={transfers.map((move, index) => [formatDate(move.effective_at), SLEEVE_LABELS[move.from_sleeve], SLEEVE_LABELS[move.to_sleeve], move.quantity,
        <Button key={index} variant="danger" disabled={locked} onClick={() => { setTransfers(old => old.filter((_, position) => position !== index)); invalidate(); }}>移除调拨 {index + 1}</Button>])} />}
      {pendingTransfer && <p role="status">添加转单到草稿，或先清除其份额和时间，再预览或保存。</p>}
      <FormActions><Button disabled={locked || pendingTransfer} onClick={() => { void calculate(); }}>预览 LIFO 子仓</Button></FormActions>
      {preview && <Card title="复核子仓预测">
        <Projection value={preview.projection} source={preview.source} />
        {preview.projection.reconciled && !preview.projection.basis_verified && <>
          <p role="status">仅共享分配。本版本将保存份额数量，但成本及已实现盈亏将保持未知。</p>
          {!preview.source.coverage_complete && <p>活动窗口存在覆盖缺口。</p>}
          {!preview.source.checkpoint_id && !opening && <p>未核实的开仓份额。</p>}
        </>}
        <p>预览过期 {formatDate(preview.expires_at)}.</p>
        <FormField label="保存子仓的原因" required><Textarea required maxLength={1000} value={reason} disabled={locked} onChange={event => { setReason(event.target.value); setConfirmed(false); }} /></FormField>
        <FormField label="确认此版本的子仓" required><Input type="checkbox" required checked={confirmed} disabled={locked || pendingTransfer} onChange={event => setConfirmed(event.target.checked)} /></FormField>
        <FormActions><Button variant="primary" wrap disabled={locked || pendingTransfer || !preview.projection.reconciled || !confirmed || !reason.trim()} onClick={save}>确认并保存子仓版本</Button></FormActions>
      </Card>}
      </>}
      {saved && <Card title="子仓版本已保存"><p role="status">{saved.version_id} · {formatDate(saved.created_at)}</p><Projection value={saved.document.projection} source={saved.document.source} /></Card>}
      <SleeveHistory key={`${read.source.scope_hash}:${read.latest_version?.version_id ?? "empty"}`} scope={read.source.scope_hash} />
    </>}
  </Card>;
}

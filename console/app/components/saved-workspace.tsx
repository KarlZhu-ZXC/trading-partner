"use client";

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Bookmark, Search } from "lucide-react";
import { ChartRecordLink } from "./chart-record-link";
import { WorkspaceCommands } from "./workspace-commands";
import { InstrumentTimeline } from "./instrument-timeline";
import { reveal } from "../lib/reading-focus";
import { remember, shelf } from "../lib/reading-shelf";
import { useReadingTarget } from "../lib/reading-target";
import { formatDecimal } from "../lib/financial-format";
import { postApi } from "../lib/api";
import { itemKey, sources, statusLabel, verifiedWorkspace, type Group, type Holding, type Kind, type SavedItem, type SavedResult } from "../lib/saved-workspace";
import { useAccountLabel } from "./account-aliases";
import { InvestmentProcessEntry } from "./investment-process-entry";
import { SavedSentence } from "./activity-feedback";
import { ActionGroup, Button, DescriptionList, Empty, ErrorNote, FormField, Input, LinkButton, Tag, formatDate } from "./ui";
import styles from "../styles/workspace.module.css";

type Scope = { query: string; instrument_id: string | null };
type Results = { scope: Scope; data: SavedResult };

function Position({ holding: h, choose }: { holding: Holding; choose?: (key: string) => void }) {
  const label = useAccountLabel();
  return <div className={styles.event}>
    <strong>{h.instrument_id.split(":").at(-1)} · {label(h)} · {h.environment?.toLowerCase() === "real" ? "实盘" : h.environment?.toLowerCase() === "paper" ? "模拟" : h.environment}</strong>
    <DescriptionList columns={4} items={[
      { label: "持有数量", value: (h.side === "short" ? "空头 " : "") + (h.quantity ?? "未知") },
      { label: "平均成本", value: h.average_cost == null ? "未知" : formatDecimal(h.average_cost, 6), detail: h.currency },
      { label: "持仓市值", value: h.value == null ? "未知" : formatDecimal(h.value, 6), detail: h.currency },
      { label: "占账户净资产", value: h.weight_pct == null ? "未知" : formatDecimal(h.weight_pct) + "%", detail: "按绝对市值，不含挂单" },
    ]} />
    <small>估值 {formatDate(h.as_of)} · 读取 {formatDate(h.fetched_at)} · 已见挂单 {h.observed_orders} 笔</small>
    <small title="快照标识">{h.snapshot_id}</small>
    {(h.stale || h.fetch_basis || !h.complete || h.warnings.length > 0) && <p role="status">
      {h.stale && "快照已超过 24 小时。"}{h.fetch_basis && "估值采用读取时刻。"}{!h.complete && "持仓覆盖未核实。"}{h.warnings.join(" · ")}
    </p>}
    {choose && <ActionGroup><Button onClick={() => choose(h.instrument_id)}>查看此标的</Button></ActionGroup>}
  </div>;
}

export function RecordLink({ item: r }: { item: SavedItem }) {
  if (r.kind === "decision" && r.subject_id) return <InvestmentProcessEntry viewLabel="核对原判断" anchor={{ kind: "decision", subject_id: r.subject_id, decision_id: r.ref }} />;
  if (r.kind === "note") return <InvestmentProcessEntry viewLabel="打开这版笔记" anchor={{ kind: "note", note_revision_id: r.ref }} />;
  if (r.kind === "trade" && r.account_ref && r.provider) return <InvestmentProcessEntry viewLabel="核对这笔成交" anchor={{ kind: "activity", provider: r.provider, account_ref: r.account_ref, provider_transaction_id: r.ref }} />;
  if (r.kind === "lesson" && r.has_sentence) return <SavedSentence version={r.ref} />;
  if ((r.kind === "plan" || r.kind === "subject") && r.subject_id) return <ActionGroup>
    <LinkButton href={"/research?subject_id=" + encodeURIComponent(r.subject_id) + (r.kind === "plan" ? "&section=trade-plan" : "")}>打开研究档案</LinkButton>
  </ActionGroup>;
  return null;
}

function RecordRow({ item: r, choose }: { item: SavedItem; choose?: (key: string) => void }) {
  const account = useAccountLabel();
  return <div className={styles.event}>
    <ActionGroup><strong>{r.title || r.instrument_id || sources[r.kind]}</strong>
      {r.version && <Tag>v{r.version}</Tag>}{r.status && <Tag>{statusLabel[r.status] ?? "待核实"}</Tag>}
    </ActionGroup>
    <small>{r.instrument_id} · {formatDate(r.at)}{r.source_at && " · 原始时间 " + formatDate(r.source_at)}</small>
    {r.kind === "trade" && <p>{account(r)} · {r.quantity ?? "数量未知"} × {r.price ?? "价格未知"} {r.currency} · {r.ref}</p>}
    {r.kind === "plan" && <p>参考价 {r.price ?? "未知"} {r.currency} · {r.ref} · 此版记录时的状态</p>}
    {r.valid_through && <p>有效至 {r.valid_through}</p>}
    {r.previous && <small>修订自 {r.previous}</small>}
    {choose && r.instrument_id && <ActionGroup><Button onClick={() => choose(r.instrument_id!)}>查看此标的</Button></ActionGroup>}
    <ActionGroup><RecordLink item={r} /><ChartRecordLink item={r} label="在图表中查看" /></ActionGroup>
  </div>;
}

export function SavedWorkspace({ initial, close, navigate }: {
  initial: string; close?: () => void; navigate?: (id: string) => void;
}) {
  const [input, setInput] = useState("");
  const [view, setView] = useState<Results | null>(null);
  const [previous, setPrevious] = useState<Results | null>(null);
  const [target, setTarget] = useState(initial);
  const [timeline, setTimeline] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [pinError, setPinError] = useState(false);
  const [switching, setSwitching] = useState(!initial);
  const heading = useRef<HTMLHeadingElement>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const active = useRef<AbortController | null>(null);
  const form = useRef<HTMLFormElement>(null);
  async function load(scope: Scope, more?: { kind: Kind; group: Group }) {
    active.current?.abort();
    const request = new AbortController();
    active.current = request;
    setBusy(true); setFailed(false);
    if (!more) {
      setView(null);
      setTarget(scope.instrument_id ?? "");
      setTimeline(false);
      setSwitching(!scope.instrument_id);
      setPinError(false);
    }
    try {
      const body = more ? { ...scope, kind: more.kind, offset: more.group.items.length, boundary: more.group.next } : scope;
      const { data } = await postApi<{ data: SavedResult }>("/api/workspace/read", body, { signal: request.signal });
      if (request.signal.aborted) return;
      if (!verifiedWorkspace(data, scope.instrument_id)) throw new Error();
      if (more && view) {
        const group = data.groups[more.kind];
        if (!group || group.offset !== more.group.items.length) throw new Error();
        setView({ scope, data: { ...view.data, groups: { ...view.data.groups, [more.kind]: {
          ...group, items: [...more.group.items, ...group.items],
        } } } });
      } else {
        if (scope.instrument_id) {
          remember("instruments", scope.instrument_id);
          setPinned(shelf("pinned").includes(scope.instrument_id));
        }
        setView({ scope, data });
      }
    } catch {
      if (!request.signal.aborted) setFailed(true);
    } finally { if (!request.signal.aborted) setBusy(false); }
  }
  useEffect(() => {
    if (initial) void load({ query: "", instrument_id: initial });
    return () => active.current?.abort();
  }, [initial]);
  function choose(instrument_id: string) {
    if (navigate) { navigate(instrument_id); return; }
    if (view && !view.scope.instrument_id) setPrevious(view);
    void load({ query: "", instrument_id });
  }
  function restore() {
    active.current?.abort(); setBusy(false); setFailed(false); setView(previous); setPrevious(null); setTarget(""); setSwitching(true); setTimeline(false); setInput(previous?.scope.query ?? "");
  }
  const selected = view?.scope.instrument_id;
  const data = view?.data;
  const groups = Object.entries(data?.groups ?? {}) as [Kind, Group][];
  useReadingTarget(selected, "标的工作区");
  useLayoutEffect(() => {
    if (switching) reveal(form.current?.querySelector("input"), "start");
    else reveal(heading.current);
  }, [target, switching]);

  function move(event: KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const field = form.current?.querySelector("input");
    const entries = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("[data-commands] a, [data-commands] button:not([data-clear])"));
    const current = entries.indexOf(event.target as HTMLElement);
    if (event.target !== field && current < 0) return;
    if (!entries.length || !["ArrowDown","ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    const index = current + (event.key === "ArrowDown" ? 1 : -1);
    if (index === -1 || index === entries.length) field?.focus();
    else entries[index < 0 ? entries.length - 1 : index]?.focus();
  }
  return <section id={close ? "saved-workspace" : "instrument-workspace"} className={styles.workspace} onKeyDown={move}>
    <header className={styles.heading}>
      <h2 id={close ? "workspace-anchor" : "instrument-anchor"} tabIndex={-1} ref={heading}>
        {target ? <>{target.split(":").at(-1)} <small>{[target.split(":")[1], target.startsWith("equity:") ? "股票" : target.startsWith("etf:") ? "ETF" : target.split(":")[0]].join(" · ")}</small></> : "全局搜索"}
      </h2>
      <ActionGroup>
        {previous && <Button size="sm" onClick={restore}>返回搜索结果</Button>}
        {target && !close && <LinkButton size="sm" href="/instrument">切换标的</LinkButton>}
        {target && close && <Button size="sm" data-switch-instrument="" aria-expanded={switching} onClick={() => { setSwitching(v => !v); setInput(""); }}>切换标的</Button>}
        {close && <Button size="sm" onClick={close}>收起工作区</Button>}
        {!close && <LinkButton size="sm" href="/">返回笔记</LinkButton>}
      </ActionGroup>
    </header>
    {selected && <ActionGroup>
      <Button aria-pressed={pinned} onClick={() => {
        if (remember("pinned", selected, !pinned)) { setPinned(!pinned); setPinError(false); }
        else setPinError(true);
      }}><Bookmark aria-hidden="true" fill={pinned ? "currentColor" : "none"} />{pinned ? "已设为常用" : "设为常用"}</Button>
      <LinkButton href={"/charts?instrument_id=" + encodeURIComponent(selected)}>打开价格图表</LinkButton>
      {close && <LinkButton href={"/instrument?instrument_id=" + encodeURIComponent(selected)}>独立查看</LinkButton>}
    </ActionGroup>}
    {pinError && <ErrorNote role="alert">未能修改常用标的。请检查存储权限或移除部分已有标的。</ErrorNote>}
    {switching && <>
      <form role="search" className={styles.editor} ref={form} onSubmit={event => {
        event.preventDefault();
        if (!input.trim() || input.trim().startsWith(">")) return;
        setPrevious(null); void load({ query: input.trim(), instrument_id: null });
      }}>
        <FormField label="标的、笔记或复盘关键词" required>
          <Input value={input} autoComplete="off" placeholder="搜索本地记录，或输入 > 查找命令" maxLength={256} required onChange={e => setInput(e.target.value)} />
        </FormField>
        <Button type="submit" variant="primary" disabled={busy || !input.trim() || input.trim().startsWith(">")}><Search />搜索本地记录</Button>
      </form>
      {(!data || target || input.trim().startsWith(">")) && <WorkspaceCommands input={input} choose={choose} close={close} />}
    </>}
    <div className={styles.root}>
      {busy && <p role="status">正在核对本地记录…</p>}
      {failed && <ErrorNote role="alert">记录有变化或暂不可用。 <Button size="sm" onClick={() => {
        void load(target ? { query: "", instrument_id: target } : view?.scope ?? { query: input.trim(), instrument_id: null });
      }}>重新读取</Button></ErrorNote>}
      {data && <>
        <p className={styles.hint}>本地记录 · {formatDate(data.as_of)} · 各条记录的实际关联以原文为准</p>
        {data.unavailable.length > 0 && <ErrorNote role="alert">部分来源无法核对 · {data.unavailable.map(k => sources[k as keyof typeof sources] ?? k).join("、")}</ErrorNote>}
        {data.holdings.length > 0 && <section className={styles.body}>
          <h3>持仓与集中度</h3>
          {data.holdings.map(h => <Position key={h.snapshot_id + h.instrument_id} holding={h} choose={selected ? undefined : choose} />)}
        </section>}
        {selected && !data.holdings.length && <p>没有可核对的账户快照，仓位与集中度未知。</p>}
        {!data.unavailable.length && !data.holdings.length && !groups.some(([, g]) => g.items.length) && <Empty>没有匹配的本地记录。</Empty>}
        {selected && <div className={styles.filter} role="group" aria-label="阅读方式">
          <Button aria-pressed={!timeline} onClick={() => setTimeline(false)}>分类查看</Button>
          <Button aria-pressed={timeline} onClick={() => setTimeline(true)}>时间线与判断对照</Button>
        </div>}
        {selected && timeline ? <>
          <InstrumentTimeline data={data} render={item => <RecordRow item={item} />} />
          <ActionGroup>{groups.filter(([, group]) => group.next).map(([kind, group]) =>
            <Button key={kind} disabled={busy} onClick={() => load(view!.scope, { kind, group })}>更早的{sources[kind]}</Button>)}</ActionGroup>
        </> : <div className={styles.sideBySide}>
          {groups.filter(([, g]) => g.items.length > 0).map(([kind, group]) => <div key={kind}>
            <h3>{sources[kind]}</h3>
            {group.items.map(item => <RecordRow key={itemKey(item)} item={item} choose={selected ? undefined : choose} />)}
            {group.next && <ActionGroup><Button disabled={busy} onClick={() => load(view!.scope, { kind, group })}>更多{sources[kind]}</Button></ActionGroup>}
          </div>)}
        </div>}
      </>}
    </div>
  </section>;
}

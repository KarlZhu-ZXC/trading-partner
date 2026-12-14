"use client";

import { displayCode } from "../lib/display-code";
import { useEffect, useRef, useState } from "react";
import { ActionGroup, Badge, Button, Card, DescriptionList, Empty, ErrorNote, LinkButton, SelectableRow, formatDate } from "../components/ui";
import { getJson } from "../lib/api";
import styles from "./research-changes.module.css";

type Change = {
  change_id: string; kind: string; title: string; occurred_at: string; recorded_at: string;
  instrument_id: string | null; source_id: string; source_version: string | number | null;
  old_value: unknown; new_value: unknown; relation: string; relation_detail: string;
  thesis_id: string | null; plan_id: string | null; plan_version: number | null;
  note_revision_id: string | null; monitor_id: string | null; event_id: string | null;
  agenda_item_id: string | null; warning_codes: string[];
  reviewed_impacts?: { impact_id: string; version: number; thesis_revision_id: string; assumption_id: string; stance: string; rationale: string; confirmed_at: string; confirmed_by: string; baseline_match: boolean }[];
  previous_occurred_at?: string | null; previous_source_id?: string | null; source_names?: string[];
};
type Changes = {
  subject_id: string; as_of: string;
  baseline: null | { decision_id: string; title: string; rationale?: string; external_note_revision_id?: string | null; recorded_at: string; decided_at: string;
    theses: { thesis_id: string; revision_id: string; statement: string; assumptions?: { assumption_id: string; statement: string }[]; invalidations?: { invalidation_id: string; description: string }[] }[];
    plan: { plan_id: string; version: number } | null };
  coverage: Record<string, string>; warning_codes: string[];
  total: number; offset: number; limit: number; has_more: boolean; items: Change[];
};

function updateLocation(baseline: string | null, change: string | null, offset?: number) {
  const url = new URL(window.location.href);
  if (baseline) url.searchParams.set("changes_baseline", baseline); else url.searchParams.delete("changes_baseline");
  if (change) url.searchParams.set("change_id", change); else url.searchParams.delete("change_id");
  if (offset !== undefined) {
    if (offset > 0) url.searchParams.set("changes_offset", String(offset)); else url.searchParams.delete("changes_offset");
  }
  window.history.replaceState(window.history.state, "", url);
}

function readable(value: unknown): string {
  if (value === null || value === undefined) return "暂无数据";
  if (typeof value === "string") return value;
  return JSON.stringify(value, null, 2);
}

export function ResearchChanges({ subjectId }: { subjectId: string }) {
  const [data, setData] = useState<Changes | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [impactsOnly, setImpactsOnly] = useState(false);
  const [selection, setSelection] = useState<string | null>(null);
  const [request, setRequest] = useState({ offset: 0, nonce: 0, latest: false });
  const owner = useRef(subjectId);
  const visibleSubject = useRef(subjectId);
  visibleSubject.current = subjectId;
  const baseline = useRef<string | null>(null);
  const initialized = useRef(false);
  const initialOffset = useRef(0);
  const generation = useRef(0);

  useEffect(() => {
    const changed = owner.current !== subjectId;
    owner.current = subjectId;
    if (changed) {
      baseline.current = null;
      initialOffset.current = 0;
      setSelection(null);
      updateLocation(null, null, 0);
      setData(null);
    } else if (!initialized.current) {
      const params = new URLSearchParams(window.location.search);
      baseline.current = params.get("changes_baseline");
      const value = Number(params.get("changes_offset") ?? "0");
      initialOffset.current = Number.isSafeInteger(value) && value >= 0 ? value : 0;
      setSelection(params.get("change_id"));
    }
    initialized.current = true;
    if (request.latest) baseline.current = null;
    const controller = new AbortController();
    const run = ++generation.current;
    const offset = changed ? 0 : request.nonce === 0 ? initialOffset.current : request.offset;
    const params = new URLSearchParams({ offset: String(offset), limit: "25" });
    if (baseline.current) params.set("baseline_decision_id", baseline.current);
    const requestedChange = new URLSearchParams(window.location.search).get("change_id");
    if (requestedChange && !changed && !request.latest) params.set("change_id", requestedChange);
    setLoading(true);
    setError(null);
    void getJson(`/api/research/${encodeURIComponent(subjectId)}/changes?${params}`, controller.signal)
      .then((response) => {
        if (run !== generation.current || controller.signal.aborted || visibleSubject.current !== subjectId) return;
        const next = (response as { data?: Changes }).data;
        if (!next || next.subject_id !== subjectId || !Array.isArray(next.items)) throw new Error("该研究标的的更改无法读取。");
        baseline.current = next.baseline?.decision_id ?? "none";
        setData(next);
        const currentSelection = new URLSearchParams(window.location.search).get("change_id");
        setSelection(currentSelection);
        updateLocation(baseline.current, currentSelection, next.offset);
      })
      .catch(() => { if (run === generation.current && !controller.signal.aborted && visibleSubject.current === subjectId) setError("无法读取变更。请重试以恢复覆盖范围，这并不意味着没有变更。"); })
      .finally(() => { if (run === generation.current && !controller.signal.aborted && visibleSubject.current === subjectId) setLoading(false); });
    return () => controller.abort();
  }, [subjectId, request]);

  const current = data?.subject_id === subjectId ? data : null;
  const relevant = current?.items.filter(item => item.reviewed_impacts?.some(impact => impact.baseline_match)) ?? [];
  const selected = current?.items.find((item) => item.change_id === selection);
  const incomplete = current && Object.values(current.coverage).some((status) => !["COMPLETE", "NOT_APPLICABLE"].includes(status));
  const reviewParams = new URLSearchParams({ subject_id: subjectId });
  if (selected) reviewParams.set("change_id", selected.change_id);
  if (current) reviewParams.set("changes_baseline", current.baseline?.decision_id ?? "none");
  if (current && current.offset > 0) reviewParams.set("changes_offset", String(current.offset));
  if (selected?.note_revision_id) reviewParams.set("note_revision_id", selected.note_revision_id);
  const refresh = () => setRequest({ offset: current?.offset ?? 0, nonce: request.nonce + 1, latest: false });

  return <Card id="research-changes" kicker="复核上下文" title="自复核以来的变更" action={<ActionGroup className={styles.actions}><Button disabled={loading} onClick={refresh}>刷新变更</Button><Button disabled={loading} onClick={() => { updateLocation(null, null, 0); setSelection(null); setRequest({ offset: 0, nonce: request.nonce + 1, latest: true }); }}>使用最新复核</Button></ActionGroup>}>
    {loading && <p role="status">加载变更中…</p>}
    {error && <ErrorNote>{error}</ErrorNote>}
    {current && !loading && <>
      {error && <p role="status">前次结果来自 {formatDate(current.as_of)}. 以下覆盖范围属于已保存的读取内容，尚未刷新。</p>}
      <DescriptionList columns={3} items={Object.entries(current.coverage).map(([source, status]) => ({ label: `${displayCode(source)}覆盖情况`, value: <Badge value={status} /> }))} />
      {incomplete && <p role="status">覆盖范围不完整。以下列出可用的变更，不可用的来源可能包含更多变更。刷新变更将重新尝试这些读取。</p>}
      {current.warning_codes.length > 0 && <p role="status">{current.warning_codes.map(code => displayCode(code)).join(" · ")}</p>}
      <div className={styles.columns}>
        <section aria-label="置顶复核" className={styles.baseline}>
          <h3>置顶复核</h3>
          {current.baseline ? <><strong>{current.baseline.title}</strong>{current.baseline.rationale ? <p>{current.baseline.rationale}</p> : null}{current.baseline.external_note_revision_id ? <p>已复核的观察 <code>{current.baseline.external_note_revision_id}</code></p> : null}<p>决策时间 {formatDate(current.baseline.decided_at)} · 复核已记录 {formatDate(current.baseline.recorded_at)}</p><code>{current.baseline.decision_id}</code>{current.baseline.theses.map((thesis) => <article key={thesis.revision_id}><p>{thesis.statement}</p><small>投资判断 {thesis.thesis_id} · 修订 {thesis.revision_id}</small>{(thesis.assumptions ?? []).length > 0 && <><h4>假设条件</h4><ul>{thesis.assumptions?.map((item) => <li key={item.assumption_id}>{item.statement}</li>)}</ul></>}{(thesis.invalidations ?? []).length > 0 && <><h4>无效条件</h4><ul>{thesis.invalidations?.map((item) => <li key={item.invalidation_id}>{item.description}</li>)}</ul></>}</article>)}{current.baseline.theses.length === 0 && <p>在此复核中，没有指定的投资判断修订版本。</p>}{current.baseline.plan && <p>交易计划 {current.baseline.plan.plan_id} · v{current.baseline.plan.version}</p>}</> : <Empty>尚无完成的用户复核。变更尚无复核基准。</Empty>}
        </section>
        <section aria-label="变更" className={styles.list}>
          <h3>记录的变更 · {current.total}</h3>
          <Button size="sm" aria-pressed={impactsOnly} onClick={() => {
            setImpactsOnly(!impactsOnly);
            if (!impactsOnly && !relevant.some(item => item.change_id === selection)) {
              setSelection(null); updateLocation(baseline.current, null);
            }
          }}>{impactsOnly ? "查看本页全部变化" : "仅看已核实关联原假设的变化 · " + relevant.length}</Button>
          {impactsOnly && !relevant.length && <p role="status">本页没有已核实的关联，不代表没有新证据。</p>}
          {current.items.length === 0 ? <Empty>{incomplete ? "无法从现有来源中显示任何变更。" : "本复核周期内无记录变更。"}</Empty> : (impactsOnly ? relevant : current.items).map((item) => <SelectableRow key={item.change_id} selected={selection === item.change_id} aria-pressed={selection === item.change_id} className={styles.row} onClick={() => { setSelection(item.change_id); updateLocation(baseline.current, item.change_id); }}><strong>{item.title}</strong>{item.reviewed_impacts?.some(impact => impact.baseline_match) && <small>关联原假设 · {item.reviewed_impacts.filter(impact => impact.baseline_match).map(impact => impact.stance).join(" / ")}</small>}<span>{displayCode(item.kind)} · {formatDate(item.occurred_at)}</span><small>{displayCode(item.relation)}</small></SelectableRow>)}
          <ActionGroup className={styles.actions}><Button disabled={current.offset === 0} onClick={() => { setSelection(null); updateLocation(baseline.current, null); setRequest({ offset: Math.max(0, current.offset - current.limit), nonce: request.nonce + 1, latest: false }); }}>之前变更</Button><span>{current.total === 0 ? "0" : `${current.offset + 1}–${current.offset + current.items.length}`} 共 {current.total}</span><Button disabled={!current.has_more} onClick={() => { setSelection(null); updateLocation(baseline.current, null); setRequest({ offset: current.offset + current.limit, nonce: request.nonce + 1, latest: false }); }}>下次变更</Button></ActionGroup>
        </section>
      </div>
      {selection && !selected && <p role="status">所选变更位于本页之外或本窗口中已不可用。请浏览其他页面或选择其他变更。</p>}
      {selected && <section className={styles.detail} aria-label="选定变更">
        <h3>{selected.title}</h3><p>{selected.relation_detail}</p>
        {(selected.reviewed_impacts?.length ?? 0) > 0 && <section aria-label="已复核假设链接">
          <h4>用户复核的假设链接</h4>
          <p>这些是该来源的记录性解读，而非对投资判断的自动修改。</p>
          <ul>{selected.reviewed_impacts?.map((impact) => <li key={`${impact.impact_id}:${impact.version}`}>
            <strong>{displayCode(impact.stance)}</strong><p>{impact.rationale}</p>
            <small>假设 {impact.assumption_id} · 投资判断修订 {impact.thesis_revision_id} · 确认 {formatDate(impact.confirmed_at)}</small>
            <p>{impact.baseline_match ? "符合此已复核的基准。" : current.baseline ? "目标为不同的固定投资判断修订版。" : "已固定链接，未选择已复核的决策基准。"}</p>
          </li>)}</ul>
        </section>}
        <div className={styles.columns}><div><h4>前值</h4><small>{selected.previous_occurred_at ? formatDate(selected.previous_occurred_at) : "之前事实时间不可用"} · {selected.previous_source_id ?? "原始来源不可用"}</small><pre>{readable(selected.old_value)}</pre></div><div><h4>新值</h4><small>{formatDate(selected.occurred_at)} · {(selected.source_names ?? []).join(", ") || "来源溯源信息不可用"}</small><pre>{readable(selected.new_value)}</pre></div></div>
        <DescriptionList columns={3} items={[{ label: "来源", value: `${displayCode(selected.kind)} · ${selected.source_id}${selected.source_version === null ? "" : ` · v${selected.source_version}`}` }, { label: "发生时间", value: formatDate(selected.occurred_at) }, { label: "已记录", value: formatDate(selected.recorded_at) }, { label: "标的", value: selected.instrument_id ?? "未关联" }, { label: "投资判断", value: selected.thesis_id ?? "无确切的投资判断链接" }, { label: "交易计划", value: selected.plan_id ? `${selected.plan_id} · v${selected.plan_version}` : "无确切计划链接" }]} />
        {selected.warning_codes.length > 0 && <p role="status">{selected.warning_codes.map(code => displayCode(code)).join(" · ")}</p>}
        <ActionGroup className={styles.actions}><LinkButton href={`/decision-workbench?${reviewParams}#${selected.note_revision_id ? "notes" : "overview"}`}>复核此变更</LinkButton>{selected.monitor_id && <LinkButton href={`/monitors#monitor-${encodeURIComponent(selected.monitor_id)}`}>查看监控</LinkButton>}{selected.agenda_item_id && <LinkButton href={`/agenda?agenda_item_id=${encodeURIComponent(selected.agenda_item_id)}`}>查看日历事项</LinkButton>}</ActionGroup>
        <p>“复核”将打开现有的日志工作流。选择变更不会采纳草稿或确认判断。</p>
      </section>}
      <p className="muted">已保存监控观察和状态转移，无实时服务商刷新。</p>
      <p className="muted">可追溯记录日期为 {formatDate(current.as_of)}刷新操作保持此指定的复核基准。</p>
    </>}
  </Card>;
}

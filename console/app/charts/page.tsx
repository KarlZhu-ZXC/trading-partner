"use client";

import { displayCode } from "../lib/display-code";
import { useEffect, useRef, useState } from "react";
import { ChartNoAxesCombined } from "lucide-react";
import { shelf } from "../lib/reading-shelf";
import { reveal } from "../lib/reading-focus";
import { ChartDrawingVersions, chartScopeQuery, type ChartVersionReceipt } from "../components/chart-drawing-versions";
import { canvasFingerprint, type DrawingCanvas, type UserChartDrawing } from "../lib/chart-drawings";
import { ConsoleShell } from "../components/console-shell";
import { InteractiveTechnicalChart, type InteractiveTechnicalScene } from "../components/interactive-technical-chart";
import { FormActions, Button, Card, Disclosure, ErrorNote, FieldLabel, Input, LinkButton, Select, Textarea } from "../components/ui";
import { API_BASE, postApi, useApi } from "../lib/api";
import { chartSceneMatches, stageChartResearchContext, type ChartStructure } from "../lib/chart-research-context";
import { chartWarningDisclosures, smcDisclosures, type ChartDisclosure, type TechnicalChartWarning } from "../lib/technical-disclosures";
import styles from "../styles/technical-chart.module.css";

const OPEND_BASIS = "opend_forward_adjusted_daily_close";
type ChartPeriod = "1d" | "1w" | "opend_forward_adjusted";

export default function ChartsPage() {
  const [instrument, setInstrument] = useState("");
  const [recent, setRecent] = useState<string[]>([]);
  const [replay, setReplay] = useState(false);
  const readArea = useRef<HTMLDivElement>(null);
  const handingOff = useRef(false);
  const editor = useRef<HTMLDivElement>(null);
  const [subject, setSubject] = useState("");
  const [period, setPeriod] = useState<ChartPeriod>("1d");
  const opend = period === "opend_forward_adjusted";
  const interval = opend ? "1d" : period;
  const [scene, setScene] = useState<InteractiveTechnicalScene | null>(null);
  const [preparation, setPreparation] = useState<{ id: string; expiresAt: string } | null>(null);
  const [parentId, setParentId] = useState<string | null>(null);
  const [initialDrawings, setInitialDrawings] = useState<UserChartDrawing[]>([]);
  const [initialCutoff, setInitialCutoff] = useState<string | null>(null);
  const [canvas, setCanvas] = useState<DrawingCanvas>({ drawings: [], cutoff: null, error: null });
  const [baseline, setBaseline] = useState(canvasFingerprint({ drawings: [], cutoff: null }));
  const [formDirty, setFormDirty] = useState(false);
  const dirty = formDirty || Boolean(canvas.error) || (canvasFingerprint(canvas) !== baseline && (canvas.drawings.length > 0 || JSON.parse(baseline).drawings.length > 0));
  const [sourceNotes, setSourceNotes] = useState<ChartDisclosure[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selection, setSelection] = useState<{ structure: ChartStructure; cutoff: string | null } | null>(null);
  const [note, setNote] = useState("");
  const [target, setTarget] = useState<"thesis" | "plan">("thesis");
  const interpretation = Boolean(note.trim());
  const research = useApi<{ subjects: Array<{ subject: { subject_id: string; primary_instrument_id: string }; state: { ok: boolean; data?: { current_trade_plan?: { plan_id: string; version: number; instrument_id: string; subject_id: string; status: string; currency: string; reference_price: string; reference_price_at: string; stop_price: string | null; valid_from: string; valid_until: string | null; conditions: Array<{ condition_code: string; phase: string; mode: string; description: string; threshold: string | null; unit: string | null; comparator: string | null; instrument_id: string | null }> } } } }> }>("/api/research", { enabled: Boolean(subject) });
  const subjectState = research.data?.subjects.find((item) => item.subject.subject_id === subject && item.subject.primary_instrument_id === instrument.trim());
  const plan = subjectState?.state.ok ? subjectState.state.data?.current_trade_plan : null;
  const matchingPlan = plan?.status.toUpperCase() === "ACTIVE" && plan.instrument_id === instrument.trim() && plan.subject_id === subject ? plan : null;
  const generation = useRef(0);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    setInstrument(query.get("instrument_id") ?? "");
    setSubject(query.get("subject_id") ?? "");
    function updateRecent() {
      setRecent([...new Set([...shelf("pinned"), ...shelf("instruments")])].slice(0, 5));
    }
    updateRecent();
    window.addEventListener("tp:shelf", updateRecent);
    return () => {
      window.removeEventListener("tp:shelf", updateRecent);
      generation.current += 1;
      controller.current?.abort();
    };
  }, []);
  useEffect(() => {
    const resetHandoff = () => { handingOff.current = false; };
    window.addEventListener("pageshow", resetHandoff);
    return () => window.removeEventListener("pageshow", resetHandoff);
  }, []);
  useEffect(() => {
    if (!dirty && !interpretation) return;
    const unload = (event: BeforeUnloadEvent) => { if (handingOff.current) return; event.preventDefault(); event.returnValue = ""; };
    const navigation = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest("a");
      if (!link || link.target === "_blank" || link.hasAttribute("download") || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
      if (link.href !== window.location.href && !window.confirm("还有未保存的画线、说明或解读。确定放弃并继续吗？")) { event.preventDefault(); event.stopPropagation(); }
    };
    window.addEventListener("beforeunload", unload); document.addEventListener("click", navigation, true);
    return () => { window.removeEventListener("beforeunload", unload); document.removeEventListener("click", navigation, true); };
  }, [dirty, interpretation]);
  useEffect(() => {
    if (preparation && !busy && !error) reveal(readArea.current, "nearest");
  }, [preparation, busy, error]);
  useEffect(() => {
    if (selection) reveal(editor.current, "nearest");
  }, [selection]);
  function confirmDiscard(keepNote = false) { return (!dirty && (keepNote || !interpretation)) || window.confirm("还有未保存的画线、说明或解读。确定放弃并继续吗？"); }
  function discardInterpretation() {
    if (interpretation && !window.confirm("将放弃当前未带入研究草稿的解读。确定继续吗？")) return false;
    setSelection(null);
    setNote("");
    return true;
  }
  function changeInstrument(id: string) {
    if (id === instrument || !confirmDiscard()) return;
    reset();
    setInstrument(id);
    if (opend) setPeriod("1d");
  }
  function reset() {
    generation.current += 1; controller.current?.abort(); setBusy(false); setScene(null); setPreparation(null); setParentId(null); setFormDirty(false); setCanvas({ drawings: [], cutoff: null, error: null }); setBaseline(canvasFingerprint({ drawings: [], cutoff: null })); setSourceNotes([]); setSelection(null); setNote(""); setError(null);
  }
  type PreparedChart = { preparation_id: string; expires_at: string; snapshot: InteractiveTechnicalScene & { warnings?: TechnicalChartWarning[]; fetched_at: string; freshness: string; sources: Array<{ name: string; retrieved_at?: string }> }; drawings?: UserChartDrawing[]; cutoff?: string | null; journal_id?: string };
  function applyPrepared(data: PreparedChart) {
    setScene(data.snapshot); setSourceNotes(chartWarningDisclosures(data.snapshot.warnings ?? []));
    setPreparation({ id: data.preparation_id, expiresAt: data.expires_at });
    setParentId(data.journal_id ?? null); setInitialDrawings(data.drawings ?? []); setInitialCutoff(data.cutoff ?? null);
    const next = { drawings: data.drawings ?? [], cutoff: data.cutoff ?? null, error: null };
    setCanvas(next); setBaseline(canvasFingerprint(next)); setFormDirty(false); setSelection(null); setNote("");
    setPeriod(data.snapshot.price_basis === OPEND_BASIS ? "opend_forward_adjusted" : data.snapshot.bars_interval);
  }
  async function openChart(journalId?: string) {
    const identity = instrument.trim();
    if (!identity) { setError("请先填写标的代码。"); return; }
    if (!confirmDiscard()) return;
    generation.current += 1; controller.current?.abort();
    const requestId = generation.current;
    const abort = new AbortController(); controller.current = abort; setBusy(true); setError(null);
    try {
      let response: { data: PreparedChart };
      if (journalId) {
        const result = await fetch(`${API_BASE}/api/chart-drawings/versions/${encodeURIComponent(journalId)}?${chartScopeQuery(identity, subject)}`, { signal: abort.signal });
        if (!result.ok) throw new Error("无法读取已存图表，请重试该版本。");
        response = await result.json();
      } else {
        response = await postApi<{ data: PreparedChart }>("/api/chart-drawings/prepare", {
          instrument_id: identity, subject_id: subject || null, interval,
          ...(opend ? { daily_source: "opend_forward_adjusted" } : {}),
        }, { signal: abort.signal });
      }
      if (requestId !== generation.current) return;
      const data = response.data;
      if (!data?.preparation_id || !data.snapshot || !Array.isArray(data.snapshot.bars) || !Array.isArray(data.snapshot.timeframes) || !chartSceneMatches(data.snapshot, identity, journalId ? data.snapshot.bars_interval : interval, !journalId && opend ? OPEND_BASIS : undefined) || !data.snapshot.price_basis) throw new Error("没有匹配的图表快照，请重新读取。");
      setReplay(Boolean(journalId));
      applyPrepared(data);
    } catch (cause) { if (requestId === generation.current) setError(cause instanceof Error ? cause.message : "图表暂不可用。"); }
    finally { if (requestId === generation.current) setBusy(false); }
  }
  function saved(receipt: ChartVersionReceipt, fingerprint: string) { setParentId(receipt.journal_id); setBaseline(fingerprint); }
  function stage() {
    if (!scene || !selection || !subject || !scene.as_of || !scene.algorithm_version || !confirmDiscard(true)) return;
    const smc = scene.timeframes.find((frame) => frame.interval === scene.bars_interval)?.smart_money;
    const smcVersion = smc?.algorithm_version;
    if (!smcVersion) { setError("缺少 SMC 算法版本。"); return; }
    try {
      const url = stageChartResearchContext(window.sessionStorage, {
        version: 1, id: crypto.randomUUID(), created_at: new Date().toISOString(), instrument_id: scene.instrument_id,
        subject_id: subject, snapshot_as_of: scene.as_of, algorithm_version: scene.algorithm_version,
        smc_algorithm_version: smcVersion, interval: scene.bars_interval, price_basis: scene.price_basis,
        target, ...selection, note,
        disclosures: [...smcDisclosures(smc?.limitations ?? []), ...sourceNotes],
      });
      handingOff.current = true;
      window.location.assign(url);
    } catch {
      handingOff.current = false;
      setError("无法暂存研究资料，请检查浏览器是否允许本地存储。");
    }
  }
  return <ConsoleShell active="charts">
    <Card className={styles.surface}>
      <form className={styles.query} onSubmit={event => { event.preventDefault(); if (!busy) void openChart(); }}>
        <label><FieldLabel required>标的代码</FieldLabel>
          <Input required autoComplete="off" spellCheck={false} placeholder="例如 equity:US:AAPL" value={instrument}
            onChange={event => changeInstrument(event.target.value)} />
        </label>
        <label><FieldLabel required>图表周期</FieldLabel>
          <Select required value={period} onChange={event => {
            if (!confirmDiscard()) return;
            reset(); setPeriod(event.target.value as ChartPeriod);
          }}>
            <option value="1d">日线</option><option value="1w">周线</option>
            <option value="opend_forward_adjusted" disabled={!/^(equity|etf):US:/.test(instrument.trim())}>日线 · OpenD 前复权</option>
          </Select>
        </label>
        <Button type="submit" variant="primary" busy={busy} busyLabel="读取中…" disabled={!instrument.trim()}>
          <ChartNoAxesCombined aria-hidden="true" />读取行情
        </Button>
      </form>
      {!scene && !subject && recent.length > 0 && <div className={styles.recent}>
        <span>常用与最近查看</span>
        {recent.map(id => <Button key={id} size="sm" wrap aria-pressed={id === instrument.trim()}
          onClick={() => changeInstrument(id)}>{id}</Button>)}
      </div>}
      {!scene && <p className={styles.help}>点击「读取行情」后才会向数据源请求 K 线。查看历史画线可直接读取下方的本地版本。</p>}
      <ErrorNote>{error}</ErrorNote>
      <div ref={readArea} tabIndex={-1} className={styles.readArea} hidden={!scene}>
        {scene && <div className={styles.source}>
          <strong>{replay ? "本地历史快照" : "行情快照"}</strong>
          <span>来源 {scene.sources?.map(source => source.name).join("、") || "未知"}</span>
          <span>采集 {scene.fetched_at ?? "时间未知"}</span>
          <span>采集时效 {displayCode(scene.freshness, "未知")}</span>
          {replay && <span>回看沿用原始行情</span>}
        </div>}
        {scene && sourceNotes.length > 0 && <div className={styles.help} role="note" aria-label="行情来源提示">
          <p>行情来源提示</p>
          <ul>{sourceNotes.map(notice => <li key={notice.code}>
            <span>{notice.message}</span>
            <Disclosure title="来源代码" variant="compact"><code>{notice.code}</code></Disclosure>
          </li>)}</ul>
        </div>}
        {scene && <div inert={busy}>
          <InteractiveTechnicalChart savedEvents key={preparation?.id} scene={scene}
            initialDrawings={initialDrawings} initialCutoff={initialCutoff}
            preparedScope={preparation ? { id: preparation.id, subjectId: subject || null } : undefined}
            onCanvasChange={setCanvas} onContextReset={discardInterpretation}
            onSelectStructure={(structure, cutoff) => {
              if (discardInterpretation()) setSelection({ structure, cutoff });
            }} />
        </div>}
      </div>
    </Card>
    <div inert={busy} className={styles.support}>
      <ChartDrawingVersions key={`${instrument.trim()}:${subject}:${preparation?.id ?? "history"}`}
        instrument={instrument.trim()} subject={subject} preparationId={preparation?.id ?? null}
        expiresAt={preparation?.expiresAt ?? null} parentId={parentId} canvas={canvas} dirty={dirty}
        onSaved={saved} onOpen={id => { void openChart(id); }} onFormDirty={setFormDirty} />
    {subject && <Card kicker="已确认意图" title="正式交易计划">
      <p>计划价格缺少可比的复权口径，单独列示。SMC 仅作辅助参考。</p>
      {research.loading ? <p>正在读取已存计划…</p> : research.error ? <ErrorNote>{research.error}</ErrorNote> : !subjectState ? <p>该研究档案与所选标的不匹配。</p> : !subjectState.state.ok ? <ErrorNote>研究资料暂不可用。</ErrorNote> : matchingPlan ? <div>
        <p>{matchingPlan.plan_id} · v{matchingPlan.version} · 激活</p>
        <p>参考价 {matchingPlan.reference_price} {matchingPlan.currency} · {matchingPlan.reference_price_at} · 止损价 {matchingPlan.stop_price ?? "未设置"}</p>
        <p>有效期 {matchingPlan.valid_from} – {matchingPlan.valid_until ?? "未记录结束时间"}</p>
        {matchingPlan.conditions.map((condition) => <p key={condition.condition_code}>{displayCode(condition.phase)} · {displayCode(condition.mode)} · {condition.description}{condition.threshold !== null ? ` · ${condition.comparator ?? ""} ${condition.threshold} ${condition.unit ?? ""}` : ""}{condition.instrument_id ? ` · ${condition.instrument_id}` : ""}</p>)}
      </div> : <p>暂无匹配的生效计划。</p>}
      <LinkButton href={`/research?subject_id=${encodeURIComponent(subject)}`}>在研究档案中核对计划</LinkButton>
    </Card>}
    {selection && <Card kicker="本人审阅" title="图表解读"><div ref={editor} tabIndex={-1} className={styles.editor}><p>{displayCode(selection.structure.kind)} · {selection.structure.values}。这里只暂存草稿，研究判断和交易计划仍需单独确认。</p>
      {!subject && <p>从研究档案进入图表，才可把解读带回对应档案。</p>}
      <label><span>草稿去向</span><Select value={target} onChange={(event) => setTarget(event.target.value as "thesis" | "plan")}><option value="thesis">研究判断</option><option value="plan">交易计划</option></Select></label>
      <label><span>我的解读</span><Textarea maxLength={8000} value={note} onChange={(event) => setNote(event.target.value)} /></label>
      <FormActions><Button onClick={discardInterpretation}>放弃解读</Button>
      <Button variant="primary" disabled={!subject || !scene?.as_of || !scene?.algorithm_version} onClick={stage}>前往研究档案</Button>
      </FormActions>
      </div>
    </Card>}
    </div>
  </ConsoleShell>;
}

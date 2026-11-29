"use client";

import { useEffect, useRef, useState } from "react";
import { ChartDrawingVersions, chartScopeQuery, type ChartVersionReceipt } from "../components/chart-drawing-versions";
import { canvasFingerprint, type DrawingCanvas, type UserChartDrawing } from "../lib/chart-drawings";
import { ConsoleShell } from "../components/console-shell";
import { InteractiveTechnicalChart, type InteractiveTechnicalScene } from "../components/interactive-technical-chart";
import { FormActions, ActionButton, Button, Card, Disclosure, ErrorNote, FieldLabel, Input, LinkButton, Select, Textarea } from "../components/ui";
import { API_BASE, postApi, useApi } from "../lib/api";
import { chartSceneMatches, stageChartResearchContext, type ChartStructure } from "../lib/chart-research-context";
import { chartWarningDisclosures, smcDisclosures, type ChartDisclosure, type TechnicalChartWarning } from "../lib/technical-disclosures";
import styles from "../styles/technical-chart.module.css";

const OPEND_BASIS = "opend_forward_adjusted_daily_close";
type ChartPeriod = "1d" | "1w" | "opend_forward_adjusted";

export default function ChartsPage() {
  const [instrument, setInstrument] = useState("");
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
    return () => { generation.current += 1; controller.current?.abort(); };
  }, []);
  useEffect(() => {
    if (!dirty) return;
    const unload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    const navigation = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest("a");
      if (!link || link.target === "_blank" || link.hasAttribute("download") || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
      if (link.href !== window.location.href && !window.confirm("Unsaved chart drawings or save details will be lost. Continue?")) { event.preventDefault(); event.stopPropagation(); }
    };
    window.addEventListener("beforeunload", unload); document.addEventListener("click", navigation, true);
    return () => { window.removeEventListener("beforeunload", unload); document.removeEventListener("click", navigation, true); };
  }, [dirty]);
  function confirmDiscard() { return !dirty || window.confirm("Unsaved chart drawings or save details will be lost. Continue?"); }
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
    if (!identity) { setError("Choose an Instrument first."); return; }
    if (!confirmDiscard()) return;
    generation.current += 1; controller.current?.abort();
    const requestId = generation.current;
    const abort = new AbortController(); controller.current = abort; setBusy(true); setError(null);
    try {
      let response: { data: PreparedChart };
      if (journalId) {
        const result = await fetch(`${API_BASE}/api/chart-drawings/versions/${encodeURIComponent(journalId)}?${chartScopeQuery(identity, subject)}`, { signal: abort.signal });
        if (!result.ok) throw new Error("Saved chart unavailable. Retry reading this exact version.");
        response = await result.json();
      } else {
        response = await postApi<{ data: PreparedChart }>("/api/chart-drawings/prepare", {
          instrument_id: identity, subject_id: subject || null, interval,
          ...(opend ? { daily_source: "opend_forward_adjusted" } : {}),
        }, { signal: abort.signal });
      }
      if (requestId !== generation.current) return;
      const data = response.data;
      if (!data?.preparation_id || !data.snapshot || !Array.isArray(data.snapshot.bars) || !Array.isArray(data.snapshot.timeframes) || !chartSceneMatches(data.snapshot, identity, journalId ? data.snapshot.bars_interval : interval, !journalId && opend ? OPEND_BASIS : undefined) || !data.snapshot.price_basis) throw new Error("No matching chart snapshot is available. Retry Open Chart.");
      applyPrepared(data);
    } catch (cause) { if (requestId === generation.current) setError(cause instanceof Error ? cause.message : "Chart unavailable"); }
    finally { if (requestId === generation.current) setBusy(false); }
  }
  function saved(receipt: ChartVersionReceipt, fingerprint: string) { setParentId(receipt.journal_id); setBaseline(fingerprint); }
  function stage() {
    if (!scene || !selection || !subject || !scene.as_of || !scene.algorithm_version || !confirmDiscard()) return;
    const smc = scene.timeframes.find((frame) => frame.interval === scene.bars_interval)?.smart_money;
    const smcVersion = smc?.algorithm_version;
    if (!smcVersion) { setError("Missing SMC algorithm provenance."); return; }
    try {
      const url = stageChartResearchContext(window.sessionStorage, {
        version: 1, id: crypto.randomUUID(), created_at: new Date().toISOString(), instrument_id: scene.instrument_id,
        subject_id: subject, snapshot_as_of: scene.as_of, algorithm_version: scene.algorithm_version,
        smc_algorithm_version: smcVersion, interval: scene.bars_interval, price_basis: scene.price_basis,
        target, ...selection, note,
        disclosures: [...smcDisclosures(smc?.limitations ?? []), ...sourceNotes],
      });
      window.location.assign(url);
    } catch { setError("Unable to stage this session context. Check browser storage availability."); }
  }
  return <ConsoleShell active="charts"><Card kicker="SOURCED TECHNICALS" title="Chart Workspace">
    <p>Open Chart explicitly retrieves provider bars. Adjustment basis is determined by the provider and disclosed in the snapshot. SMC is derived evidence; a reviewed Thesis and formal Trade Plan remain separate.</p>
    <div className={styles.toolbar}>
      <label><FieldLabel required>Instrument ID</FieldLabel><Input required value={instrument} onChange={(event) => { if (!confirmDiscard()) return; reset(); setInstrument(event.target.value); if (opend) setPeriod("1d"); }} /></label>
      <label><FieldLabel required>Chart Period</FieldLabel><Select required value={period} onChange={(event) => { if (!confirmDiscard()) return; reset(); setPeriod(event.target.value as ChartPeriod); }}><option value="1d">Daily</option><option value="1w">Weekly</option><option value="opend_forward_adjusted" disabled={!/^(equity|etf):US:/.test(instrument.trim())}>Daily (OpenD Forward Adjusted)</option></Select></label>
      <ActionButton busy={busy} onClick={() => { void openChart(); }}>Open Chart</ActionButton>
    </div>
    <ErrorNote>{error}</ErrorNote>
    {scene && <p>Original source: {scene.sources?.map((source) => source.name).join(", ") || "unavailable"} · Retrieved {scene.fetched_at ?? "unavailable"} · Freshness when captured: {scene.freshness ?? "unknown"}. Reading a saved version does not refresh its market facts.</p>}
    {scene && sourceNotes.length > 0 && <div className={styles.help} role="note" aria-label="Chart Source Notes">
      <p>Chart Source Notes</p>
      <ul>{sourceNotes.map((notice) => <li key={notice.code}>
        <span>{notice.message}</span>
        <Disclosure title="Source Detail" variant="compact"><code>{notice.code}</code></Disclosure>
      </li>)}</ul>
    </div>}
    <div inert={busy}>
    {scene && <InteractiveTechnicalChart key={preparation?.id} scene={scene} initialDrawings={initialDrawings} initialCutoff={initialCutoff} preparedScope={preparation ? { id: preparation.id, subjectId: subject || null } : undefined} onCanvasChange={setCanvas} onContextReset={() => { setSelection(null); setNote(""); }} onSelectStructure={(structure, cutoff) => { setSelection({ structure, cutoff }); setNote(""); }} />}
    <ChartDrawingVersions key={`${instrument.trim()}:${subject}:${preparation?.id ?? "history"}`} instrument={instrument.trim()} subject={subject} preparationId={preparation?.id ?? null} expiresAt={preparation?.expiresAt ?? null} parentId={parentId} canvas={canvas} dirty={dirty} onSaved={saved} onOpen={(id) => { void openChart(id); }} onFormDirty={setFormDirty} />
    </div>
    {subject && <Card kicker="REVIEWED INTENT" title="Formal Trade Plan">
      <p>Separate from derived SMC. Plan prices have no comparable adjustment basis in this contract, so they are not drawn on the chart.</p>
      {research.loading ? <p>Loading durable Plan…</p> : research.error ? <ErrorNote>{research.error}</ErrorNote> : !subjectState ? <p>This Subject does not match the selected Instrument.</p> : !subjectState.state.ok ? <ErrorNote>Research state is unavailable.</ErrorNote> : matchingPlan ? <div>
        <p>{matchingPlan.plan_id} · v{matchingPlan.version} · ACTIVE</p>
        <p>Reference {matchingPlan.reference_price} {matchingPlan.currency} at {matchingPlan.reference_price_at} · Stop {matchingPlan.stop_price ?? "not set"}</p>
        <p>Valid {matchingPlan.valid_from} – {matchingPlan.valid_until ?? "no end recorded"}</p>
        {matchingPlan.conditions.map((condition) => <p key={condition.condition_code}>{condition.phase} · {condition.mode} · {condition.description}{condition.threshold !== null ? ` · ${condition.comparator ?? ""} ${condition.threshold} ${condition.unit ?? ""}` : ""}{condition.instrument_id ? ` · ${condition.instrument_id}` : ""}</p>)}
      </div> : <p>No matching ACTIVE Plan is recorded.</p>}
      <LinkButton href={`/research?subject_id=${encodeURIComponent(subject)}`}>Review Plan in Research</LinkButton>
    </Card>}
    {selection && <Card kicker="USER REVIEW" title="Research Context"><p>{selection.structure.kind} · {selection.structure.values}. This stages a draft only; it does not confirm a Thesis or create a Plan.</p>
      {!subject && <p>Open this chart from a Research Subject to bind the context to that subject.</p>}
      <label><span>Draft Destination</span><Select value={target} onChange={(event) => setTarget(event.target.value as "thesis" | "plan")}><option value="thesis">Thesis</option><option value="plan">Trade Plan</option></Select></label>
      <label><span>Your Interpretation</span><Textarea maxLength={8000} value={note} onChange={(event) => setNote(event.target.value)} /></label>
      <FormActions><Button onClick={() => setSelection(null)}>Discard Context</Button>
      <Button variant="primary" disabled={!subject || !scene?.as_of || !scene?.algorithm_version} onClick={stage}>Continue in Research</Button>
      </FormActions>
    </Card>}
  </Card></ConsoleShell>;
}

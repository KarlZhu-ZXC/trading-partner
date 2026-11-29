"use client";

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
  OPENING_BASIS_IS_AGGREGATE_LOT: "Opening cost uses one owner-verified aggregate lot. Earlier individual lot order is unavailable.",
  OPENING_OR_ACTIVITY_COVERAGE_UNVERIFIED: "Opening position or activity coverage needs verification. Monetary attribution is unknown.",
  ENDING_POSITION_MISMATCH: "Reconstructed shares differ from the saved position. Check missing activity or opening shares.",
  OPENING_LOTS_MISSING: "A sale exceeds the available recorded opening lots.",
  FILL_ORDER_UNVERIFIED: "Fills share a timestamp and their order affects this LIFO allocation.",
  UNSUPPORTED_POSITION_EVENT: "Position-changing activity requires source reconciliation before saving.",
};
const amount = (value: string | null) => value === null ? "Unknown" : formatDecimal(value);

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
    {busy && <p role="status">Reading the recorded source…</p>}
    {error && <><ErrorNote>The source could not be verified for this sleeve version.</ErrorNote>
      <Button onClick={() => { void run(scope); }}>Retry Source Read</Button></>}
    {facts && <DescriptionList columns={2} items={[
      { label: "Recorded Source", value: role === "checkpoint" ? "Opening Basis Checkpoint" : role === "buy" ? "Buy Fill" : "Sell Fill" },
      { label: "Source Time", value: facts.occurred_at ?? facts.effective_at },
      { label: "Shares", value: facts.quantity ?? "Unknown" },
      ...(role === "checkpoint" ? [
        { label: "Aggregate Cost Basis", value: `${facts.total_cost_basis} ${facts.currency}` },
        { label: "Source Reference", value: facts.source_ref },
      ] : [
        { label: "Fill Price", value: facts.price == null ? "Unknown" : `${facts.price} ${facts.currency}` },
        { label: "Fees", value: facts.fees == null ? "Unknown" : `${facts.fees} ${facts.currency}` },
      ]),
      { label: "Ledger Source", value: [facts.source_type, facts.mapping_version].filter(Boolean).join(" · ") },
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
      { label: "Unverified Fill Order", value: gap.at },
      ...(gap.purchase_at ? [{ label: "Purchase Timestamp", value: gap.purchase_at }] : []),
    ]} />}
    {event && <Disclosure title="First Position Activity to Verify" variant="compact">
      <DescriptionList columns={2} items={[
        { label: "Activity ID", value: event.activity_id },
        { label: "Activity Type", value: event.kind.replaceAll("_", " ") },
        { label: "Recorded Time", value: event.occurred_at },
        { label: "Recorded Instrument", value: event.instrument_id ?? "Unknown" },
        { label: "Reported Shares", value: amount(event.quantity) },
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
    <p>{value.reconciled ? "Shares reconcile to the saved position." : "Shares need reconciliation before saving."} Cost basis follows LIFO in {currency}.</p>
    {showWarnings && <ProjectionWarnings projection={value} />}
    <LedgerTable headers={["Sleeve", "Shares", `Book Cost (${currency})`, "Realized P/L Before Fees", "Realized P/L After Fees"]}
      rows={value.sleeves.map(row => [SLEEVE_LABELS[row.sleeve], amount(row.quantity), amount(row.cost_basis), amount(row.realized_pnl_before_fees), amount(row.realized_pnl_after_fees)])} />
    <Disclosure title="Original Lots and Transfer Costs" variant="compact">
      <LedgerTable headers={["Original Lot", "Sleeve", "Shares", `Book Cost (${currency})`]} rows={value.open_lots.map(lot => [sourceItem(lot.lot_source_id), SLEEVE_LABELS[lot.sleeve], amount(lot.quantity), amount(lot.cost_basis)])} />
      {value.transfers.map((move, index) => <div key={index}>
        <p>{formatDate(move.effective_at)} · {SLEEVE_LABELS[move.from_sleeve]} → {SLEEVE_LABELS[move.to_sleeve]} · {move.quantity} shares</p>
        <LedgerTable headers={["Original Lot", "Moved Shares", `Carried Cost (${currency})`]} rows={move.pieces.map(piece => [sourceItem(piece.lot_source_id), amount(piece.quantity), amount(piece.cost_basis)])} />
      </div>)}
    </Disclosure>
    {Boolean(value.sale_batches?.length) && <Disclosure title="Lots Consumed by Sales" variant="compact" onToggle={setShowSales}>
      {showSales && value.sale_batches?.map(batch => <div key={batch.occurred_at}>
        <p>{batch.occurred_at}{batch.sale_source_ids.length > 1 && " · Same-time fills grouped"}</p>
        {batch.sale_source_ids.map(identity => sourceItem(identity, true))}
        {batch.pieces.length > 0 ? <LedgerTable headers={["Original Lot", "Sleeve", "Sold Shares", `Consumed Book Cost (${currency})`]}
          rows={batch.pieces.map(piece => [sourceItem(piece.lot_source_id), SLEEVE_LABELS[piece.sleeve], amount(piece.quantity), amount(piece.cost_basis ?? null)])} />
          : <Empty>No recorded lot could be matched.</Empty>}
        {!!batch.realized_by_sleeve?.length && <LedgerTable
          headers={["Sleeve", `Sale P/L Before Fees (${currency})`, `Sale P/L After Fees (${currency})`]}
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
  return <Disclosure title="Saved Sleeve Versions" variant="compact" onToggle={setOpened}>
    {opened && <>
      {read.loading && <p role="status">Reading saved versions…</p>}
      {(read.error || (!read.loading && !exact)) && <><ErrorNote>Saved versions could not be verified for this page.</ErrorNote><Button onClick={read.refresh}>Retry Sleeve History</Button></>}
      {visible?.items.map(version => <Disclosure key={version.version_id} title={`${formatDate(version.created_at)} · ${version.version_id}`} variant="compact">
        <DescriptionList items={[
          { label: "Source Snapshot", value: version.document.source.snapshot_id },
          { label: "Source Time", value: formatDate(version.document.source.as_of) },
          { label: "Predecessor", value: version.document.expected_version_id ?? "First version" },
          { label: "Reviewed Reason", value: version.document.authorization_note },
          { label: "Cost Policy", value: "LIFO · recorded_lifo_sleeves_v1" },
        ]} />
        <Projection value={version.document.projection} source={version.document.source} />
      </Disclosure>)}
      {exact && visible?.items.length === 0 && <Empty>No saved sleeve versions.</Empty>}
      <ActionGroup>
        <Button disabled={read.loading || offset === 0} onClick={() => setPage({ offset: Math.max(0, offset - 100), cutoff })}>Previous Versions</Button>
        <Button disabled={!canPage || !data?.has_more} onClick={() => {
          if (data) setPage({ offset: offset + 100, cutoff: cutoff || data.as_of });
        }}>More Versions</Button>
        <Button disabled={read.loading} onClick={() => {
          if (cutoff || offset) setPage({ offset: 0, cutoff: "" }); else read.refresh();
        }}>Refresh Sleeve History</Button>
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
      if (dirty && !window.confirm("A newer sleeve version is available. Read it and discard the current sleeve draft?")) return;
      const savedOpening = openingUnchanged && (current?.opening_position_zero ?? false);
      setRead(response.data); setTransfers(current?.transfers ?? []); setOpening(savedOpening);
      setBaseline(sleeveDraftIdentity(current?.transfers ?? [], savedOpening));
      setQuantity(""); setEffective(""); setReason(""); invalidate();
    } catch { if (version === generation.current) setError("Saved source could not be read. The current draft is preserved."); }
    finally { if (version === generation.current) setBusy(false); }
  }
  function addTransfer() {
    if (!read || !canEdit) return;
    if (from === to || !/^\d+(?:\.\d+)?$/.test(quantity.trim()) || !/[1-9]/.test(quantity)) {
      setError("Choose different sleeves and enter a positive share quantity."); return;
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
        setError("Saved activity changed. Read Saved Position Source again and review it before previewing.");
        return;
      }
      if (response.data.projection.reconciled && !matchesProjectedTransfers(response.data.projection, transfers)) {
        throw new Error("preview transfer mismatch");
      }
      setPreview(response.data);
    } catch { setError("Preview could not reconcile these inputs. Read Saved Position Source again and check transfer dates and available shares. The draft is preserved."); }
    finally { setBusy(false); }
  }
  async function saveExact(body: SleeveSave, marker: SleeveRecovery) {
    setBusy(true); setError(null);
    try {
      const response = await postApi<{ data: SleeveVersion }>("/api/portfolio/sleeves/versions", body);
      if (!await matchesSleeveVersion(response.data, marker)) throw new Error("receipt mismatch");
      applyVersion(response.data);
    } catch { setError("Save outcome is unconfirmed. Check the exact receipt before retrying."); }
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
    } catch { setError("The allocation could not be prepared for saving. The draft is preserved."); }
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
    } catch { setError("The exact sleeve receipt could not be read. Keep this recovery marker and retry the read."); }
    finally { setBusy(false); }
  }
  return <Card kicker="POSITION RESPONSIBILITY" title="Position Sleeves">
    <p>Assign saved stock and ETF shares to Long Term, Tactical or Unassigned. Sales consume the newest purchase lots first under LIFO. Internal transfers carry the original cost. Each confirmed save records an immutable version.</p>
    {error && <ErrorNote role="alert">{error}</ErrorNote>}
    {recovery && <Card title="Sleeve Save Recovery">
      <p>The opaque request identifier is retained across reloads. Check its receipt to recover the saved version.</p>
      {receipt && <p role="status">Receipt status · {receipt.status}</p>}
      <ActionGroup>
        <Button disabled={busy} onClick={() => { void checkReceipt(); }}>Check Sleeve Receipt</Button>
        {receipt?.status === "RECORDED" && receipt.version && <Button variant="primary" disabled={busy} onClick={() => applyVersion(receipt.version!)}>Use Recovered Sleeve Version</Button>}
        {pending.current && receipt?.status === "NOT_FOUND" && <Button disabled={busy} onClick={() => { if (pending.current) void saveExact(pending.current, recovery); }}>Retry Exact Sleeve Save</Button>}
        {receipt && receipt.status !== "RECORDED" && <Button wrap disabled={busy} onClick={() => {
          pending.current = null; setRecovery(null); setReceipt(null); setPreview(null); setConfirmed(false);
          try { sessionStorage.removeItem(SLEEVE_RECOVERY_KEY); } catch { /* In-memory recovery cleared. */ }
        }}>Clear Marker and Recheck Current Source</Button>}
      </ActionGroup>
    </Card>}
    {context.error && <><ErrorNote>Saved position choices could not be read.</ErrorNote><Button onClick={() => context.refresh()}>Retry Saved Positions</Button></>}
    {context.loading && <p role="status">Reading saved positions…</p>}
    {!context.loading && catalog && !choices.length && <Empty>No eligible saved stock or ETF position source is available.</Empty>}
    {Boolean(catalog?.unavailable_count) && <p>Some saved position scopes need source reconciliation.</p>}
    <FormField label="Snapshot Cutoff Date (UTC)"><Input type="date" value={cutoff} disabled={locked}
      onChange={event => setCutoff(event.target.value)} /></FormField>
    <FormField label="Saved Position" required><Select required value={selection} disabled={locked} onChange={event => {
      if (dirty && !window.confirm("Switch position and discard the current sleeve draft?")) return;
      generation.current += 1; setSelection(event.target.value); setRead(null); setTransfers([]); setOpening(false);
      setBaseline(sleeveDraftIdentity([], false)); setQuantity(""); setEffective(""); setReason(""); invalidate();
    }}><option value="">Choose a saved account and Instrument</option>{choices.map(item => <option key={`${item.snapshot_id}|${item.scope_hash}`} value={`${item.snapshot_id}|${item.scope_hash}`}>
      {accountLabel(item.scope)} · {item.scope.instrument_id} · {item.quantity} shares · {formatDate(item.as_of)}
    </option>)}</Select></FormField>
    <ActionGroup><Button disabled={locked || !choice} onClick={() => { void loadSource(); }}>{busy ? "Reading…" : "Read Saved Position Source"}</Button><Button disabled={locked} onClick={reloadChoices}>Reload Saved Position Choices</Button></ActionGroup>
    {read && <>
      <DescriptionList items={[
        { label: "Account / Instrument", value: `${accountLabel(read.source.scope)} · ${read.source.scope.instrument_id}` },
        { label: "Exact Snapshot", value: read.source.snapshot_id },
        { label: "Source Window (UTC)", value: `${read.source.source_start} → ${read.source.as_of}` },
        { label: "Saved Shares / Currency", value: `${read.source.quantity} / ${read.source.scope.currency}` },
        ...(read.source_projection ? [{ label: "Reconstructed Shares", value: amount(read.source_projection.quantity) }] : []),
        { label: "Activity / Coverage", value: `${read.source.activity_count} records · ${read.source.coverage_complete ? "Complete recorded window" : "Coverage needs verification"}` },
        { label: "Opening Basis Checkpoint", value: read.source.checkpoint_id ?? "Owner verification required for a zero opening position" },
        { label: "Current Version", value: read.latest_version?.version_id ?? "First version" },
        { label: "Cost Policy", value: "LIFO · recorded_lifo_sleeves_v1" },
      ]} />
      {read.first_coverage_gap && <DescriptionList items={[
        { label: "First Activity Coverage Gap", value: `${read.first_coverage_gap.start} → ${read.first_coverage_gap.end}` },
      ]} />}
      {read.source.snapshot_warnings.map(code => <p key={code}>{code}</p>)}
      {read.latest_version && <Disclosure title="Current Saved Allocation" variant="compact"><p>Saved source time · {formatDate(read.latest_version.document.source.as_of)}</p><Projection value={read.latest_version.document.projection} source={read.latest_version.document.source} /></Disclosure>}
      {read.source_projection && <>
        <ProjectionWarnings projection={read.source_projection} />
        <Disclosure title="Recorded Lots Before Transfers" variant="compact">
          <Projection value={read.source_projection} source={read.source} showWarnings={false} />
        </Disclosure>
      </>}
      {historicalSource && <p role="status">This snapshot predates the current saved sleeve version. Read a snapshot at or after that version’s source time to continue the allocation.</p>}
      {!historicalSource && !read.source.checkpoint_id && <FormField label="Opening Position Verification"><Input type="checkbox" checked={opening} disabled={locked} onChange={event => { setOpening(event.target.checked); invalidate(); }} /> I verified zero shares immediately before this source window.</FormField>}
      {!historicalSource && <>
      <Card title="Transfer Shares Between Sleeves">
        <div className={styles.fields}>
        <FormField label="From Sleeve" required><Select required value={from} disabled={locked} onChange={event => setFrom(event.target.value as Sleeve)}>{Object.entries(SLEEVE_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</Select></FormField>
        <FormField label="To Sleeve" required><Select required value={to} disabled={locked} onChange={event => setTo(event.target.value as Sleeve)}>{Object.entries(SLEEVE_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</Select></FormField>
        <FormField label="Shares to Transfer" required><Input required inputMode="decimal" maxLength={64} value={quantity} disabled={locked} onChange={event => updatePendingTransfer(setQuantity, event.target.value)} /></FormField>
        <FormField label="Effective Time (UTC)"><Input type="datetime-local" value={effective} disabled={locked} onChange={event => updatePendingTransfer(setEffective, event.target.value)} /></FormField>
        </div>
        <p>Leaving the effective time empty uses the exact source cutoff. Fills at that time are processed before transfers. Transfers at the same time follow their listed order.</p>
        <FormActions><Button disabled={locked || transfers.length >= 500} onClick={addTransfer}>Add Transfer to Draft</Button></FormActions>
      </Card>
      {transfers.length > 0 && <LedgerTable headers={["Effective Time", "From", "To", "Shares", "Draft Action"]} rows={transfers.map((move, index) => [formatDate(move.effective_at), SLEEVE_LABELS[move.from_sleeve], SLEEVE_LABELS[move.to_sleeve], move.quantity,
        <Button key={index} variant="danger" disabled={locked} onClick={() => { setTransfers(old => old.filter((_, position) => position !== index)); invalidate(); }}>Remove Transfer {index + 1}</Button>])} />}
      {pendingTransfer && <p role="status">Add the transfer to the draft or clear its shares and time before previewing or saving.</p>}
      <FormActions><Button disabled={locked || pendingTransfer} onClick={() => { void calculate(); }}>Preview LIFO Sleeves</Button></FormActions>
      {preview && <Card title="Review Sleeve Projection">
        <Projection value={preview.projection} source={preview.source} />
        {preview.projection.reconciled && !preview.projection.basis_verified && <>
          <p role="status">Share allocation only. This version will save the share quantities and keep costs and realized profit or loss unknown.</p>
          {!preview.source.coverage_complete && <p>The activity window has a coverage gap.</p>}
          {!preview.source.checkpoint_id && !opening && <p>Opening shares have not been verified.</p>}
        </>}
        <p>Preview expires {formatDate(preview.expires_at)}.</p>
        <FormField label="Reason for Saving Sleeves" required><Textarea required maxLength={1000} value={reason} disabled={locked} onChange={event => { setReason(event.target.value); setConfirmed(false); }} /></FormField>
        <FormField label="Confirm This Exact Sleeve Version" required><Input type="checkbox" required checked={confirmed} disabled={locked || pendingTransfer} onChange={event => setConfirmed(event.target.checked)} /></FormField>
        <FormActions><Button variant="primary" wrap disabled={locked || pendingTransfer || !preview.projection.reconciled || !confirmed || !reason.trim()} onClick={save}>Confirm and Save Sleeve Version</Button></FormActions>
      </Card>}
      </>}
      {saved && <Card title="Sleeve Version Saved"><p role="status">{saved.version_id} · {formatDate(saved.created_at)}</p><Projection value={saved.document.projection} source={saved.document.source} /></Card>}
      <SleeveHistory key={`${read.source.scope_hash}:${read.latest_version?.version_id ?? "empty"}`} scope={read.source.scope_hash} />
    </>}
  </Card>;
}

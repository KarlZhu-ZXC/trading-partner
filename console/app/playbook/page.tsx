"use client";

import { useEffect, useRef, useState } from "react";
import { InvestmentProcessEntry } from "../components/investment-process-entry";
import type { Candidate } from "../components/activity-memory";
import { PlaybookVersionDetails } from "../components/playbook-version-details";
import { ConsoleShell } from "../components/console-shell";
import { ActionGroup, Badge, Button, Card, Disclosure, Empty, ErrorNote, FormActions, FormField, Input, Paginator, Select, Textarea } from "../components/ui";
import { authenticatedFetch, getJson, useApi } from "../lib/api";
import { historicalTime } from "../lib/historical-trade-plan";
import { useJournalDraftGuard } from "../lib/journal-draft-guard";
import type { PlaybookHistory, PlaybookVersion } from "../lib/playbook";

function VersionUses({ id, through }: { id: string; through: string }) {
  const [open, setOpen] = useState(false);
  const route = "/api/playbook/versions/" + encodeURIComponent(id) + "/uses?cutoff=" + encodeURIComponent(through);
  const read = useApi<{ data: { version_id: string; count: number; recent: {
    subject_id: string; decision_id: string; decision_type: string; decided_at: string;
  }[] } }>(route, { enabled: open });
  const data = read.dataRoute === route && read.data?.data?.version_id === id && !read.error ? read.data.data : null;
  return <section>
    <Button aria-expanded={open} size="sm" onClick={() => setOpen(!open)}>{open ? "收起引用" : "查看引用此版的判断"}</Button>
    {open && (read.loading ? <p role="status">核对版本中…</p> : !data ? <ErrorNote>引用情况未知，请重新读取。</ErrorNote> : <>
      <p>截至 {through}，共 {data.count} 次引用，最多展示最近 12 次。引用不表示采纳或有效。</p>
      {data.recent.map(item => <InvestmentProcessEntry key={item.decision_id}
        viewLabel={item.decided_at + " · " + item.decision_type}
        anchor={{kind:"decision", subject_id:item.subject_id, decision_id:item.decision_id}} />)}
    </>)}
  </section>;
}

const RECOVERY_KEY = "trading-partner-playbook-recovery";
type Draft = { accountOnly?: boolean; title: string; applicability: string; rules: string; instruments: string;
  status: "ACTIVE" | "RETIRED"; parent: string | null; authorization: string; confirmed: boolean };
type SaveRequest = { title: string; applicability: string; rules: string[]; instrument_ids: string[];
  status: string; supersedes_version_id: string | null; authorization_note: string; confirmed: true; idempotency_key: string };
type SaveReceipt = { request_id: string; data: PlaybookVersion | null };
const emptyDraft = (): Draft => ({ title: "", applicability: "", rules: "", instruments: "", status: "ACTIVE", parent: null, authorization: "", confirmed: false });

export default function PlaybookPage() {
  const [page, setPage] = useState({ offset: 0, cutoff: "" });
  const { offset, cutoff } = page;
  const historyPath = "/api/playbook/versions?" + new URLSearchParams({
    offset: String(offset), ...(cutoff ? { cutoff } : {}),
  });
  const history = useApi<{ data: PlaybookHistory }>(historyPath);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [recovered, setRecovered] = useState<PlaybookVersion | null>(null);
  const [recoveryNote, setRecoveryNote] = useState<string | null>(null);
  const [saved, setSaved] = useState<PlaybookVersion | null>(null);
  const pending = useRef<SaveRequest | null>(null);
  const lock = useRef(false);
  useJournalDraftGuard(Boolean(draft) || Boolean(requestId), Boolean(requestId), "Playbook version");
  useEffect(() => {
    try {
      const value = sessionStorage.getItem(RECOVERY_KEY);
      if (value && /^console-playbook-[0-9a-f-]{36}$/.test(value)) setRequestId(value);
    } catch { /* The in-memory request remains available while this page is open. */ }
  }, []);

  const [activity, setActivity] = useState<{ key: string; days: string } | null>(null);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const key = params.get("activity"), days = params.get("days");
    if (key && /^journal_[a-zA-Z0-9_-]{1,110}$/.test(key) && days && /^(1|7|30|90)$/.test(days)) setActivity({ key, days });
  }, []);
  async function loadLessons() {
    if (!activity || busy || draft || requestId) return;
    setBusy(true); setError(null);
    try {
      const result = await getJson("/api/activity-review?view=candidates&days=" + activity.days) as { playbook_candidates: Candidate[] };
      const seed = result.playbook_candidates.find(c => c.versions[0] === activity.key);
      if (!seed || new Set(seed.versions).size < 2 || seed.versions.length > 12) throw new Error();
      const rules = await Promise.all(seed.versions.map(async id => {
        const item = await getJson("/api/activity-review/reasons/" + encodeURIComponent(id)) as Record<string, string>;
        if (item.version_id !== id || item.lesson !== "ADOPTED" || !item.sentence || item.applicability !== seed.scope) throw new Error();
        return item.sentence;
      }));
      setDraft({ ...emptyDraft(), accountOnly: seed.scope === "ACCOUNT", title: seed.instrument_id + " · " + seed.purpose,
        applicability: seed.scope === "ACCOUNT" ? "" : "同标的各账户 · " + seed.currency + " · " + seed.action,
        rules: [...new Set(rules)].join("\n"), instruments: seed.instrument_id });
      setActivity(null);
    } catch { setError("经验版本已变动或不可读取，请回到成交复盘重新核对。"); }
    finally { setBusy(false); }
  }

  function verifyReceipt(version: PlaybookVersion) {
    const expected = pending.current;
    const content = version?.snapshot;
    if (typeof version?.version_id !== "string" || !version.version_id.startsWith("journal_")
      || content?.format !== "playbook_v1" || !Array.isArray(content.rules)
      || !Array.isArray(version.instrument_ids) || (expected && (
        version.title !== expected.title || version.supersedes_version_id !== expected.supersedes_version_id
        || content.applicability !== expected.applicability || content.status !== expected.status
        || content.authorization_note !== expected.authorization_note
        || JSON.stringify(content.rules) !== JSON.stringify(expected.rules)
        || JSON.stringify(version.instrument_ids) !== JSON.stringify([...new Set(expected.instrument_ids)])
      ))) throw new Error("Playbook receipt unavailable");
  }

  function finish(version: PlaybookVersion) {
    verifyReceipt(version);
    pending.current = null; setRequestId(null); setRecovered(null); setRecoveryNote(null);
    try { sessionStorage.removeItem(RECOVERY_KEY); } catch { /* Keep the visible receipt. */ }
    setSaved(version); setDraft(null); setError(null); refreshHistory();
  }

  async function checkReceipt() {
    if (!requestId || lock.current) return;
    lock.current = true; setBusy(true); setError(null);
    setRecovered(null); setRecoveryNote(null);
    try {
      const response = await getJson(`/api/playbook/receipts/${encodeURIComponent(requestId)}`) as SaveReceipt;
      if (response.request_id !== requestId) throw new Error("Playbook receipt request mismatch");
      if (response.data !== null) verifyReceipt(response.data);
      setRecovered(response.data);
      setRecoveryNote(response.data ? "Review the recovered exact version below." : "No receipt was found in this read. Inspect saved history before clearing the recovery marker.");
    } catch { setError("The receipt could not be read. The original request remains pending."); }
    finally { lock.current = false; setBusy(false); }
  }

  async function save() {
    if (lock.current || (!pending.current && (!draft || !draft.confirmed))) return;
    if (!pending.current && draft) {
      const rules = draft.rules.split("\n").map(rule => rule.trim()).filter(Boolean);
      if (!rules.length || rules.length > 12 || rules.some(rule => rule.length > 500)) {
        setError("Enter 1–12 rules with up to 500 characters each."); return;
      }
    }
    lock.current = true; setBusy(true); setError(null); setSaved(null);
    if (!pending.current && draft) {
      const key = `console-playbook-${crypto.randomUUID()}`;
      pending.current = { title: draft.title.trim(), applicability: draft.applicability.trim(),
        rules: draft.rules.split("\n").map(rule => rule.trim()).filter(Boolean),
        instrument_ids: draft.instruments.split("\n").map(value => value.trim()).filter(Boolean),
        status: draft.status, supersedes_version_id: draft.parent, authorization_note: draft.authorization.trim(),
        confirmed: true, idempotency_key: key };
      setRequestId(key);
      try { sessionStorage.setItem(RECOVERY_KEY, key); } catch { /* Retain the exact request in memory. */ }
    }
    try {
      const response = await authenticatedFetch("/api/playbook/versions", { method: "POST",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(pending.current) });
      if ([403, 422].includes(response.status)) {
        pending.current = null; setRequestId(null);
        try { sessionStorage.removeItem(RECOVERY_KEY); } catch { /* Preserve the editable draft. */ }
        setError("The request was rejected before saving. Review its fields and Console session.");
        return;
      }
      if (!response.ok) throw new Error();
      const receipt: SaveReceipt = await response.json();
      if (receipt.request_id !== pending.current?.idempotency_key || !receipt.data) {
        throw new Error("Playbook receipt request mismatch");
      }
      finish(receipt.data);
    } catch { setError("Save outcome is unconfirmed. Check its receipt or retry the same request."); }
    finally { lock.current = false; setBusy(false); }
  }

  function revise(version: PlaybookVersion) {
    setDraft({ title: version.title, applicability: version.snapshot.applicability,
      rules: version.snapshot.rules.join("\n"), instruments: version.instrument_ids.join("\n"),
      status: version.snapshot.status, parent: version.version_id, authorization: "", confirmed: false });
    setError(null); setSaved(null);
  }
  function refreshHistory() {
    if (offset || cutoff) setPage({ offset: 0, cutoff: "" });
    else history.refresh();
  }
  const data = history.data?.data;
  const asOf = historicalTime(data?.as_of);
  const exact = history.dataRoute === historyPath && data?.offset === offset
    && asOf !== null && (!cutoff || asOf === historicalTime(cutoff)) && Array.isArray(data.items);
  const retained = (history.loading || Boolean(history.error)) && asOf !== null &&
    (!cutoff || asOf === historicalTime(cutoff));
  const items = (exact || retained) && Array.isArray(data?.items) ? data.items : [];
  return <ConsoleShell active="playbook"><div className="stack">
    <Card kicker="PERSONAL METHOD" title="Playbook" action={<ActionGroup>
      <Button disabled={busy} onClick={refreshHistory}>Refresh Playbook</Button>
      <Button variant="primary" disabled={busy || Boolean(draft) || Boolean(requestId)} onClick={() => { setDraft(emptyDraft()); setSaved(null); }}>New Playbook</Button>
    </ActionGroup>}>
      {activity && <Button disabled={busy || Boolean(draft || requestId)} onClick={() => void loadLessons()}>读取已采用的经验并建立草稿</Button>}
      <p>Save reusable rules with their applicability. Revisions retain the original version. Choose and review an exact version when recording a Decision.</p>
      {history.loading && <p role="status">Reading saved Playbook versions…</p>}
      {history.error && <ErrorNote>Saved versions could not be read. Any previous snapshot remains available.</ErrorNote>}
      {exact && data.unavailable_count ? <p>Some saved entries could not be decoded in this read.</p> : null}
      {!history.loading && !history.error && !exact && <ErrorNote>Playbook coverage could not be verified.</ErrorNote>}
      {!history.loading && !history.error && exact && items.length === 0 && <Empty>No saved Playbook versions in this page.</Empty>}
      {items.map(version => <Disclosure key={version.version_id} title={version.title} meta={<Badge value={version.snapshot.status} />}>
        <PlaybookVersionDetails version={version} />
        {exact && data && <VersionUses id={version.version_id} through={data.as_of} />}
        <Button disabled={busy || !exact || history.loading || Boolean(history.error) || Boolean(draft) || Boolean(requestId)} onClick={() => revise(version)}>Revise This Version</Button>
      </Disclosure>)}
      {offset > 0 && !history.loading && !exact && <Button onClick={history.refresh}>Retry Playbook Page</Button>}
      <Paginator offset={offset} step={100} hasMore={exact && !history.loading && !history.error && data.has_more}
        onOffsetChange={next => { if (!history.loading && (cutoff || exact)) setPage({ offset: next, cutoff: cutoff || data!.as_of }); }} />
    </Card>
    {saved && <Card title="Playbook Version Saved"><PlaybookVersionDetails version={saved} /></Card>}
    {requestId && <Card title="Playbook Save Recovery">
      <p>Request {requestId}</p><p>The original request is retained while this editor remains open. Reload retains only its opaque identifier.</p>
      <ActionGroup><Button wrap busy={busy} onClick={() => { void checkReceipt(); }}>Check Playbook Receipt</Button>
        {pending.current && <Button wrap busy={busy} onClick={() => { void save(); }}>Retry Same Playbook Request</Button>}
        <Button wrap disabled={busy} onClick={() => {
          if (window.confirm("Have you checked the saved versions and this request? Clearing permits a new request.")) {
            pending.current = null; setRequestId(null); setRecovered(null); setRecoveryNote(null);
            try { sessionStorage.removeItem(RECOVERY_KEY); } catch { /* The in-memory marker is cleared. */ }
          }
        }}>Clear Recovery Marker After Reviewing History</Button></ActionGroup>
      {recoveryNote && <p role="status">{recoveryNote}</p>}
      {recovered && <><PlaybookVersionDetails version={recovered} /><Button onClick={() => finish(recovered)}>Use Recovered Playbook Receipt</Button></>}
    </Card>}
    {draft && <Card kicker="OWNER REVIEW" title={draft.parent ? "Revise Playbook" : "New Playbook"}>
      {draft.accountOnly && <p>这些经验只适用于原账户。保存前请在 Applicability 写明账户范围。</p>}
      {draft.parent && <p>Original version {draft.parent}</p>}
      <FormField label="Playbook Name" required><Input required disabled={busy || Boolean(requestId)} maxLength={200} value={draft.title} onChange={event => setDraft({ ...draft, confirmed: false, title: event.target.value })} /></FormField>
      <FormField label="Applicability" required><Textarea required disabled={busy || Boolean(requestId)} maxLength={2000} value={draft.applicability} onChange={event => setDraft({ ...draft, confirmed: false, applicability: event.target.value })} /></FormField>
      <FormField label="Rules" required><Textarea required disabled={busy || Boolean(requestId)} rows={6} value={draft.rules} onChange={event => setDraft({ ...draft, confirmed: false, rules: event.target.value })} placeholder="One rule per line, up to 12 rules" /></FormField>
      <FormField label="Instrument Scope"><Textarea disabled={busy || Boolean(requestId)} rows={2} value={draft.instruments} onChange={event => setDraft({ ...draft, confirmed: false, instruments: event.target.value })} placeholder="One exact Instrument ID per line. Empty applies across Instruments." /></FormField>
      <FormField label="Version Status" required><Select required disabled={busy || Boolean(requestId)} value={draft.status} onChange={event => setDraft({ ...draft, confirmed: false, status: event.target.value as Draft["status"] })}><option value="ACTIVE">Active</option><option value="RETIRED">Retired</option></Select></FormField>
      <FormField label="Reason for Saving" required><Textarea required disabled={busy || Boolean(requestId)} maxLength={1000} value={draft.authorization} onChange={event => setDraft({ ...draft, confirmed: false, authorization: event.target.value })} /></FormField>
      <FormField label="Confirm This Exact Version" required><Input required disabled={busy || Boolean(requestId)} type="checkbox" checked={draft.confirmed} onChange={event => setDraft({ ...draft, confirmed: event.target.checked })} /></FormField>
      <FormActions><Button wrap variant="primary" busy={busy} disabled={Boolean(requestId) || !draft.confirmed || !draft.title.trim() || !draft.applicability.trim() || !draft.rules.trim() || !draft.authorization.trim()} onClick={() => { void save(); }}>Confirm and Save Playbook Version</Button>
        <Button disabled={busy || Boolean(requestId)} onClick={() => { if (window.confirm("Discard this unsaved Playbook draft?")) setDraft(null); }}>Discard Draft</Button></FormActions>
    </Card>}
    {error && <ErrorNote role="alert">{error}</ErrorNote>}
  </div></ConsoleShell>;
}

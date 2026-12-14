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
  useJournalDraftGuard(Boolean(draft) || Boolean(requestId), Boolean(requestId), "经验手册版本");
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
      ))) throw new Error("经验手册回执不可用");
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
      if (response.request_id !== requestId) throw new Error("经验手册回执请求不匹配");
      if (response.data !== null) verifyReceipt(response.data);
      setRecovered(response.data);
      setRecoveryNote(response.data ? "请查看下方恢复的指定版本。" : "本次读取中未找到回执。清除恢复标记前，请检查已保存的历史记录。");
    } catch { setError("回执无法读取。原始请求仍处于待处理状态。"); }
    finally { lock.current = false; setBusy(false); }
  }

  async function save() {
    if (lock.current || (!pending.current && (!draft || !draft.confirmed))) return;
    if (!pending.current && draft) {
      const rules = draft.rules.split("\n").map(rule => rule.trim()).filter(Boolean);
      if (!rules.length || rules.length > 12 || rules.some(rule => rule.length > 500)) {
        setError("输入1到12条规则，每条最多500个字符。"); return;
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
        setError("请求在保存前被拒。请检查其字段和控制台会话。");
        return;
      }
      if (!response.ok) throw new Error();
      const receipt: SaveReceipt = await response.json();
      if (receipt.request_id !== pending.current?.idempotency_key || !receipt.data) {
        throw new Error("经验手册回执请求不匹配");
      }
      finish(receipt.data);
    } catch { setError("保存结果尚未确认。请检查其回执或重新提交相同请求。"); }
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
    <Card kicker="个人方法" title="经验手册" action={<ActionGroup>
      <Button disabled={busy} onClick={refreshHistory}>刷新经验手册</Button>
      <Button variant="primary" disabled={busy || Boolean(draft) || Boolean(requestId)} onClick={() => { setDraft(emptyDraft()); setSaved(null); }}>新建经验手册</Button>
    </ActionGroup>}>
      {activity && <Button disabled={busy || Boolean(draft || requestId)} onClick={() => void loadLessons()}>读取已采用的经验并建立草稿</Button>}
      <p>保存可复用的规则及其适用性。修订版本保留原始版本。在记录决策时，可选择并复核特定版本。</p>
      {history.loading && <p role="status">正在读取已保存的经验手册版本…</p>}
      {history.error && <ErrorNote>无法读取已保存版本。任何之前的快照仍可获取。</ErrorNote>}
      {exact && data.unavailable_count ? <p>部分已保存条目在此读取中无法解码。</p> : null}
      {!history.loading && !history.error && !exact && <ErrorNote>无法验证经验手册的覆盖范围。</ErrorNote>}
      {!history.loading && !history.error && exact && items.length === 0 && <Empty>本页中无已保存的经验手册版本。</Empty>}
      {items.map(version => <Disclosure key={version.version_id} title={version.title} meta={<Badge value={version.snapshot.status} />}>
        <PlaybookVersionDetails version={version} />
        {exact && data && <VersionUses id={version.version_id} through={data.as_of} />}
        <Button disabled={busy || !exact || history.loading || Boolean(history.error) || Boolean(draft) || Boolean(requestId)} onClick={() => revise(version)}>修订此版本</Button>
      </Disclosure>)}
      {offset > 0 && !history.loading && !exact && <Button onClick={history.refresh}>重试经验手册页面</Button>}
      <Paginator offset={offset} step={100} hasMore={exact && !history.loading && !history.error && data.has_more}
        onOffsetChange={next => { if (!history.loading && (cutoff || exact)) setPage({ offset: next, cutoff: cutoff || data!.as_of }); }} />
    </Card>
    {saved && <Card title="经验手册版本保存"><PlaybookVersionDetails version={saved} /></Card>}
    {requestId && <Card title="经验手册保存恢复">
      <p>请求 {requestId}</p><p>原始请求被保留，而此编辑器保持打开状态。重新加载仅保留其不透明标识符。</p>
      <ActionGroup><Button wrap busy={busy} onClick={() => { void checkReceipt(); }}>检查经验手册回执</Button>
        {pending.current && <Button wrap busy={busy} onClick={() => { void save(); }}>重试相同经验手册请求</Button>}
        <Button wrap disabled={busy} onClick={() => {
          if (window.confirm("你是否已检查保存的版本和此请求？清除将允许新的请求。")) {
            pending.current = null; setRequestId(null); setRecovered(null); setRecoveryNote(null);
            try { sessionStorage.removeItem(RECOVERY_KEY); } catch { /* The in-memory marker is cleared. */ }
          }
        }}>复核历史后清除恢复标记</Button></ActionGroup>
      {recoveryNote && <p role="status">{recoveryNote}</p>}
      {recovered && <><PlaybookVersionDetails version={recovered} /><Button onClick={() => finish(recovered)}>使用已恢复的经验手册回执</Button></>}
    </Card>}
    {draft && <Card kicker="负责人复核" title={draft.parent ? "修订经验手册" : "新建经验手册"}>
      {draft.accountOnly && <p>这些经验只适用于原账户。保存前请在适用范围中写明账户。</p>}
      {draft.parent && <p>原始版本 {draft.parent}</p>}
      <FormField label="经验手册名称" required><Input required disabled={busy || Boolean(requestId)} maxLength={200} value={draft.title} onChange={event => setDraft({ ...draft, confirmed: false, title: event.target.value })} /></FormField>
      <FormField label="适用范围" required><Textarea required disabled={busy || Boolean(requestId)} maxLength={2000} value={draft.applicability} onChange={event => setDraft({ ...draft, confirmed: false, applicability: event.target.value })} /></FormField>
      <FormField label="规则" required><Textarea required disabled={busy || Boolean(requestId)} rows={6} value={draft.rules} onChange={event => setDraft({ ...draft, confirmed: false, rules: event.target.value })} placeholder="每行一条规则，最多12条规则" /></FormField>
      <FormField label="标的范围"><Textarea disabled={busy || Boolean(requestId)} rows={2} value={draft.instruments} onChange={event => setDraft({ ...draft, confirmed: false, instruments: event.target.value })} placeholder="每行一个指定的标的 ID。空行表示适用于所有标的。" /></FormField>
      <FormField label="版本状态" required><Select required disabled={busy || Boolean(requestId)} value={draft.status} onChange={event => setDraft({ ...draft, confirmed: false, status: event.target.value as Draft["status"] })}><option value="ACTIVE">生效中</option><option value="RETIRED">已停用</option></Select></FormField>
      <FormField label="保存原因" required><Textarea required disabled={busy || Boolean(requestId)} maxLength={1000} value={draft.authorization} onChange={event => setDraft({ ...draft, confirmed: false, authorization: event.target.value })} /></FormField>
      <FormField label="确认此版本" required><Input required disabled={busy || Boolean(requestId)} type="checkbox" checked={draft.confirmed} onChange={event => setDraft({ ...draft, confirmed: event.target.checked })} /></FormField>
      <FormActions><Button wrap variant="primary" busy={busy} disabled={Boolean(requestId) || !draft.confirmed || !draft.title.trim() || !draft.applicability.trim() || !draft.rules.trim() || !draft.authorization.trim()} onClick={() => { void save(); }}>确认并保存经验手册版本</Button>
        <Button disabled={busy || Boolean(requestId)} onClick={() => { if (window.confirm("放弃这个未保存的经验手册草稿？")) setDraft(null); }}>放弃草稿</Button></FormActions>
    </Card>}
    {error && <ErrorNote role="alert">{error}</ErrorNote>}
  </div></ConsoleShell>;
}

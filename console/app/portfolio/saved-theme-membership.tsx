"use client";

import { useEffect, useRef, useState } from "react";
import { MultiSelectAutosuggest } from "../components/multi-select-autosuggest";
import { ActionGroup, Button, Disclosure, Empty, ErrorNote, FormActions, FormField, Paginator, Select, formatDate, shortId } from "../components/ui";
import { postApi, useApi } from "../lib/api";

const ROOT = "/api/portfolio/risk/themes";
const RECOVERY = "tp-theme-membership-receipt";
export type ThemeMembershipVersion = {
  theme_subject_id: string; version_id: string; expected_version_id: string | null;
  instrument_ids: string[]; created_at: string; confirmed_by: string;
};
type Theme = { theme_subject_id: string; title: string };
type VersionRead = Theme & { status: string; current: ThemeMembershipVersion | null; items: ThemeMembershipVersion[]; has_more: boolean };
type Marker = { theme_subject_id: string; expected_version_id: string | null; request_id: string };
type Save = Marker & { instrument_ids: string[]; confirmed: true };
type Receipt = { status: "NOT_FOUND" | "CONFLICT" | "RECORDED"; version: ThemeMembershipVersion | null };

function MembershipEditor({ saved, holdings, locked, onSave }: {
  saved: string[]; holdings: string[]; locked: boolean; onSave: (members: string[]) => void;
}) {
  const [draft, setDraft] = useState(saved);
  const choices = [...new Set([...holdings, ...saved, ...draft])].sort();
  const changed = JSON.stringify([...draft].sort()) !== JSON.stringify([...saved].sort());
  return <>
    <p>Review the member set before saving. Clearing every member creates an empty version.</p>
    {!locked && <MultiSelectAutosuggest label="Membership Instruments" placeholder="Choose held Instruments" closeOnSelect
      options={choices.map(value => ({ value, label: shortId(value) }))} value={draft} onChange={setDraft} />}
    <FormActions><Button disabled={locked || !changed} onClick={() => onSave(draft)}>Confirm and Save Membership</Button></FormActions>
  </>;
}

export function SavedThemeMembership({ holdings, onUse }: {
  holdings: string[]; onUse: (version: ThemeMembershipVersion) => void;
}) {
  const [open, setOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const [historyOffset, setHistoryOffset] = useState(0);
  const [theme, setTheme] = useState("");
  const [picked, setPicked] = useState("");
  const [marker, setMarker] = useState<Marker | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [saved, setSaved] = useState<ThemeMembershipVersion | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<Save | null>(null);
  const themes = useApi<{ data: { items: Theme[]; has_more: boolean } }>(`${ROOT}?offset=${offset}`, { enabled: open });
  const read = useApi<{ data: VersionRead }>(
    `${ROOT}/${encodeURIComponent(theme)}/membership?offset=${historyOffset}`,
    { enabled: open && !!theme },
  );
  const data = read.data?.data?.theme_subject_id === theme ? read.data.data : null;
  const current = read.loading && saved?.theme_subject_id === theme ? saved : data?.current;
  const versions = [...new Map([...(current ? [current] : []), ...(data?.items ?? [])]
    .map(row => [row.version_id, row])).values()];
  const selected = versions.find(row => row.version_id === picked) ?? current;
  useEffect(() => {
    try {
      const old = JSON.parse(sessionStorage.getItem(RECOVERY) ?? "null") as Marker | null;
      if (old?.theme_subject_id && /^console-theme-[a-f0-9-]{36}$/.test(old.request_id)) {
        setMarker(old); setTheme(old.theme_subject_id);
      }
    } catch { /* A valid in-memory request can still be checked. */ }
  }, []);

  function clearRecovery() {
    pending.current = null; setMarker(null); setReceipt(null); setError("");
    try { sessionStorage.removeItem(RECOVERY); } catch { /* The current session still clears it. */ }
  }
  function recorded(version: ThemeMembershipVersion) {
    setSaved(version); setTheme(version.theme_subject_id); setPicked(version.version_id);
    clearRecovery(); read.refresh();
  }
  async function saveExact(body: Save) {
    setBusy(true); setError("");
    try {
      const { data } = await postApi<{ data: ThemeMembershipVersion }>(`${ROOT}/membership`, body);
      if (data.theme_subject_id !== body.theme_subject_id ||
        data.expected_version_id !== body.expected_version_id || data.confirmed_by !== "user" ||
        JSON.stringify(data.instrument_ids) !== JSON.stringify([...body.instrument_ids].sort())) throw new Error();
      recorded(data);
    } catch { setError("Save outcome is unconfirmed. Check the exact receipt."); }
    finally { setBusy(false); }
  }
  function saveMembers(instrument_ids: string[]) {
    if (!data || read.error || pending.current || marker || busy) return;
    const next = { theme_subject_id: theme, expected_version_id: current?.version_id ?? null,
      request_id: `console-theme-${crypto.randomUUID()}` };
    const body: Save = { ...next, instrument_ids, confirmed: true };
    pending.current = body; setMarker(next);
    try { sessionStorage.setItem(RECOVERY, JSON.stringify(next)); } catch { /* Exact retry stays in memory. */ }
    void saveExact(body);
  }
  async function checkReceipt() {
    if (!marker) return;
    setBusy(true); setError("");
    try {
      const { data } = await postApi<{ data: Receipt }>(`${ROOT}/membership-receipt`, marker);
      if (data.status === "RECORDED" && data.version?.theme_subject_id === marker.theme_subject_id
        && data.version.expected_version_id === marker.expected_version_id) recorded(data.version);
      else setReceipt(data);
    } catch { setError("The exact receipt could not be read."); }
    finally { setBusy(false); }
  }
  return <Disclosure title="Saved Theme Membership" variant="compact" onToggle={setOpen}>
    {marker && <ActionGroup>
      <Button disabled={busy} onClick={() => { void checkReceipt(); }}>Check Membership Save Receipt</Button>
      {receipt?.status === "NOT_FOUND" && pending.current && <Button disabled={busy} onClick={() => {
        if (pending.current) void saveExact(pending.current);
      }}>Retry Exact Membership Save</Button>}
      {(receipt?.status === "CONFLICT" || (receipt?.status === "NOT_FOUND" && !pending.current)) &&
        <Button disabled={busy} onClick={() => { clearRecovery(); setSaved(null); read.refresh(); }}>Read Current Membership</Button>}
      {receipt && <p role="status">Receipt status · {receipt.status}</p>}
    </ActionGroup>}
    {error && <ErrorNote>{error}</ErrorNote>}
    {themes.error && <><ErrorNote>Saved Themes are unavailable.</ErrorNote><Button onClick={themes.refresh}>Retry Saved Themes</Button></>}
    {!themes.loading && !themes.error && themes.data?.data.items.length === 0 && <Empty>No active Theme Research Subject is saved.</Empty>}
    <FormField label="Theme Research Subject" required><Select required disabled={!!marker} value={theme} onChange={event => {
      setTheme(event.target.value); setHistoryOffset(0); setPicked(""); setSaved(null); setError("");
    }}><option value="">Choose a Theme</option>{themes.data?.data.items.map(item =>
      <option key={item.theme_subject_id} value={item.theme_subject_id}>{item.title}</option>
    )}</Select></FormField>
    {(offset > 0 || themes.data?.data.has_more) && <Paginator step={100} offset={offset}
      hasMore={themes.data?.data.has_more ?? false} onOffsetChange={setOffset} />}
    {read.error && theme && <><ErrorNote>Saved membership is unavailable.</ErrorNote><Button onClick={read.refresh}>Retry Membership</Button></>}
    {data && <>
      {saved && <p role="status">Membership saved · {formatDate(saved.created_at)}</p>}
      {versions.length > 0 && <ActionGroup>
        <FormField label="Membership Version"><Select value={selected?.version_id ?? ""} disabled={!!marker}
          onChange={event => setPicked(event.target.value)}>{versions.map(version =>
            <option value={version.version_id} key={version.version_id}>{formatDate(version.created_at)} · {version.instrument_ids.length} members · {shortId(version.version_id)}</option>
          )}</Select></FormField>
        <Button disabled={!selected || !!marker} onClick={() => { if (selected) onUse(selected); }}>Use Saved Membership</Button>
      </ActionGroup>}
      {(historyOffset > 0 || data.has_more) && <Paginator step={100} offset={historyOffset}
        hasMore={data.has_more} onOffsetChange={setHistoryOffset} />}
      {selected && <p>{selected.instrument_ids.length ? selected.instrument_ids.map(shortId).join(", ") : "Empty membership"}</p>}
      {data.status === "active" && <MembershipEditor key={current?.version_id ?? theme}
        saved={current?.instrument_ids ?? []} holdings={holdings} locked={!!marker || busy || read.loading || !!read.error}
        onSave={saveMembers} />}
    </>}
  </Disclosure>;
}

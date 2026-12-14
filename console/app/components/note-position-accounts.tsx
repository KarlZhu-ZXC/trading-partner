"use client";

import { displayCode } from "../lib/display-code";
import { useEffect, useRef, useState } from "react";
import { getJson } from "../lib/api";
import { samePositionAccount, type PositionAccount } from "../lib/note-position-preview";
import { Button, FormActions, FormField, Input, Select } from "./ui";

export function useNotePositionAccounts(
  revision: string, instrumentId: string | null, setError: (message: string | null) => void,
) {
  const [accounts, setAccounts] = useState<PositionAccount[]>([]);
  const [snapshot, setSnapshot] = useState("");
  const account = accounts.find(item => item.snapshot_id === snapshot);
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  function selectSnapshot(id: string) {
    request.current?.abort();
    setLoading(false);
    setSnapshot(id);
  }

  async function loadAccounts(through: string) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true); setError(null);
    try {
      const query = through ? `?${new URLSearchParams({ through })}` : "";
      const { data } = await getJson(
        `/api/note-desk/${encodeURIComponent(revision)}/position-context${query}`, controller.signal,
      ) as { data: { note_revision_id: string; instrument_id: string; through?: string; accounts: PositionAccount[] } };
      if (controller.signal.aborted) return;
      if (data.note_revision_id !== revision || data.instrument_id !== instrumentId
        || (data.through ?? "") !== through || !Array.isArray(data.accounts)) throw new Error("账户上下文范围不匹配");
      const returned = data.accounts.find(item => item.snapshot_id === snapshot);
      if (account && returned && !samePositionAccount(account, returned)) {
        setError("重读的账户事实与已选快照不一致。原快照、结果及输入已保留，可重试。");
        return;
      }
      setAccounts(account && !returned ? [account, ...data.accounts] : data.accounts);
      if (!snapshot && data.accounts.length === 1) setSnapshot(data.accounts[0].snapshot_id);
      if (!data.accounts.length) setError("没有可读的账户快照；不能据此判断为空仓。");
    } catch {
      if (!controller.signal.aborted) setError("账户快照读取失败。当前选择与输入保留，可重试。");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  return { accounts, account, snapshot, loading, loadAccounts, selectSnapshot };
}

export function NotePositionAccountLookup({ label, button, loading, onLoad }: {
  label: string; button: string; loading: boolean; onLoad: (through: string) => Promise<void>;
}) {
  const [through, setThrough] = useState("");
  return <FormActions>
    <FormField label={label}><Input type="date" value={through} onChange={event => setThrough(event.target.value)} /></FormField>
    <Button disabled={loading} onClick={() => { void onLoad(through); }}>{loading ? "正在读取快照…" : button}</Button>
  </FormActions>;
}

export function NotePositionAccountSelect({ label, descriptionId, accounts, snapshot, onChange }: {
  label: string; descriptionId?: string; accounts: PositionAccount[]; snapshot: string;
  onChange: (snapshot: string) => void;
}) {
  return <FormField label={label} required>
    <Select required aria-describedby={descriptionId} value={snapshot} onChange={event => onChange(event.target.value)}>
      <option value="">请选择账户</option>
      {accounts.map(item => <option key={item.snapshot_id} value={item.snapshot_id}>
        {displayCode(item.provider)} · {displayCode(item.environment, "未知")} · {item.account_ref} · {item.currency} · {item.account_as_of}
      </option>)}
    </Select>
  </FormField>;
}

"use client";

import { useEffect, useRef, useState } from "react";
import { useAccountLabel } from "../components/account-aliases";
import { MultiSelectAutosuggest } from "../components/multi-select-autosuggest";
import { formatDate } from "../components/ui";
import { postApi } from "../lib/api";

type Row = Record<string, unknown>;

export type SavedAccountIdentity = { snapshot_id: string; account_ref: string; provider: string; environment: string };
export type SavedAccountSource = SavedAccountIdentity & { account_as_of: string };

export function accountIdentity(row: Row): SavedAccountIdentity {
  return { snapshot_id: String(row.snapshot_id), account_ref: String(row.account_ref),
    provider: String(row.provider), environment: String(row.environment) };
}

export function SavedSnapshotsSelect({ accounts, value, onChange }: { accounts: Row[]; value: string[]; onChange: (ids: string[]) => void }) {
  const accountLabel = useAccountLabel();
  return <MultiSelectAutosuggest label="Saved Account Snapshots" required closeOnSelect placeholder="Choose accounts"
    options={accounts.filter(row => typeof row.snapshot_id === "string").map(row => ({
      value: String(row.snapshot_id), label: accountLabel(row), description: formatDate(row.account_as_of),
    }))} value={value} onChange={onChange} />;
}

export function useScopedRead<T extends { execution_effect: false }, S>(
  route: string, matches: (data: T, scope: S) => boolean,
) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<T | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  function clear() {
    active.current?.abort(); setBusy(false); setResult(null); setError("");
  }
  async function run(scope: S, { keepResult = false } = {}) {
    active.current?.abort();
    if (!keepResult) setResult(null);
    setError("");
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    try {
      const { data } = await postApi<{ data: T }>(route, scope, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (data?.execution_effect !== false || !matches(data, scope)) throw new Error();
      setResult(data);
    } catch {
      if (!controller.signal.aborted) setError("This comparison could not be verified.");
    } finally { if (!controller.signal.aborted) setBusy(false); }
  }
  return { clear, run, busy, error, result };
}

"use client";

import { useEffect, useState } from "react";
import type { SavedItem } from "../lib/saved-workspace";
import { LinkButton } from "./ui";

type Identity = Pick<SavedItem, "kind" | "instrument_id" | "ref" | "provider" | "account_ref">;

function signature(row: Identity) {
  if (!row.ref || !row.instrument_id || !["note", "decision", "trade"].includes(row.kind)) return "";
  if (row.kind === "trade" && (!row.provider || !row.account_ref)) return "";
  return JSON.stringify([row.kind, row.instrument_id, row.ref,
    ...(row.kind === "trade" ? [row.provider, row.account_ref] : [])]);
}

async function fingerprint(value: string) {
  if (!value || !globalThis.crypto?.subtle) return "";
  const bytes = new TextEncoder().encode("chart-event-v1:" + value);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}

// Never put an account or a provider transaction identity in a URL.
export function ChartRecordLink({ item, label }: { item: Identity; label: string }) {
  const key = signature(item);
  const [bound, setBound] = useState<{ key: string; hash: string }>();
  useEffect(() => {
    let active = true;
    void fingerprint(key).then(hash => { if (active) setBound({ key, hash }); }).catch(() => {});
    return () => { active = false; };
  }, [key]);
  if (!key || !item.instrument_id) return null;
  const hash = bound?.key === key && bound.hash ? "&event=" + bound.hash : "";
  return <LinkButton size="sm" wrap href={"/charts?instrument_id=" + encodeURIComponent(item.instrument_id) + hash}>
    {label}
  </LinkButton>;
}

export function useChartSource(items: SavedItem[]) {
  const [target, setTarget] = useState<{ key: string; matched: boolean }>();
  const [hash, setHash] = useState("");
  useEffect(() => {
    const token = new URLSearchParams(window.location.search).get("event");
    if (token && /^[a-f0-9]{64}$/.test(token)) setHash(token);
  }, []);
  const keys = items.map(signature);
  const serialized = JSON.stringify(keys);
  useEffect(() => {
    if (!hash) return;
    let active = true;
    const signatures: string[] = JSON.parse(serialized);
    void Promise.all(signatures.map(fingerprint)).then(values => {
      if (!active) return;
      const found = values.indexOf(hash);
      const key = found >= 0 && found === values.lastIndexOf(hash) ? signatures[found] : "";
      setTarget({ key, matched: Boolean(key) });
    }).catch(() => { if (active) setTarget({ key: "", matched: false }); });
    return () => { active = false; };
  }, [hash, serialized]);
  return {
    requested: Boolean(hash), missing: Boolean(hash && target && !target.matched),
    matches: (item: Identity) => Boolean(target?.matched && target.key === signature(item)),
  };
}

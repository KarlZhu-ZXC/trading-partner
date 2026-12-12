"use client";

import { useEffect, useSyncExternalStore } from "react";

// Lives solely in this document. The rail can offer a symbol; the owner inserts it explicitly.
const targets = new Map<symbol, { instrument: string; source: string }>();
const subscribers = new Set<() => void>();
const notify = () => subscribers.forEach(listener => listener());
function subscribe(listener: () => void) {
  subscribers.add(listener);
  return () => { subscribers.delete(listener); };
}
export function useReadingTarget(instrument: string | undefined | null, source: string) {
  useEffect(() => {
    const key = Symbol();
    targets.set(key, { instrument: instrument ?? "", source });
    notify();
    return () => { targets.delete(key); notify(); };
  }, [instrument, source]);
}
export function useActiveTarget() {
  return useSyncExternalStore(subscribe, () => Array.from(targets.values()).at(-1), () => undefined);
}

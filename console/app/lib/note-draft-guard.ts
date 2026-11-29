"use client";

import { createContext, useContext, useEffect, useRef } from "react";
import { protectEvidenceImpactHistory } from "./evidence-impact-history-guard";

// Only opaque identities live here. Draft text and account facts stay in component memory.
const dirtyReaders = new Map<symbol, symbol | null>();
let releaseHistory: (() => void) | null = null;
export const NoteDraftScope = createContext<symbol | null>(null);
export function confirmNoteDraftDiscard(scope?: symbol): boolean {
  const hasDrafts = scope === undefined ? dirtyReaders.size > 0 : [...dirtyReaders.values()].includes(scope);
  return !hasDrafts || window.confirm("尚有未保存的笔记分析或结论。离开会丢失这些草稿，仍要继续吗？");
}
function beforeUnload(event: BeforeUnloadEvent) {
  if (dirtyReaders.size) { event.preventDefault(); event.returnValue = ""; }
}
function beforeNavigation(event: MouseEvent) {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  const link = (event.target as Element | null)?.closest("a");
  if (!link || link.target === "_blank" || link.hasAttribute("download")) return;
  const destination = new URL(link.href, window.location.href);
  if (destination.href === window.location.href || (destination.pathname === window.location.pathname && destination.search === window.location.search)) return;
  if (!confirmNoteDraftDiscard()) { event.preventDefault(); event.stopPropagation(); }
}
export function useNoteDraftGuard(dirty: boolean) {
  const identity = useRef(Symbol("note-draft"));
  const scope = useContext(NoteDraftScope);
  useEffect(() => {
    const id = identity.current;
    if (dirty) dirtyReaders.set(id, scope);
    if (dirtyReaders.size) {
      window.addEventListener("beforeunload", beforeUnload);
      document.addEventListener("click", beforeNavigation, true);
      releaseHistory ??= protectEvidenceImpactHistory(() => confirmNoteDraftDiscard());
    }
    return () => {
      dirtyReaders.delete(id);
      if (!dirtyReaders.size) {
        window.removeEventListener("beforeunload", beforeUnload);
        document.removeEventListener("click", beforeNavigation, true);
        releaseHistory?.();
        releaseHistory = null;
      }
    };
  }, [dirty, scope]);
}

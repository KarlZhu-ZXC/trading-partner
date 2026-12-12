"use client";

import { useEffect, useRef } from "react";
import { protectEvidenceImpactHistory } from "./evidence-impact-history-guard";

// Only opaque identities are shared. Source text and draft content stay in component memory.
const drafts = new Map<symbol, string>();
let releaseHistory: (() => void) | null = null;
export function confirmResearchDraftDiscard(except?: symbol): boolean {
  const warnings = [...drafts].filter(([key]) => key !== except).map(([, message]) => message);
  return !warnings.length || window.confirm([...new Set(warnings)].join("\n\n"));
}
function beforeUnload(event: BeforeUnloadEvent) { if (drafts.size) { event.preventDefault(); event.returnValue = ""; } }
function beforeNavigation(event: MouseEvent) {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  const link = (event.target as Element | null)?.closest("a");
  if (!link || link.target === "_blank" || link.hasAttribute("download")) return;
  const destination = new URL(link.href, window.location.href);
  if (destination.href === window.location.href || (destination.pathname === window.location.pathname && destination.search === window.location.search)) return;
  if (!confirmResearchDraftDiscard()) { event.preventDefault(); event.stopPropagation(); }
}
export function useResearchDraftGuard(dirty: boolean, warning: string) {
  const identity = useRef(Symbol("research-draft"));
  useEffect(() => {
    const id = identity.current;
    if (dirty) drafts.set(id, warning);
    if (drafts.size) {
      window.addEventListener("beforeunload", beforeUnload); document.addEventListener("click", beforeNavigation, true);
      releaseHistory ??= protectEvidenceImpactHistory(confirmResearchDraftDiscard);
    }
    return () => {
      drafts.delete(id);
      if (!drafts.size) {
        window.removeEventListener("beforeunload", beforeUnload); document.removeEventListener("click", beforeNavigation, true);
        releaseHistory?.(); releaseHistory = null;
      }
    };
  }, [dirty, warning]);
  return identity.current;
}

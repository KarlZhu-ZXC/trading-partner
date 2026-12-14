"use client";

import { useEffect, useRef } from "react";
import { protectEvidenceImpactHistory as protectDraftHistory } from "./evidence-impact-history-guard";

// Share only opaque draft identities and uncertainty, never private draft content.
const drafts = new Map<symbol, { uncertain: boolean; description: string }>();
let releaseHistory: (() => void) | null = null;

export function confirmJournalDraftDiscard(): boolean {
  if (!drafts.size) return true;
  const entries = [...drafts.values()];
  return window.confirm(entries.some(entry => entry.uncertain)
    ? "保存结果尚未确认。离开将丢失原始重试请求。再次记录前请先查看保存的历史记录。离开此页面？"
    : `存在未保存 ${entries.map(entry => entry.description).join(" or ")}。是否离开此页面并丢弃此草稿？`);
}
function beforeUnload(event: BeforeUnloadEvent) {
  if (drafts.size) { event.preventDefault(); event.returnValue = ""; }
}
function beforeNavigation(event: MouseEvent) {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  const link = (event.target as Element | null)?.closest("a");
  if (!link || link.target === "_blank" || link.hasAttribute("download")) return;
  const destination = new URL(link.href, window.location.href);
  // Journal tabs keep the editor mounted and must remain available during recovery.
  if (destination.pathname === window.location.pathname && destination.search === window.location.search) return;
  if (!confirmJournalDraftDiscard()) { event.preventDefault(); event.stopPropagation(); }
}

export function useJournalDraftGuard(dirty: boolean, uncertain = false, description = "决策或执行复核") {
  const identity = useRef(Symbol("journal-draft"));
  useEffect(() => {
    const id = identity.current;
    if (dirty) drafts.set(id, { uncertain, description });
    if (drafts.size) {
      window.addEventListener("beforeunload", beforeUnload);
      document.addEventListener("click", beforeNavigation, true);
      const { pathname, search } = window.location;
      releaseHistory ??= protectDraftHistory(() => (
        window.location.pathname === pathname && window.location.search === search
      ) || confirmJournalDraftDiscard());
    }
    return () => {
      drafts.delete(id);
      if (!drafts.size) {
        window.removeEventListener("beforeunload", beforeUnload);
        document.removeEventListener("click", beforeNavigation, true);
        releaseHistory?.(); releaseHistory = null;
      }
    };
  }, [dirty, uncertain, description]);
}

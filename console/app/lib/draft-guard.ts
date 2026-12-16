"use client";

import { createContext, useContext, useEffect, useRef, type RefObject } from "react";
import { protectDraftHistory } from "./draft-history";

type Area = "notes" | "journal" | "research" | "agenda" | "portfolio" | "charts";
type Draft = {
  area: Area;
  warning: string;
  scope?: symbol | null;
  handingOff?: RefObject<boolean>;
};

// Only UI warnings and opaque identities are shared. Editors own all draft content.
const drafts = new Map<symbol, Draft>();
export const NoteDraftScope = createContext<symbol | null>(null);

function confirmDiscard(affected: (draft: Draft, id: symbol) => boolean) {
  const warnings = new Set<string>();
  for (const [id, draft] of drafts) {
    if (affected(draft, id)) warnings.add(draft.warning);
  }
  return !warnings.size || window.confirm([...warnings].join("\n\n"));
}

export function confirmDraftDiscard(area: Area) {
  return confirmDiscard(draft => draft.area === area);
}

export function confirmNoteDraftDiscard(scope?: symbol) {
  return confirmDiscard(draft => draft.area === "notes" && (scope === undefined || scope === draft.scope));
}

export function confirmResearchDraftDiscard(except?: symbol) {
  return confirmDiscard((draft, id) => draft.area === "research" && id !== except);
}

function beforeUnload(event: BeforeUnloadEvent) {
  if (![...drafts.values()].some(draft => !draft.handingOff?.current)) return;
  event.preventDefault();
  event.returnValue = "";
}

function samePage(from: URL, to: URL) {
  return from.origin === to.origin && from.pathname === to.pathname && from.search === to.search;
}

function beforeNavigation(event: MouseEvent) {
  if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
  if (!link || link.target === "_blank" || link.hasAttribute("download")) return;
  const from = new URL(window.location.href), to = new URL(link.href, from);
  if (from.href === to.href || confirmDiscard(draft => draft.area === "charts" || !samePage(from, to))) return;
  event.preventDefault();
  event.stopPropagation();
}

function beforeTraversal(previous: string) {
  // Journal and portfolio tabs keep the editor mounted during hash-only navigation.
  const same = samePage(new URL(previous), new URL(window.location.href));
  return confirmDiscard(draft => !same || (draft.area !== "journal" && draft.area !== "portfolio"));
}

let releaseHistory: (() => void) | undefined;

export function useDraftGuard(dirty: boolean, { area, warning, scope, handingOff }: Draft) {
  const identity = useRef(Symbol("draft"));
  useEffect(() => {
    if (!dirty) return;
    const id = identity.current;
    drafts.set(id, { area, warning, scope, handingOff });
    if (drafts.size === 1) {
      window.addEventListener("beforeunload", beforeUnload);
      document.addEventListener("click", beforeNavigation, true);
      releaseHistory = protectDraftHistory(beforeTraversal);
    }
    return () => {
      drafts.delete(id);
      if (drafts.size) return;
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("click", beforeNavigation, true);
      releaseHistory?.();
      releaseHistory = undefined;
    };
  }, [dirty, area, warning, scope, handingOff]);
  return identity.current;
}

export function useNoteDraftGuard(dirty: boolean) {
  const scope = useContext(NoteDraftScope);
  useDraftGuard(dirty, { area: "notes", scope, warning: "尚有未保存的笔记分析或结论。离开会丢失这些草稿，仍要继续吗？" });
}

export function useResearchDraftGuard(dirty: boolean, warning: string) {
  return useDraftGuard(dirty, { area: "research", warning });
}

export function useJournalDraftGuard(dirty: boolean, uncertain = false, description = "决策或执行复核") {
  useDraftGuard(dirty, {
    area: "journal",
    warning: uncertain
      ? "保存结果尚未确认。离开后无法用原请求重试，再次记录前请先核对保存历史。仍要离开吗？"
      : `${description}尚未保存。要离开并放弃草稿吗？`,
  });
}

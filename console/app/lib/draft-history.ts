type HistoryBoundary = { handler: ((event: PopStateEvent) => void) | null };
type HistoryWindow = Window & { __tradingPartnerDraftHistory?: HistoryBoundary };

// This inert dispatcher must register before Next hydration. A window popstate
// event is at-target; later capture listeners cannot outrank earlier listeners.
export const draftHistoryBoundaryScript = `
  window.__tradingPartnerDraftHistory = { handler: null };
  window.addEventListener("popstate", function(event) {
    var boundary = window.__tradingPartnerDraftHistory;
    if (boundary && boundary.handler) boundary.handler(event);
  }, true);
`;
export function ensureDraftHistoryBoundary(target: Window): HistoryBoundary {
  const host = target as HistoryWindow;
  if (host.__tradingPartnerDraftHistory) return host.__tradingPartnerDraftHistory;
  const boundary: HistoryBoundary = { handler: null };
  target.addEventListener("popstate", (event) => boundary.handler?.(event), { capture: true });
  host.__tradingPartnerDraftHistory = boundary;
  return boundary;
}

type NavigationHistory = EventTarget & { currentEntry: { index: number } | null };

/** Protect a live in-memory draft before Next restores another history entry. */
export function protectDraftHistory(allowLeave: (previous: string) => boolean, target: Window = window): () => void {
  const navigation = (target as Window & { navigation?: NavigationHistory }).navigation;
  const index = () => {
    const value = navigation?.currentEntry?.index;
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
  };
  const current = () => ({ index: index(), url: target.location.href, state: target.history.state as unknown });
  let protectedEntry = current();
  let restoring = false;
  function onEntryChange(event: Event) {
    // Subject/module URL replacements belong to the current draft. A traversal
    // must keep the original entry until its user decision has been handled.
    const type = (event as Event & { navigationType?: string }).navigationType;
    if (!restoring && (type === "replace" || type === "push")) protectedEntry = current();
  }
  function onPopState(event: PopStateEvent) {
    const destination = index();
    if (restoring) {
      event.stopImmediatePropagation();
      if (destination === protectedEntry.index) restoring = false;
      else if (destination !== null && protectedEntry.index !== null) target.history.go(protectedEntry.index - destination);
      return;
    }
    // Synthetic popstate events for same-entry Research URL updates do not leave
    // the draft and must continue through the existing page listeners.
    if ((destination !== null && destination === protectedEntry.index) || target.location.href === protectedEntry.url) return;
    if (allowLeave(protectedEntry.url)) { protectedEntry = current(); return; }
    event.stopImmediatePropagation();
    if (destination !== null && protectedEntry.index !== null) {
      restoring = true;
      target.history.go(protectedEntry.index - destination);
    } else {
      // Legacy browsers lack entry indices. Preserve the draft and exact Next
      // state; restoring with pushState can discard forward history entries.
      target.history.pushState(protectedEntry.state, "", protectedEntry.url);
    }
  }
  navigation?.addEventListener("currententrychange", onEntryChange);
  const boundary = ensureDraftHistoryBoundary(target);
  boundary.handler = onPopState;
  return () => {
    navigation?.removeEventListener("currententrychange", onEntryChange);
    if (boundary.handler === onPopState) boundary.handler = null;
  };
}

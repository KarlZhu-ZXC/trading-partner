type HistoryBoundary = { handler: ((event: PopStateEvent) => void) | null };
type HistoryWindow = Window & { __tradingPartnerEvidenceHistory?: HistoryBoundary };

// This inert dispatcher must register before Next hydration. A window popstate
// event is at-target; later capture listeners cannot outrank earlier listeners.
export const evidenceImpactHistoryBoundaryScript = `
  window.__tradingPartnerEvidenceHistory = { handler: null };
  window.addEventListener("popstate", function(event) {
    var boundary = window.__tradingPartnerEvidenceHistory;
    if (boundary && boundary.handler) boundary.handler(event);
  }, true);
`;
export function ensureEvidenceHistoryBoundary(target: Window): HistoryBoundary {
  const host = target as HistoryWindow;
  if (host.__tradingPartnerEvidenceHistory) return host.__tradingPartnerEvidenceHistory;
  const boundary: HistoryBoundary = { handler: null };
  target.addEventListener("popstate", (event) => boundary.handler?.(event), { capture: true });
  host.__tradingPartnerEvidenceHistory = boundary;
  return boundary;
}
export function setEvidenceHistoryHandler(target: Window, handler: (event: PopStateEvent) => void): () => void {
  const boundary = ensureEvidenceHistoryBoundary(target);
  boundary.handler = handler;
  return () => { if (boundary.handler === handler) boundary.handler = null; };
}

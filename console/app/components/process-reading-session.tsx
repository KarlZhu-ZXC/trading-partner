"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import { authenticatedFetch } from "../lib/api";
import { processAnchorKey, type ProcessAnchor } from "../lib/investment-process";
import { decodeReadingCursor, isSessionId, matchesRange, orderedRange, readingScopeKey, type ReadingCursor, type ReadingItem, type ReadingRange, type ReadingScope, type ReadingSection, type RangeSort } from "../lib/process-reading-range";
import { InvestmentProcessEntry } from "./investment-process-entry";
import { ActionGroup, Button, Card, ErrorNote, FormField, Select } from "./ui";

const Reader = dynamic(() => import("./investment-process"));
const base = "/api/investment-process/sessions";

export function ProcessReadingSession({ scope, items, ready, onRestore, onReturn, onCheck }: {
  scope: ReadingScope; items: ReadingItem[]; ready: boolean;
  onRestore: (scope: ReadingScope) => void; onReturn: (anchor: ProcessAnchor) => void; onCheck: () => void;
}) {
  const key = `trading-partner:reading-position:${scope.mode}`;
  const [sort, setSort] = useState<RangeSort>("newest");
  const [range, setRange] = useState<ReadingRange | null>(null);
  const [cursor, setCursor] = useState<ReadingCursor | null>(null);
  const [returnPosition, setReturnPosition] = useState<{ anchor: ProcessAnchor; scopeKey: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const active = useRef<AbortController | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const fallbackFocus = useRef<HTMLElement>(null);
  const place = useRef<ReadingCursor | null>(null);
  const ordered = orderedRange(items, sort);
  const anchor = range && cursor ? range.anchors[cursor.index] : null;
  const scopeKey = readingScopeKey({ ...scope, sort });
  const hasChanged = range && ready && (JSON.stringify(range.anchors.map(processAnchorKey)) !== JSON.stringify(ordered.anchors.map(processAnchorKey))
    || scopeKey !== readingScopeKey(range.scope));
  const returnKey = processAnchorKey(returnPosition?.anchor);
  const fallback = !range && returnPosition && !items.some(item => processAnchorKey(item.anchor) === returnKey)
    ? returnPosition : null;
  const restoredList = ready && fallback?.scopeKey === scopeKey;

  useEffect(() => {
    if (restoredList && document.activeElement === document.body) fallbackFocus.current?.focus();
  }, [restoredList]);

  useEffect(() => {
    try {
      const saved = decodeReadingCursor(sessionStorage.getItem(key));
      place.current = saved; setCursor(saved);
    } catch { setMessage("This tab cannot restore its last reading position."); }
    return () => { active.current?.abort(); };
  }, [key]);

  const remember = useCallback((next: ReadingCursor | null) => {
    place.current = next; setCursor(next);
    try {
      if (next) sessionStorage.setItem(key, JSON.stringify(next));
      else sessionStorage.removeItem(key);
    } catch { setMessage("This tab cannot retain the position after a reload."); }
  }, [key]);

  async function load(resume: boolean) {
    if (active.current || (resume ? !cursor : !ready || !ordered.anchors.length)) return;
    const controller = new AbortController();
    active.current = controller; setBusy(true); setMessage("");
    try {
      const response = await authenticatedFetch(resume ? `${base}/${cursor!.id}/read` : base, {
        method: "POST", signal: controller.signal, cache: "no-store",
        ...(!resume ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scope: { ...scope, sort }, anchors: ordered.anchors }) } : {}),
      });
      if (controller.signal.aborted) return;
      if (resume && response.status === 404) {
        setRange(null); remember(null); setMessage("This reading session expired. Start a new range from the current list."); return;
      }
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (controller.signal.aborted) return;
      const result = resume ? data : { session_id: data.session_id, scope: { ...scope, sort }, anchors: ordered.anchors };
      const id = resume ? cursor!.id : data.session_id;
      if (!matchesRange(result, id, scope.mode)) throw new Error();
      const previousKey = anchor ? processAnchorKey(anchor) : null;
      const index = resume ? cursor!.index : Math.max(0, result.anchors.findIndex(item => processAnchorKey(item) === previousKey));
      if (index >= result.anchors.length) throw new Error();
      const prior = cursor?.id;
      setRange(result); setSort(result.scope.sort);
      setReturnPosition(null);
      if (resume) onRestore(result.scope);
      remember({ id, index, section: resume ? cursor!.section : "basis" });
      if (!resume && prior && prior !== id) void authenticatedFetch(`${base}/${prior}/close`, { method: "POST" }).catch(() => {});
    } catch { if (!controller.signal.aborted) setMessage("The reading range could not be verified. Retry when the local Console is available."); }
    finally { if (!controller.signal.aborted) { active.current = null; setBusy(false); } }
  }

  const scrollToPlace = useCallback(() => {
    const current = place.current;
    if (!current) return;
    const target = current.section === "basis" ? host.current : host.current?.querySelector<HTMLElement>(`[data-reading-section="${current.section}"]`);
    (target ?? host.current)?.scrollIntoView({ block: "start" });
  }, []);
  useEffect(() => {
    if (!range || !anchor || !cursor) return;
    let frame = 0;
    const track = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const nodes = Array.from(host.current?.querySelectorAll<HTMLElement>("[data-reading-section]") ?? []);
        if (!nodes.length || !place.current || !host.current) return;
        const bounds = host.current.getBoundingClientRect();
        if (bounds.bottom < 100 || bounds.top > 100) return;
        const section = nodes.filter(node => node.getBoundingClientRect().top <= 120).at(-1)?.dataset.readingSection as ReadingSection | undefined;
        if (section && section !== place.current.section) remember({ ...place.current, section });
      });
    };
    window.addEventListener("scroll", track, { passive: true });
    return () => { cancelAnimationFrame(frame); window.removeEventListener("scroll", track); };
  }, [range, anchor, cursor?.index, remember]);

  function move(delta: number) {
    if (!cursor || !range) return;
    const index = cursor.index + delta;
    if (index >= 0 && index < range.anchors.length) remember({ id: cursor.id, index, section: "basis" });
  }
  function leave() {
    if (range && anchor) {
      setReturnPosition({ anchor, scopeKey: readingScopeKey(range.scope) });
      onRestore(range.scope); onReturn(anchor);
    }
    setRange(null);
  }
  async function end() {
    const id = cursor?.id;
    if (!id || !isSessionId(id) || active.current) return;
    const controller = new AbortController();
    active.current = controller; setBusy(true);
    try {
      const response = await authenticatedFetch(`${base}/${id}/close`, { method: "POST", signal: controller.signal });
      if (!response.ok) throw new Error();
      if (!controller.signal.aborted) { leave(); remember(null); setMessage(""); }
    } catch { if (!controller.signal.aborted) setMessage("Could not close this reading range. Retry to release it."); }
    finally { if (!controller.signal.aborted) { active.current = null; setBusy(false); } }
  }
  return <div ref={host} role="region" aria-label="Continuous Review">
    {message && <ErrorNote>{message}</ErrorNote>}
    {range && anchor && cursor ? <Card title="连续回看">
      <p role="status">第 {cursor.index + 1} / {range.anchors.length} 项 · {range.scope.mode === "notes" ? "笔记版本" : "已存成交"} · {range.scope.sort === "newest" ? "从新到旧" : "从旧到新"}</p>
      <ActionGroup>
        <Button disabled={busy || cursor.index === 0} onClick={() => move(-1)}>上一项</Button>
        <Button disabled={busy || cursor.index + 1 >= range.anchors.length} onClick={() => move(1)}>下一项</Button>
        <Button disabled={busy} onClick={leave}>返回列表</Button>
        <Button disabled={busy} onClick={() => { void end(); }}>结束回看</Button>
        <Button disabled={busy || !ready} onClick={onCheck}>核对已存列表</Button>
      </ActionGroup>
      {hasChanged && <><p role="status">当前列表已变化。本次回看保留原有条目和顺序。</p>
        <Button disabled={busy || !ordered.anchors.length} onClick={() => { void load(false); }}>使用当前列表</Button></>}
      <Reader key={processAnchorKey(anchor)} anchor={anchor} onReady={scrollToPlace} />
    </Card> : <ActionGroup>
      <FormField label="回看顺序"><Select value={sort} onChange={event => setSort(event.target.value as RangeSort)}><option value="newest">从新到旧</option><option value="oldest">从旧到新</option></Select></FormField>
      {cursor ? <><Button disabled={busy} onClick={() => { void load(true); }}>继续上次回看</Button>
        <Button disabled={busy} onClick={() => { void end(); }}>结束回看</Button></> :
        <Button disabled={busy || !ready || !ordered.anchors.length} onClick={() => { void load(false); }}>开始连续回看</Button>}
      {ordered.total > ordered.anchors.length && <small>First {ordered.anchors.length} of {ordered.total} items in this order.</small>}
    </ActionGroup>}
    {fallback && <section ref={fallbackFocus} tabIndex={-1} aria-label="Original Review Item">
      {restoredList && <p role="status">The original {fallback.anchor.kind === "note" ? "note revision" : "fill"} is outside the current list.</p>}
      <InvestmentProcessEntry anchor={fallback.anchor} />
    </section>}
  </div>;
}

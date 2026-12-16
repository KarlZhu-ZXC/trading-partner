"use client";

import { useLayoutEffect, type RefObject } from "react";

// Keep browser focus scrolling, deep links and explicit reading jumps on one inset.
export function useHeaderInset(header: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const node = header.current;
    if (!node) return;
    const root = document.documentElement;
    const measure = () => root.style.setProperty("--header-inset", Math.ceil(node.getBoundingClientRect().height) + "px");
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--header-inset");
    };
  }, [header]);
}

export function reveal(target: HTMLElement | null | undefined, block: ScrollLogicalPosition = "start") {
  if (!target?.isConnected) return;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block, inline: "nearest", behavior: "instant" });
}

// Only explicit navigation starts a new reading position. Native Back still restores history.
let nextPage: string | null = null;
export function startPage(path: string) {
  nextPage = path;
}

// Keep only a random handle in history. Never persist account filters or notes.
const positions = new Map<string, number>();
export function usePageEntry() {
  useLayoutEffect(() => {
    if (nextPage === location.pathname && !location.hash) window.scrollTo({ top: 0, behavior: "instant" });
    const saved = history.state?.tpReading;
    const y = !nextPage && saved ? positions.get(saved) : undefined;
    nextPage = null;
    const token = saved || (crypto.randomUUID?.() ?? String(performance.now()));
    if (!saved) history.replaceState({...history.state,tpReading:token}, "");
    function remember() {
      positions.set(token,window.scrollY);
      if (positions.size > 16) positions.delete(positions.keys().next().value!);
    }
    window.addEventListener("scroll", remember, {passive:true});
    const observer = new ResizeObserver(() => {
      if (y != null && document.documentElement.scrollHeight - innerHeight >= y) {
        window.scrollTo({top:y,behavior:"instant"}); stop();
      }
    });
    function stop() { observer.disconnect(); }
    if (y) observer.observe(document.body);
    window.addEventListener("wheel", stop, {once:true});
    window.addEventListener("pointerdown", stop, {once:true});
    const timer = window.setTimeout(stop,3000);
    return () => {
      clearTimeout(timer); stop();
      window.removeEventListener("wheel",stop);
      window.removeEventListener("pointerdown",stop);
      window.removeEventListener("scroll",remember);
    };
  }, []);
}

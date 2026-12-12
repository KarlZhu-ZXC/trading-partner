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

export function usePageEntry() {
  useLayoutEffect(() => {
    if (nextPage === location.pathname && !location.hash) window.scrollTo({ top: 0, behavior: "instant" });
    nextPage = null;
  }, []);
}

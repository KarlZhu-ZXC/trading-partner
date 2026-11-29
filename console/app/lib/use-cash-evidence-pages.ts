"use client";

import { useEffect, useRef, useState } from "react";

type CashPage<Row> = { offset: number; total: number; rows: Row[] };

export function useCashEvidencePages<Row>(
  initial: CashPage<Row> | null,
  keyOf: (row: Row) => string,
  load: (offset: number, signal: AbortSignal, earlier: Row[]) => Promise<CashPage<Row>>,
) {
  const [page, setPage] = useState(initial);
  const [loading, setLoading] = useState(false);
  const [failedOffset, setFailedOffset] = useState<number | null>(null);
  const verified = useRef(new Map(initial ? [[initial.offset, initial]] : []));
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function read(offset: number) {
    if (active.current) return;
    setFailedOffset(null);
    const cached = verified.current.get(offset);
    if (cached) {
      setPage(cached);
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setLoading(true);
    try {
      const pages = [...verified.current.values()];
      const earlier = pages.filter(item => item.offset < offset).flatMap(item => item.rows);
      const result = await load(offset, controller.signal, earlier);
      if (controller.signal.aborted) return;
      const seen = new Set(pages.flatMap(item => item.rows.map(keyOf)));
      for (const row of result.rows) {
        const key = keyOf(row);
        if (seen.has(key)) throw new Error("Repeated cash activity");
        seen.add(key);
      }
      if (result.offset !== offset || (page && result.total !== page.total)) {
        throw new Error("Cash page does not match the saved result");
      }
      verified.current.set(offset, result);
      setPage(result);
    } catch {
      if (!controller.signal.aborted) setFailedOffset(offset);
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  return { page, loading, failedOffset, read };
}

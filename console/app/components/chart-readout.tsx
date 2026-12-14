"use client";

import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, ChevronsRight } from "lucide-react";
import type { Chart, KLineData } from "klinecharts";
import type { TechnicalWireBar } from "./interactive-technical-chart";
import { Button, Disclosure, IconButton, Table } from "./ui";
import styles from "../styles/technical-chart.module.css";

export type DisplayBar = KLineData & { source: TechnicalWireBar };

// KLineChart uses numbers and may round the axes. Read values from the original
// row paired with each drawable candle, including when a cutoff skips rows.
export function ChartReadout({ chart, data, dateLabels, instrument, interval }: {
  chart: Chart | null; data: DisplayBar[]; dateLabels: boolean; instrument: string; interval: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const last = data.length - 1;
  const index = hover ?? cursor ?? last;
  const bar = data[index];
  useEffect(() => {
    if (!chart) return;
    const track = (event: unknown) => {
      const x = (event as { x?: number } | undefined)?.x;
      if (typeof x !== "number") return;
      const point = chart.convertFromPixel([{ x }]);
      const i = (Array.isArray(point) ? point[0] : point)?.dataIndex;
      setHover(i != null && data[i] && chart.getDataList()[i]?.timestamp === data[i].timestamp ? i : null);
    };
    const leave = () => setHover(null);
    const dom = chart.getDom();
    dom?.addEventListener("pointerleave", leave);
    chart.subscribeAction("onCrosshairChange", track);
    return () => {
      dom?.removeEventListener("pointerleave", leave);
      chart.unsubscribeAction("onCrosshairChange", track);
    };
  }, [chart, data]);

  function step(next: number) {
    if (!chart || !data[next]) return;
    setHover(null);
    setCursor(next === last ? null : next);
    const { from, to, realFrom, realTo } = chart.getVisibleRange();
    if (next === last) chart.scrollToRealTime();
    else if (next <= from || next >= to - 1) {
      chart.scrollToDataIndex(Math.min(last, next + Math.floor((realTo - realFrom) / 2)));
    }
    // After panning, the new vertical price range is computed on the next paint.
    // Keep the guide on the selected date without inventing a cursor price.
    const point = chart.convertToPixel({ dataIndex: next });
    const position = Array.isArray(point) ? point[0] : point;
    if (position) chart.executeAction("onCrosshairChange", { x: position.x });
  }

  // Reserve space for the longest value across the entire visible series to
  // avoid moving the plot under the pointer when the number of digits changes.
  const compact = useMemo(() => data.every(({ source }) =>
    [source.open, source.high, source.low, source.close, source.volume].every(v => (v?.length ?? 0) <= 8)
  ), [data]);
  if (!bar) return null;
  const { source } = bar;
  const fields = [
    ["开", source.open], ["高", source.high], ["低", source.low], ["收", source.close],
    ["量", bar.volume === undefined ? "—" : source.volume],
  ];
  const date = dateLabels ? source.timestamp.slice(0, 10) : new Date(bar.timestamp).toISOString().slice(0, 10);
  return <div role="group" aria-label="逐根查看行情" className={styles.tape}
    onKeyDown={e => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: last }[e.key];
      if (next === undefined) return;
      e.preventDefault(); e.stopPropagation();
      step(next);
    }}>
    <div className={styles.barId}>
      <strong title={instrument}>{instrument.split(":").at(-1)} <small>{interval === "1w" ? "周线" : "日线"}</small></strong>
      <time dateTime={source.timestamp} title={source.timestamp}>{date} {dateLabels ? "日期标签" : "UTC"}</time>
    </div>
    <div className={styles.quotes} data-compact={compact} aria-live={hover == null ? "polite" : "off"} aria-atomic="true">
      <span className={styles.sr}>{date} · 第 {index + 1} 根</span>
      {fields.map(([label, value]) => <span key={label}>
        <small>{label}</small><b>{value}</b>
      </span>)}
    </div>
    <div className={styles.steps}>
      <IconButton size="sm" aria-label="前一根" title="前一根（←）" aria-disabled={!index || !chart} onClick={() => step(index - 1)}><ChevronLeft /></IconButton>
      <span>{index + 1} / {data.length}</span>
      <IconButton size="sm" aria-label="后一根" title="后一根（→）" aria-disabled={index === last || !chart} onClick={() => step(index + 1)}><ChevronRight /></IconButton>
      <IconButton size="sm" aria-label="回到最新一根 K 线" title="回到最新一根 K 线（End）" disabled={!chart} onClick={() => step(last)}><ChevronsRight /></IconButton>
    </div>
  </div>;
}

const PAGE_SIZE = 10;

export function ChartBarTable({ data, dateLabels }: { data: DisplayBar[]; dateLabels: boolean }) {
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState(false);
  const end = data.length - offset;
  const start = Math.max(0, end - PAGE_SIZE);
  const rows = open ? data.slice(start, end).reverse() : [];
  return <Disclosure title="查看 K 线明细" variant="compact" onToggle={setOpen}>
    {open && <>
      <div className={styles.pages}>
        <span aria-live="polite">从新到旧 · {offset + 1}–{data.length - start} / {data.length}</span>
        {data.length > PAGE_SIZE && <div>
          <Button size="sm" disabled={!offset} onClick={() => setOffset(offset - PAGE_SIZE)}>较新</Button>
          <Button size="sm" disabled={start === 0} onClick={() => setOffset(offset + PAGE_SIZE)}>更早</Button>
        </div>}
      </div>
      <div tabIndex={0} role="region" aria-label="原始行情数据，可横向滚动" className={styles.grid}>
        <Table aria-label="当前区间 K 线明细">
          <thead><tr>
            <th scope="col">{dateLabels ? "日期标签" : "时间 (UTC)"}</th>
            {["开盘", "最高", "最低", "收盘", "成交量"].map(name => <th key={name} scope="col">{name}</th>)}
          </tr></thead>
          <tbody>{rows.map(({ source, volume, timestamp }) => <tr key={source.timestamp}>
            <th scope="row">
              <time dateTime={source.timestamp} title={source.timestamp}>{dateLabels ? source.timestamp.slice(0, 10) :
                new Date(timestamp).toISOString().slice(0, 19).replace("T", " ")}</time>
            </th>
            <td>{source.open}</td><td>{source.high}</td><td>{source.low}</td><td>{source.close}</td>
            <td>{volume === undefined ? "—" : source.volume}</td>
          </tr>)}</tbody>
        </Table>
      </div>
    </>}
  </Disclosure>;
}

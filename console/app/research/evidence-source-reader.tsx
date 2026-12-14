"use client";

import { displayCode, sourceAuthorLabel } from "../lib/display-code";
import { useEffect, useRef, useState } from "react";
import { ActionGroup, Button, DescriptionList, ErrorNote, formatDate } from "../components/ui";
import { getJson } from "../lib/api";
import { parseSourceReadPage, sourceReadScopeKey, sourceReadUrl, type SourcePagePosition, type SourceReadPage, type SourceReadScope } from "../lib/research-source-reader";
import { EvidenceLocationPicker } from "./evidence-source-locations";
import type { SourceLocationSelection } from "../lib/research-source-locations";
import styles from "../styles/evidence-source-reader.module.css";

export function EvidenceSourceReader({ showLocations = true, ...props }: SourceReadScope & {
  onSelectLocation?: (selection: SourceLocationSelection) => void; disabled?: boolean; showLocations?: boolean;
}) {
  return <><ExactSourceReader key={sourceReadScopeKey(props)} {...props} />{showLocations && <EvidenceLocationPicker {...props} />}</>;
}

function ExactSourceReader(scope: SourceReadScope) {
  const [page, setPage] = useState<SourceReadPage | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<SourcePagePosition[]>([]);
  const pending = useRef<{ position: SourcePagePosition; history: SourcePagePosition[] }>({ position: { block: 0, offset: 0 }, history: [] });
  const controller = useRef<AbortController | null>(null);
  const sequence = useRef(0);
  useEffect(() => () => { sequence.current += 1; controller.current?.abort(); }, []);

  async function read(position: SourcePagePosition, previous: SourcePagePosition[]) {
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    const serial = ++sequence.current;
    pending.current = { position, history: previous };
    setPage(null); setError(false); setBusy(true);
    try {
      const value = await getJson(sourceReadUrl(scope, position), request.signal);
      const next = parseSourceReadPage(value, scope, position);
      if (serial !== sequence.current) return;
      setPage(next); setHistory(previous);
    } catch {
      if (serial === sequence.current && !request.signal.aborted) setError(true);
    } finally { if (serial === sequence.current) setBusy(false); }
  }

  function close() {
    sequence.current += 1; controller.current?.abort();
    setPage(null); setError(false); setBusy(false); setHistory([]);
  }

  return <section className={styles.reader} aria-label="原始来源详情">
    <ActionGroup className={styles.actions}>
      {!page && !busy && !error && <Button type="button" disabled={!scope.asOf} onClick={() => void read({ block: 0, offset: 0 }, [])}>读取来源</Button>}
      {(page || busy || error) && <Button type="button" onClick={close}>关闭来源</Button>}
      {error && <Button type="button" onClick={() => void read(pending.current.position, pending.current.history)}>重试 源数据读取</Button>}
    </ActionGroup>
    {busy && <p role="status">正在读取已保存的原文片段…</p>}
    {error && <ErrorNote role="alert">此段内容不可用或范围已变更。您的草稿和保存链接仍被保留。可重新读取或刷新源列表。</ErrorNote>}
    {page && <>
      <DescriptionList columns={2} items={[
        { label: "来源标题", value: page.title }, { label: "来源", value: displayCode(page.origin) },
        { label: "作者 / 发言人", value: [sourceAuthorLabel(page.author), page.speakerLabel].filter(Boolean).join(" · ") },
        ...(page.recordedBy ? [{ label: "记录来源（非原始作者）", value: displayCode(page.recordedBy) }] : []),
        { label: "事实时间", value: formatDate(page.factAt) }, { label: "记录时间", value: formatDate(page.recordedAt) },
        { label: "读取截止时间", value: formatDate(scope.asOf) },
        { label: "对应来源", value: [displayCode(scope.source.kind), scope.source.source_id, scope.source.monitor_id, scope.source.rule_code].filter(Boolean).join(" · ") },
        { label: "路径", value: `${page.label} · 段落 ${page.position.block + 1}/${page.blockCount} · 偏移 ${page.position.offset}` },
        ...(page.sectionDate ? [{ label: "原文段落日期", value: page.sectionDate }] : []),
      ]} />
      <pre className={styles.text}>{page.text || "此存储内容为空。"}</pre>
      <p className="muted">抵消指红标后显示的文本。阅读会保留您的草稿，不会确认关联关系。</p>
      {page.redacted && <p role="status">敏感信息和网址已在分页前隐藏。</p>}
      {page.warnings.length > 0 && <ul>{page.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
      <ActionGroup className={styles.actions}>
        <Button type="button" disabled={history.length === 0} onClick={() => void read(history[history.length - 1], history.slice(0, -1))}>前一段内容</Button>
        <Button type="button" disabled={!page.next} onClick={() => page.next && void read(page.next, [...history, page.position])}>下一段内容</Button>
      </ActionGroup>
    </>}
  </section>;
}

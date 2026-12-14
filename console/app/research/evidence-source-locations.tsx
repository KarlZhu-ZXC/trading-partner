"use client";

import { displayCode, sourceAuthorLabel } from "../lib/display-code";
import { useEffect, useRef, useState } from "react";
import { ActionGroup, Button, DescriptionList, ErrorNote, formatDate } from "../components/ui";
import { sendJsonMethod } from "../lib/api";
import { sourceReadScopeKey, type SourceReadScope } from "../lib/research-source-reader";
import { parseLocationSelection, parseSourceLocationList, parseSourceLocationPage, sourceLocationLabel, sourceLocationRequest, sourceLocatorKey, type SourceLocationList, type SourceLocationPage, type SourceLocationSelection } from "../lib/research-source-locations";
import styles from "../styles/evidence-source-reader.module.css";

export function SavedEvidenceLocation({ subjectId, source, locator, asOf }: { subjectId: string; source: SourceReadScope["source"]; locator: unknown; asOf: unknown }) {
  let selection: SourceLocationSelection | null;
  try { selection = parseLocationSelection(locator, asOf, source.kind); }
  catch { return <ErrorNote role="status">保存的位置或其复核截止时间不可用。保存的关联关系保留，未推断出替代数据源。</ErrorNote>; }
  if (!selection) return <p className="muted">参考范围：完整来源。</p>;
  const scope = { subjectId, source, asOf: selection.asOf };
  return <section className={styles.reader} aria-label="选定的源位置">
    <DescriptionList columns={2} items={[{ label: "参考范围", value: sourceLocationLabel(selection.locator) }, { label: "位置复核截止时间", value: formatDate(selection.asOf) }]} />
    <ExactLocationReader key={`${sourceReadScopeKey(scope)}:${sourceLocatorKey(selection.locator)}`} scope={scope} selection={selection} />
  </section>;
}

function ExactLocationReader({ scope, selection }: { scope: SourceReadScope; selection: SourceLocationSelection }) {
  const [page, setPage] = useState<SourceLocationPage | null>(null);
  const [error, setError] = useState(false), [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<number[]>([]);
  const controller = useRef<AbortController | null>(null), sequence = useRef(0);
  const pending = useRef({ offset: 0, history: [] as number[] });
  useEffect(() => () => { sequence.current += 1; controller.current?.abort(); }, []);
  async function read(offset: number, previous: number[]) {
    controller.current?.abort(); const request = new AbortController(); controller.current = request; const serial = ++sequence.current;
    pending.current = { offset, history: previous }; setPage(null); setError(false); setBusy(true);
    try {
      const response = await sendJsonMethod(`/api/research/${encodeURIComponent(scope.subjectId)}/evidence-location`, "POST", { ...sourceLocationRequest(scope), source_locator: selection.locator, text_offset: offset }, request.signal);
      const next = parseSourceLocationPage(response, scope, selection.locator, offset);
      if (serial === sequence.current && !request.signal.aborted) { setPage(next); setHistory(previous); }
    } catch { if (serial === sequence.current && !request.signal.aborted) setError(true); }
    finally { if (serial === sequence.current) setBusy(false); }
  }
  function close() { sequence.current += 1; controller.current?.abort(); setPage(null); setError(false); setBusy(false); setHistory([]); }
  return <div className={styles.reader}>
    <ActionGroup className={styles.actions}>
      {!page && !busy && !error && <Button type="button" onClick={() => void read(0, [])}>读取选定字段</Button>}
      {(page || busy || error) && <Button type="button" onClick={close}>关闭字段</Button>}
      {error && <Button type="button" onClick={() => void read(pending.current.offset, pending.current.history)}>重试字段读取</Button>}
    </ActionGroup>
    {busy && <p role="status">正在读取已保存的对应字段…</p>}
    {error && <ErrorNote role="alert">该字段不可用，或其指纹已不匹配。您的选择、草稿和已保存链接将被保留。</ErrorNote>}
    {page && <>
      <DescriptionList columns={2} items={[{ label: "路径", value: page.label }, { label: "读取截止时间", value: formatDate(scope.asOf) }, { label: "作者 / 发言人", value: sourceAuthorLabel(page.author) }, ...(page.recordedBy ? [{ label: "记录来源（非原始作者）", value: displayCode(page.recordedBy) }] : [])]} />
      <pre className={styles.text}>{page.text || "此存储字段为空。"}</pre>
      <p className="muted">查看内容不会选中或确认关联。分页位置按脱敏后的文本计算，与原文保存位置可能不同。</p>
      {page.redacted && <p role="status">敏感信息和网址已在分页前隐藏。</p>}
      {page.warnings.length > 0 && <ul>{page.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
      <ActionGroup className={styles.actions}><Button type="button" disabled={!history.length} onClick={() => void read(history[history.length - 1], history.slice(0, -1))}>上一段字段内容</Button><Button type="button" disabled={page.nextOffset === null} onClick={() => page.nextOffset !== null && void read(page.nextOffset, [...history, page.offset])}>下一段字段内容</Button></ActionGroup>
    </>}
  </div>;
}

export function EvidenceLocationPicker(props: SourceReadScope & { onSelectLocation?: (selection: SourceLocationSelection) => void; disabled?: boolean }) {
  return <LocationCatalog key={sourceReadScopeKey(props)} {...props} />;
}
function LocationCatalog({ onSelectLocation, disabled, ...scope }: SourceReadScope & { onSelectLocation?: (selection: SourceLocationSelection) => void; disabled?: boolean }) {
  const [page, setPage] = useState<SourceLocationList | null>(null), [error, setError] = useState(false), [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null), sequence = useRef(0), pending = useRef(0);
  useEffect(() => () => { sequence.current += 1; controller.current?.abort(); }, []);
  async function read(offset: number) {
    controller.current?.abort(); const request = new AbortController(); controller.current = request; const serial = ++sequence.current;
    pending.current = offset; setPage(null); setError(false); setBusy(true);
    try {
      const response = await sendJsonMethod(`/api/research/${encodeURIComponent(scope.subjectId)}/evidence-locations`, "POST", { ...sourceLocationRequest(scope), offset, limit: 20 }, request.signal);
      const next = parseSourceLocationList(response, scope, offset);
      if (serial === sequence.current && !request.signal.aborted) setPage(next);
    } catch { if (serial === sequence.current && !request.signal.aborted) setError(true); }
    finally { if (serial === sequence.current) setBusy(false); }
  }
  function close() { sequence.current += 1; controller.current?.abort(); setPage(null); setError(false); setBusy(false); }
  return <section className={styles.reader} aria-label="来源字段">
    <ActionGroup className={styles.actions}>
      {!page && !busy && !error && <Button type="button" disabled={!scope.asOf} onClick={() => void read(0)}>检查源字段</Button>}
      {(page || busy || error) && <Button type="button" onClick={close}>关闭源字段</Button>}
      {error && <Button type="button" onClick={() => void read(pending.current)}>重试源字段</Button>}
    </ActionGroup>
    {busy && <p role="status">正在读取可用字段…</p>}
    {error && <ErrorNote role="alert">在此具体范围内无法读取源字段。您的现有选择和草稿已保留。</ErrorNote>}
    {page && <>
      <p className="muted">下方列出截至 {formatDate(scope.asOf)} 可读取的部分原文段落和字段。查看内容不会选中字段，仍可引用完整来源。</p>
      {!page.items.length && <p>此数据源目录中无可用的可选字段。</p>}
      {page.items.map((item) => <article className={styles.reader} key={sourceLocatorKey(item.locator)} aria-label={item.label}>
        <strong>{item.label}</strong><pre className={styles.text}>{item.preview || "空字段"}</pre>
        <DescriptionList columns={2} items={[{ label: "作者 / 发言人", value: sourceAuthorLabel(item.author) }, ...(item.recordedBy ? [{ label: "记录来源（非原始作者）", value: displayCode(item.recordedBy) }] : [])]} />
        {item.warnings.length > 0 && <ul>{item.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
        <ExactLocationReader scope={scope} selection={{ locator: item.locator, asOf: scope.asOf }} />
        {onSelectLocation && <Button type="button" disabled={disabled} onClick={() => onSelectLocation({ locator: item.locator, asOf: scope.asOf })}>使用此字段</Button>}
      </article>)}
      {page.warnings.length > 0 && <ul>{page.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
      <ActionGroup className={styles.actions}><Button type="button" disabled={page.offset === 0} onClick={() => void read(Math.max(0, page.offset - 20))}>之前字段</Button><Button type="button" disabled={!page.hasMore} onClick={() => void read(page.offset + 20)}>下一字段</Button></ActionGroup>
    </>}
  </section>;
}

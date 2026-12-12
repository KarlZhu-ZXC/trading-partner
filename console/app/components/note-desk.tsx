"use client";

import { useReadingTarget } from "../lib/reading-target";

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Bookmark, LayoutGrid, List, RefreshCw, Search, X } from "lucide-react";
import { useNoteInbox } from "./use-note-inbox";
import { noteWarningText as warningText } from "./note-account-context";
import { NoteReader } from "./note-reader";
import { DirectoryResize, ReadingShelf, useShelf } from "./reading-tools";
import { reveal } from "../lib/reading-focus";
import { remember } from "../lib/reading-shelf";
import { confirmNoteDraftDiscard } from "../lib/note-draft-guard";
import { savedProviderCodes } from "./note-provider-reference";
import { postApi, listOf, useApi } from "../lib/api";
import { asObject, textStringified as text } from "../lib/coerce";
import { CardTrigger, Button, Disclosure, Empty, ErrorNote, IconButton, Input, LinkButton, formatDate } from "./ui";
import styles from "../styles/note-desk.module.css";

type Dict = Record<string, unknown>;
const CHANGE: Record<string, string> = {
  NEW_USER_NOTE: "新增笔记", USER_TEXT_CHANGED: "正文有更新", USER_TEXT_UNCHANGED: "正文未变",
  NO_USER_TEXT: "仅有引用", CONTENT_UNAVAILABLE: "全文待核实", CACHED_TEXT_AVAILABLE: "有缓存原文",
  PREVIOUS_CONTENT_UNAVAILABLE: "上一版全文缺失",
};

function selectedNote() {
  const id = new URL(window.location.href).searchParams.get("note_revision_id");
  return id && /^[A-Za-z0-9_-]{1,128}$/.test(id) ? id : null;
}

function subscribeSelectedNote(listener: () => void) {
  window.addEventListener("popstate", listener);
  window.addEventListener("home-note-change", listener);
  return () => {
    window.removeEventListener("popstate", listener);
    window.removeEventListener("home-note-change", listener);
  };
}

function selectNote(id: string | null) {
  const url = new URL(window.location.href);
  if (id) url.searchParams.set("note_revision_id", id);
  else url.searchParams.delete("note_revision_id");
  window.history.replaceState(window.history.state, "", url);
  window.dispatchEvent(new Event("home-note-change"));
}

export function NoteDesk() {
  const [query, setQuery] = useState("");
  const [draftQuery, setDraftQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [snapshot, setSnapshot] = useState<string | null>(null);
  const request = useNoteInbox(query, offset, snapshot);
  function reloadArchive() {
    setOffset(0); setSnapshot(null); request.refresh();
  }
  const selected = useSyncExternalStore(subscribeSelectedNote, selectedNote, () => null);
  const [all, setAll] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const items = listOf<Dict>(request.data?.data, "items");
  const visible = items.filter(item => selected === item.note_revision_id || all
    || !["USER_TEXT_UNCHANGED", "NO_USER_TEXT"].includes(text(item.change)));
  const selectedItem = visible.find(item => item.note_revision_id === selected);
  const [lastSelectedItem, setLastSelectedItem] = useState<Dict | null>(null);
  useEffect(() => { if (selectedItem) setLastSelectedItem(selectedItem); }, [selectedItem]);
  const retained = lastSelectedItem?.note_revision_id === selected ? lastSelectedItem : null;
  const restore = Boolean(selected && !selectedItem && !retained);
  const saved = useApi<{ data: Dict }>(
    `/api/note-desk/${encodeURIComponent(selected ?? "")}?include_portfolio=false`, { enabled: restore },
  );
  const restored = restore && !saved.error && saved.data?.data?.note_revision_id === selected
    ? saved.data.data : null;
  const pinned = !selectedItem && (retained || restored);
  const rows = pinned ? [pinned, ...visible] : visible;
  const activeItem = rows.find(item => item.note_revision_id === selected) ?? null;

  useReadingTarget(typeof activeItem?.instrument_id === "string" ? activeItem.instrument_id : null, "笔记");
  const history = useShelf();
  const [grid, setGrid] = useState(false);
  const [focus, setFocus] = useState(false);
  const pane = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const previous = useRef<string | null>(null);
  const position = useRef(0);
  const activeId = activeItem ? text(activeItem.note_revision_id) : null;
  useEffect(() => {
    try { setGrid(localStorage.getItem("tp-note-view") === "grid"); } catch { /* Optional. */ }
    function shortcuts(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey ||
          document.querySelector('[aria-modal="true"]') || (event.target as Element)?.closest("input,textarea,select,[contenteditable=true]")) return;
      if (event.key === "/" && search.current?.getClientRects().length) {
        event.preventDefault(); search.current.focus();
      }
      if (event.key === "Escape" && pane.current?.getClientRects().length) setFocus(false);
    }
    window.addEventListener("keydown", shortcuts);
    return () => window.removeEventListener("keydown", shortcuts);
  }, []);
  useLayoutEffect(() => {
    const old = previous.current;
    previous.current = activeId;
    if (activeId) {
      const target = pane.current;
      if (!target) return;
      reveal(target);
      const row = list.current?.querySelector<HTMLElement>('[aria-expanded="true"]');
      // Scroll only the directory, without moving the surrounding reading viewport.
      if (row && list.current && list.current.scrollHeight > list.current.clientHeight) {
        const root = list.current;
        const dy = row.getBoundingClientRect().top - root.getBoundingClientRect().top;
        if (dy < 0 || dy + row.offsetHeight > root.clientHeight) root.scrollTop += dy - 12;
      }
    } else if (old) {
      setFocus(false);
      window.scrollTo({ top: position.current, behavior: "instant" });
      const row = document.getElementById("note-open-" + old);
      reveal(row || search.current, "nearest");
    }
  }, [activeId]);
  function choose(id: string | null) {
    if (!confirmNoteDraftDiscard()) return;
    if (!activeId) position.current = window.scrollY;
    selectNote(id);
  }
  function setView(value: boolean) {
    setGrid(value);
    try { localStorage.setItem("tp-note-view", value ? "grid" : "list"); } catch { /* Optional. */ }
  }
  function favorite(id: string, name: string) {
    const starred = history.stars.includes(id);
    return <IconButton className="mark-note" size="sm" aria-label={"收藏版本 · " + name} title={starred ? "取消收藏" : "收藏这一版"}
      aria-pressed={starred} onClick={() => {
        setMessage(remember("stars", id, !starred) ? (starred ? "已取消收藏" : "已收藏这一版，仅在本浏览器保存版本标识。") :
          "收藏未变更。请检查浏览器存储权限或清理已满的收藏。");
      }}><Bookmark fill={starred ? "currentColor" : "none"} /></IconButton>;
  }

  async function sync() {
    if (!confirmNoteDraftDiscard()) return;
    setSyncing(true); setMessage(null);
    try {
      const response = await postApi<Dict>("/api/tools/invoke", { tool_name: "external_state_sync", confirmation: "external_state_sync", arguments: { request: { operation: "notes" } }, preserve_full_result: true });
      if (asObject(response.result).ok !== true) throw new Error("同步暂不可用，已存笔记仍可阅读。");
      const receipt = asObject(asObject(response.result).data);
      const warnings = listOf<string>(receipt, "warning_codes");
      const incomplete = receipt.status === "PARTIAL" || warnings.length > 0;
      const fullText = typeof receipt.full_count === "number" && typeof receipt.notes_seen === "number"
        ? `已获取 ${receipt.full_count} / ${receipt.notes_seen} 条笔记全文。 `
        : "";
      setMessage(incomplete
        ? `同步未完成。 ${fullText}${warnings.includes("MOOMOO_NOTES_REMOTE_AUTH_REQUIRED") ? "Moomoo 远程认证不可用，仍可阅读本地缓存。 " : ""}尚未核实云端变化。 ${warnings.filter(code => code !== "MOOMOO_NOTES_REMOTE_AUTH_REQUIRED").map(warningText).join(" ")}`
        : ["SUCCEEDED", "SUCCESS", "COMPLETE"].includes(text(receipt.status))
          ? "笔记已同步，未触发模型分析、账户刷新或判断更新。"
          : "无法确认同步覆盖范围，请刷新本地记录核对。");
      reloadArchive();
    } catch (error) { setMessage(error instanceof Error ? error.message : "同步不可用"); }
    finally { setSyncing(false); }
  }

  return <section className={styles.root} data-reading={Boolean(activeItem)} data-focus={focus} aria-label="Moomoo 笔记">
    <div className={styles.tools}>
      <form className={styles.search} role="search" onSubmit={event => {
        event.preventDefault();
        if (!confirmNoteDraftDiscard()) return;
        setQuery(draftQuery.trim()); setOffset(0); setSnapshot(null); selectNote(null); setAll(true);
      }}>
        <Input type="search" ref={search} aria-label="查找已存笔记" autoComplete="off" aria-keyshortcuts="/"
          maxLength={200} value={draftQuery} placeholder="标题、标的或来源代码" onChange={e => setDraftQuery(e.target.value)} />
        <IconButton type="submit" aria-label="搜索笔记" title="搜索笔记 · /"><Search /></IconButton>
        {query && <IconButton aria-label="清除搜索" onClick={() => {
          if (!confirmNoteDraftDiscard()) return;
          setQuery(""); setDraftQuery(""); setOffset(0); setSnapshot(null); selectNote(null);
        }}><X /></IconButton>}
      </form>
      <div className={styles.toolActions}>
        <Button size="sm" aria-pressed={all} onClick={() => setAll(v => !v)}>{all ? "只看本人变化" : "显示本页全部"}</Button>
        <div className={styles.viewOptions} role="group" aria-label="笔记布局">
          <IconButton size="sm" title="列表" aria-label="列表视图" aria-pressed={!grid} onClick={() => setView(false)}><List /></IconButton>
          <IconButton size="sm" title="卡片" aria-label="卡片视图" aria-pressed={grid} onClick={() => setView(true)}><LayoutGrid /></IconButton>
        </div>
        <IconButton size="sm" title="刷新本地记录" aria-label="刷新本地记录" disabled={request.loading}
          onClick={() => { if (confirmNoteDraftDiscard()) reloadArchive(); }}><RefreshCw /></IconButton>
        <Button size="sm" variant="primary" busy={syncing} busyLabel="同步中…" onClick={() => { void sync(); }}>同步 Moomoo</Button>
      </div>
    </div>
    {!activeItem && <ReadingShelf {...history} choose={choose} />}
    {request.error && <ErrorNote>暂时无法读取笔记，请刷新本地记录从第一页重试。</ErrorNote>}
    {message && <p role="status">{message}</p>}
    {!request.loading && !request.error && !request.data?.data && <ErrorNote>无法核对笔记来源的覆盖范围。</ErrorNote>}
    {!request.loading && !request.error && request.data?.data && !selected && visible.length === 0 && <Empty>{all ? "本页没有匹配的笔记。" : "本页没有本人正文变化。选择「显示本页全部」可查看未改动的笔记和引用。"} 无需每日更新状态。</Empty>}
    {request.data?.data?.discussion_coverage === "UNAVAILABLE" && <p>暂时无法读取讨论记录，已存笔记仍可阅读。</p>}
    {request.loading && <p role="status">正在读取本地笔记…</p>}
    {restore && !restored && (saved.loading ? <p role="status">正在打开指定版本…</p> : <ErrorNote role="alert">
      无法核对该笔记版本。 <Button wrap onClick={saved.refresh}>重试读取版本</Button>{" "}
      <Button wrap onClick={() => selectNote(null)}>关闭此版本</Button>
    </ErrorNote>)}
    {(offset > 0 || request.data?.data?.has_more === true) && <div className={styles.pager}>
      {offset > 0 && <Button disabled={request.loading} onClick={() => { if (!confirmNoteDraftDiscard()) return; setOffset(Math.max(0, offset - 30)); selectNote(null); }}>较新笔记</Button>}
      {request.data?.data?.has_more === true && <Button disabled={request.loading} onClick={() => { if (!confirmNoteDraftDiscard()) return; setSnapshot(text(request.data?.data?.snapshot, "") || null); setOffset(offset + 30); selectNote(null); }}>更早笔记</Button>}
    </div>}

    {rows.length > 0 && <div className={activeItem ? styles.workspaceSplit : styles.inbox}>
      <div ref={list} className={activeItem ? styles.notesList : grid ? styles.workspaceGrid : styles.directory}>
        {!activeItem && <div className={styles.sectionLine}>
          <h2>{query ? "搜索结果" : all ? "全部笔记" : "近期更新"}</h2>
          <small>本页 {rows.length} 条{!all && items.length > visible.length ? " · 已折叠 " + (items.length - visible.length) + " 条" : ""}</small>
        </div>}
        {rows.map(item => {
          const itemId = text(item.note_revision_id);
          const isSelected = selected === itemId;
          const [type, market, ticker] = text(item.instrument_id, "").split(":");
          const shortName = ticker || savedProviderCodes(item.related_provider_codes)[0] || "待关联";
          return <article key={itemId} className={styles.noteCard} data-active={isSelected}>
            <CardTrigger readingRow id={"note-open-" + itemId}
              aria-label={(isSelected ? "关闭笔记" : "打开笔记") + " · " + text(item.title)}
              aria-expanded={isSelected} aria-controls={isSelected ? "note-panel-" + itemId : undefined}
              onClick={() => choose(isSelected ? null : itemId)}>
              <span className={styles.rowContent}>
                <span className={styles.identity} title={text(item.instrument_id, shortName)}>
                  <span className={styles.instrument}>{shortName}</span>
                  {market && <small>{market}{type === "etf" ? " · ETF" : ""}</small>}
                </span>
                <span className={styles.rowMain}>
                  <strong>{text(item.title, "未命名笔记")}</strong>
                  <small>{CHANGE[text(item.change)] ?? "变化待核实"} · v{String(item.version ?? "—")}{item.discussion ? " · 已保存讨论" : ""}</small>
                </span>
                <span className={styles.rowTime}>{formatDate(item.source_timestamp ?? item.observed_at)}</span>
              </span>
            </CardTrigger>
            {!activeItem && favorite(itemId, text(item.title))}
          </article>;
        })}
      </div>
      {activeItem && <>
        <DirectoryResize />
        <div id={"note-panel-" + activeId} ref={pane} tabIndex={-1} className={styles.readerPane}>
          <NoteReader key={activeId} item={activeItem} focus={focus} toggleFocus={() => {
            setFocus(v => !v);
            requestAnimationFrame(() => reveal(pane.current));
          }} star={favorite(text(activeItem.note_revision_id), text(activeItem.title))} onClose={() => choose(null)} />
        </div>
      </>}
    </div>}
    {!activeItem && <Disclosure title="研究档案" variant="compact"><LinkButton href="/research">查看研究档案</LinkButton>
      <p>可以独立阅读笔记。需要正式记录判断或计划时，再进入研究档案。</p></Disclosure>}
  </section>;
}

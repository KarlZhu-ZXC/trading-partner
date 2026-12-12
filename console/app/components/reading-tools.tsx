"use client";

import { useEffect, useRef, useState } from "react";
import { Bookmark, Clock3, GripVertical, X } from "lucide-react";
import { useApi } from "../lib/api";
import { comparePassages, type Passage, type Span } from "../lib/note-comparison";
import { shelf, remember, clearRecent } from "../lib/reading-shelf";
import { ActionGroup, Button, Disclosure, IconButton, formatDate } from "./ui";
import { ResizeHandle } from "./ui/controls";
import styles from "../styles/note-desk.module.css";

export function useShelf() {
  const [state, setState] = useState({ recent: [] as string[], stars: [] as string[] });
  useEffect(() => {
    const read = () => setState({ recent: shelf("recent"), stars: shelf("stars") });
    read();
    window.addEventListener("tp:shelf", read);
    window.addEventListener("storage", read);
    return () => { window.removeEventListener("tp:shelf", read); window.removeEventListener("storage", read); };
  }, []);
  return state;
}

type ReadingLink = { note_revision_id?: string; title?: string; version?: number; observed_at?: string };
function ShelfRow({ id, starred, choose }: { id: string; starred: boolean; choose: (id: string) => void }) {
  const request = useApi<{ data: ReadingLink }>("/api/note-desk/" + encodeURIComponent(id) + "?include_portfolio=false");
  const record = request.data?.data;
  const verified = record?.note_revision_id === id && !request.error;
  return <div className={styles.shelfRow}>
    {request.loading ? <small>正在查找版本…</small> : verified ?
      <Button wrap onClick={() => choose(id)}>{record.title || "未命名笔记"} · v{record.version} · {formatDate(record.observed_at)}</Button>
      : <Button onClick={request.refresh}>无法核对版本，重试</Button>}
    {starred && <IconButton aria-label={"移除收藏 · " + (verified ? record.title : "不可用版本")} onClick={() => remember("stars", id, false)}><X /></IconButton>}
  </div>;
}

export function ReadingShelf({ recent, stars, choose }: ReturnType<typeof useShelf> & { choose: (id: string) => void }) {
  const [list, setList] = useState<"recent" | "stars" | null>(null);
  if (!recent.length && !stars.length) return null;
  return <div className={styles.shelf}>
    <ActionGroup>
      {recent.length > 0 && <>
        <Button size="sm" onClick={() => choose(recent[0])}>继续上次阅读</Button>
        <Button size="sm" aria-expanded={list === "recent"} onClick={() => setList(list === "recent" ? null : "recent")}><Clock3 />最近阅读</Button>
      </>}
      {stars.length > 0 && <Button size="sm" aria-expanded={list === "stars"} onClick={() => setList(list === "stars" ? null : "stars")}><Bookmark />收藏 · {stars.length}</Button>}
    </ActionGroup>
    {list && <div className={styles.shelfList}>
      <small>{list === "stars" ? "本浏览器仅保存收藏版本的标识。" : "仅列出当前标签页的阅读历史。"}</small>
      {(list === "stars" ? stars : recent).map(id => <ShelfRow key={id} id={id} choose={choose} starred={list === "stars"} />)}
      {list === "recent" && <Button size="sm" onClick={() => { clearRecent(); setList(null); }}>清除本标签阅读与标的历史</Button>}
    </div>}
  </div>;
}

export function DirectoryResize() {
  const [width, setWidth] = useState(302);
  const ref = useRef<HTMLButtonElement>(null);
  const clamp = (n: number) => Math.round(Math.max(236, Math.min(n, 422)));
  useEffect(() => {
    try {
      const value = Number(localStorage.getItem("tp-note-directory"));
      if (value) setWidth(clamp(value));
    } catch { /* Optional. */ }
  }, []);
  useEffect(() => {
    ref.current?.parentElement?.style.setProperty("--directory", width + "px");
  }, [width]);
  function save(value: number) {
    setWidth(value);
    try { localStorage.setItem("tp-note-directory", String(value)); } catch { /* Optional. */ }
  }
  const resize = (x: number) => clamp(x - (ref.current?.parentElement?.getBoundingClientRect().left ?? x) - 8);
  return <ResizeHandle ref={ref} className="directory-resize" aria-label="调整笔记目录宽度"
    title="拖动或使用左右键调整，双击复位" aria-valuemin={236} aria-valuemax={422}
    aria-orientation="vertical" aria-valuenow={width}
    onDoubleClick={() => save(302)}
    onPointerDown={e => { if (e.button === 0) e.currentTarget.setPointerCapture(e.pointerId); }}
    onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) setWidth(resize(e.clientX)); }}
    onPointerUp={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) save(resize(e.clientX)); }}
    onKeyDown={e => {
      const next = ({ ArrowLeft: width - 16, ArrowRight: width + 16, Home: 236, End: 422 } as Record<string, number>)[e.key];
      if (typeof next === "number") { e.preventDefault(); save(clamp(next)); }
    }}><GripVertical aria-hidden="true" /></ResizeHandle>;
}

export function PassageComparison({ anchor, current }: { anchor: Passage; current: Passage }) {
  const [open, setOpen] = useState(false);
  const diff = open ? comparePassages(anchor, current) : null;
  const display = (parts: Span[], previous: boolean) => parts.map((part, i) =>
    !part.changed ? part.text : previous ? <del key={i}>{part.text}</del> : <ins key={i}>{part.text}</ins>);
  return <Disclosure title="对照已打开的原文" variant="compact" onToggle={setOpen}>
    {open && (diff ? <div className={styles.diff}>
      <small>只比较同一笔记的两个已读本人段落，按{diff.byLine ? "句" : "字"}标记。段落顺序可能已调整。</small>
      <p><strong>v{diff.older} · 删去</strong>{display(diff.before, true)}</p>
      <p><strong>v{diff.newer} · 新增</strong>{display(diff.after, false)}</p>
    </div> : <p>两段的作者、日期、顺序或长度无法可靠对照，请分别核对原文。</p>)}
  </Disclosure>;
}

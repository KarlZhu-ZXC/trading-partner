"use client";

import { useEffect, useRef, useState } from "react";
import { getJson } from "../lib/api";
import { historicalTime } from "../lib/historical-trade-plan";
import { PLAYBOOK_CHOICES, playbookReviewText, type PlaybookHistory, type PlaybookVersion } from "../lib/playbook";
import { Button, DescriptionList, Disclosure, Empty, ErrorNote, FormField, LinkButton, Select, formatDate } from "./ui";

export function PlaybookPicker({ instrument, locked, applied, onUse, onRemove }: {
  instrument: string; locked: boolean; applied: boolean;
  onUse: (version: PlaybookVersion, review: string) => void; onRemove: () => void;
}) {
  const [opened, setOpened] = useState(false);
  const [selected, setSelected] = useState("");
  const [choices, setChoices] = useState<string[]>([]);
  const [history, setHistory] = useState<PlaybookHistory | null>(null);
  const [busy, setBusy] = useState(false);
  const [failedPage, setFailedPage] = useState<"first" | "next" | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const rows = history?.items ?? [];
  const superseded = new Set(rows.map(version => version.supersedes_version_id));
  const available = rows.filter(version => !superseded.has(version.version_id) && version.snapshot.status === "ACTIVE"
    && (!version.instrument_ids.length || version.instrument_ids.includes(instrument)));
  const version = available.find(item => item.version_id === selected);
  const review = version ? playbookReviewText(version, choices) : null;

  async function load(previous = history) {
    if (request.current || locked || (previous && !previous.has_more)) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setFailedPage(null);
    const offset = previous ? previous.offset + 100 : 0;
    const query = previous ? `?${new URLSearchParams({ offset: String(offset), cutoff: previous.as_of })}` : "";
    try {
      const { data } = await getJson(`/api/playbook/versions${query}`, controller.signal) as { data: PlaybookHistory };
      if (controller.signal.aborted) return;
      const cutoff = historicalTime(data?.as_of);
      const earlier = previous?.items ?? [];
      const seen = new Set(earlier.map(item => item.version_id));
      if (cutoff === null || data.offset !== offset || !Array.isArray(data.items)
        || (previous && cutoff !== historicalTime(previous.as_of))
        || data.items.some(item => seen.has(item.version_id))) throw new Error("经验手册页面不匹配");
      setHistory({
        ...data,
        items: [...earlier, ...data.items],
        unavailable_count: (previous?.unavailable_count ?? 0) + data.unavailable_count,
      });
      if (!previous) {
        setSelected("");
        setChoices([]);
      }
    } catch {
      if (!controller.signal.aborted) setFailedPage(previous ? "next" : "first");
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <Disclosure title="选择经验手册版本" variant="compact" onToggle={open => {
    setOpened(open);
    if (open && !history) void load();
  }}>
    {opened && <>
      {busy && <p role="status">正在读取已保存的规则版本…</p>}
      {failedPage && <ErrorNote>无法读取经验手册版本。</ErrorNote>}
      {history && available.length === 0 && <Empty>加载页面中未找到匹配的活跃版本。</Empty>}
      <FormField label="经验手册版本"><Select disabled={locked || applied || busy || !history} value={selected} onChange={event => {
        setSelected(event.target.value); setChoices([]);
      }}><option value="">选择已保存版本</option>{available.map(item => <option key={item.version_id} value={item.version_id}>{item.title} · {formatDate(item.created_at)} · {item.version_id.slice(-8)}</option>)}</Select></FormField>
      {version && <>
        <DescriptionList items={[
          { label: "指定版本", value: version.version_id },
          { label: "适用范围", value: version.snapshot.applicability },
          { label: "标的范围", value: version.instrument_ids.join(" · ") || "所有标的，受所述适用性限制" },
        ]} />
        {version.snapshot.rules.map((rule, index) => <FormField key={index} label={rule} required>
          <Select required disabled={locked || applied} value={choices[index] ?? ""} onChange={event => {
            setChoices(current => version.snapshot.rules.map((_, position) => position === index ? event.target.value : current[position] ?? ""));
          }}><option value="">复核此规则</option>{Object.entries(PLAYBOOK_CHOICES).map(([code, label]) => <option key={code} value={code}>{label}</option>)}</Select>
        </FormField>)}
        <Button wrap disabled={locked || applied || busy || !review} onClick={() => {
          if (review) onUse(version, review);
        }}>{applied ? "将经验手册添加至决策草稿" : "为决策草稿添加经验手册复核"}</Button>
      </>}
      {applied && <Button disabled={locked} onClick={onRemove}>从决策草稿中移除经验手册</Button>}
      {Boolean(history?.unavailable_count) && <p>部分已保存版本在此阅读中不可用。</p>}
      {failedPage ? <Button disabled={locked || busy} onClick={() => { void load(failedPage === "first" ? null : history); }}>
        重试经验手册阅读
      </Button> : history?.has_more && <Button disabled={locked || applied || busy} onClick={() => { void load(); }}>
        加载更多经验手册版本
      </Button>}
      {history && failedPage !== "first" && <Button disabled={locked || busy} onClick={() => { void load(null); }}>
        刷新经验手册版本
      </Button>}
    </>}
    <LinkButton href="/playbook">打开经验手册库</LinkButton>
  </Disclosure>;
}

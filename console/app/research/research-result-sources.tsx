"use client";

import { displayCode } from "../lib/display-code";
import { useEffect, useState } from "react";
import { Button, Disclosure, ErrorNote, formatDate } from "../components/ui";
import { getJson } from "../lib/api";
import { validQuestionContext, type QuestionResearchContext } from "../lib/question-research";
import type { EvidenceSource } from "./evidence-impact-panel";

export type ResearchSourceHandoff = {
  context: QuestionResearchContext; context_status: string;
  sources: EvidenceSource[]; sources_complete: boolean;
};

export function researchSourceHandoffUrl(subjectId: string): string | null {
  const query = new URLSearchParams(window.location.search);
  const conversation = query.get("research_conversation_id");
  const message = query.get("research_message_id");
  if (!conversation || !message) return null;
  return `/api/agent/conversations/${encodeURIComponent(conversation)}/messages/${encodeURIComponent(message)}/research-sources?subject_id=${encodeURIComponent(subjectId)}`;
}

export async function readResearchSourceHandoff(url: string, subjectId: string, signal?: AbortSignal): Promise<ResearchSourceHandoff> {
  const response = await getJson(url, signal) as { data: ResearchSourceHandoff };
  if (!validQuestionContext(response.data?.context) || response.data.context.subject_id !== subjectId || !Array.isArray(response.data.sources)) throw new Error("研究结果属于不可用的问题范围。");
  return response.data;
}

export function ResearchResultSources({ subjectId, disabled, onUse }: {
  subjectId: string; disabled: boolean;
  onUse: (source: EvidenceSource, handoff: ResearchSourceHandoff, url: string) => void;
}) {
  const [handoff, setHandoff] = useState<ResearchSourceHandoff | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let controller: AbortController | null = null;
    const read = () => {
      controller?.abort();
      const target = researchSourceHandoffUrl(subjectId);
      setUrl(target); setHandoff(null); setError(null);
      if (!target) return;
      const active = new AbortController(); controller = active;
      void readResearchSourceHandoff(target, subjectId, active.signal).then((value) => { if (!active.signal.aborted) setHandoff(value); }).catch((cause) => { if (!active.signal.aborted) setError(cause instanceof Error ? cause.message : "研究来源不可用"); });
    };
    read();
    window.addEventListener("popstate", read);
    return () => { controller?.abort(); window.removeEventListener("popstate", read); };
  }, [subjectId]);
  if (!url) return null;
  return <section aria-label="已准备的研究来源">
    <h3>已准备的研究来源</h3>
    <p>这些已存记录在问题截止时已可用。它们是来源选择，而非模型背书，服务商和网页结果不会作为证据导入。</p>
    {error && <ErrorNote>{error}</ErrorNote>}
    {!handoff && !error && <p role="status">正在阅读原始问题背景…</p>}
    {handoff && <>
      <p>问题v{handoff.context.question_version} · {formatDate(handoff.context.evidence_cutoff)}</p>
      {handoff.context_status !== "CURRENT" && <ErrorNote>问题或选定假设已变更。使用此交接前，请重新准备研究。</ErrorNote>}
      {(!handoff.sources_complete || handoff.context.source_coverage !== "COMPLETE") && <p>源覆盖不完整或不可用。缺失记录仍存在空白。</p>}
      {handoff.sources.length === 0 && <p>本次运行未保留任何符合条件的持久性数据源。继续研究或手动复核现有数据源。</p>}
      {handoff.sources.map((source) => <div key={`${source.source.kind}:${source.source.source_id}:${source.source.rule_code ?? ""}`}><strong>{source.title}</strong><p>{displayCode(source.source.kind)} · {formatDate(source.fact_at)}</p><Button disabled={disabled || handoff.context_status !== "CURRENT"} onClick={() => onUse(source, handoff, url)}>在链接草稿中使用源数据</Button><Disclosure title="已准备的来源引用"><p>{source.source.source_id}</p></Disclosure></div>)}
    </>}
  </section>;
}

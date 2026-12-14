"use client";

import { displayCode } from "../lib/display-code";
import { useState } from "react";
import { ActionGroup, ActionButton, Badge, DescriptionList, ErrorNote, LinkButton, formatDate } from "../components/ui";
import { getJson } from "../lib/api";

type Context = {
  note_revision_id: string;
  note_version: number;
  observed_at: string;
  subject_id: string | null;
  thesis: { revision_id: string; statement: string; title: string } | null;
  trade_plan: { plan_id: string; version: number; status: string } | null;
  latest_decision: { decision_id: string; title: string; rationale: string; decided_at: string } | null;
  review: { status: string; decision_id?: string | null };
  coverage: Record<string, string>;
  deep_review: { status: string; error_code?: string | null } | null;
};

/** Deliberately current context: historical note text is not a historical portfolio snapshot. */
export function ObservationContext({ revisionId }: { revisionId: string }) {
  const [value, setValue] = useState<Context | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function load() {
    setBusy(true);
    setError(null);
    try {
      const response = await getJson(`/api/observations/${encodeURIComponent(revisionId)}/review`) as { data: Context };
      setValue(response.data);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "复核上下文不可用"); }
    finally { setBusy(false); }
  }
  return <section className="notes-section" aria-label="观察复核上下文">
    <h4>来源及确认上下文</h4>
    <p>将此精确观察与当前的已确认的判断进行对比。这并非对观察日期时已知内容的重建。</p>
    <ActionButton busy={busy} onClick={() => void load()}>{value ? "重新加载上下文" : "加载复核上下文"}</ActionButton>
    <ErrorNote>{error}</ErrorNote>
    {value ? <>
      <DescriptionList columns={2} items={[
        { label: "观察修订", value: value.note_revision_id, detail: `v${value.note_version} · 观察时间 ${formatDate(value.observed_at)}` },
        { label: "复核", value: displayCode(value.review.status), detail: value.review.decision_id ?? "无已采纳的决策关联" },
        { label: "当前投资判断修订", value: value.thesis?.revision_id ?? "不可用", detail: value.thesis?.statement },
        { label: "当前交易计划", value: value.trade_plan ? `${value.trade_plan.plan_id} · v${value.trade_plan.version}` : "不可用" },
        { label: "对比决策", value: value.latest_decision?.title ?? "不可用", detail: value.latest_decision ? `${value.latest_decision.decision_id} · ${formatDate(value.latest_decision.decided_at)} · ${value.latest_decision.rationale}` : undefined },
        { label: "深入复核草稿", value: displayCode(value.deep_review?.status, "暂无数据"), detail: value.deep_review?.error_code ?? undefined },
      ]} />
      <ActionGroup className="page-actions">{Object.entries(value.coverage).map(([name, status]) => <span key={name}>{displayCode(name)} <Badge value={status} /></span>)}</ActionGroup>
      <ActionGroup className="page-actions">
        {value.subject_id ? <LinkButton href={`/research#subject-${encodeURIComponent(value.subject_id)}`}>打开研究</LinkButton> : null}
        <LinkButton href="/#data-quality">打开数据质量中心</LinkButton>
        <LinkButton href="/portfolio#activity">开户覆盖范围</LinkButton>
      </ActionGroup>
    </> : null}
  </section>;
}

"use client";

import { BEHAVIOR_PRIMARY_METRICS, BEHAVIOR_SECONDARY_METRICS, metricInteger, metricLabel, exclusionLabel, ratePresentation, payoffPresentation, countPresentation, secondaryMetricPresentation } from "../lib/journal-behavior";
import { asObject as asDict, textTrimmed as text, numberOrZero as number } from "../lib/coerce";
import { Table } from "../components/ui/controls";
import Link from "next/link";
import type { ReactNode } from "react";
import { ActionButton, Badge, Card, Disclosure, Empty, shortId } from "../components/ui";
import { listOf } from "../lib/api";
import { ReviewDecisionSource } from "./review-decision-source";
import { reviewDecisionBinding } from "../lib/review-decision-source";
import { type PriorDecisionReference } from "./prior-decision-picker";
import { type NextStep, type Dict } from "./journal-types";
import { upper } from "./journal-filters";

export function StepList({ items, busy, onTransition, onFollowUp }: {
  items: NextStep[];
  busy: string | null;
  onTransition: (item: Dict, status: "ACKNOWLEDGED" | "RESOLVED") => void;
  onFollowUp: (source: PriorDecisionReference) => void;
}) {
  if (items.length === 0) {
    return <div className="decision-ready"><span aria-hidden="true">✓</span><div><strong>No Immediate Closure Gap</strong><small>Continue observing current facts and scheduled reviews.</small></div></div>;
  }
  return <div className="decision-next-list">{items.map((item) => {
    const binding = reviewDecisionBinding(item.reviewItem);
    return <article key={item.key}>
      <Link href={item.href} onNavigate={binding ? event => {
        event.preventDefault();
        onFollowUp({ id: binding.decisionId, subjectId: binding.subjectId, firstSeenAt: binding.firstSeenAt, fromReminder: true });
      } : undefined}><Badge value={item.severity} /><div><strong>{item.title}</strong><span>{item.detail}</span></div><span aria-hidden="true">→</span></Link>
      {item.reviewItem && <>
        <div className="review-item-actions">
          <ActionButton busy={busy === item.reviewItem.review_item_id} onClick={() => onTransition(item.reviewItem!, "ACKNOWLEDGED")}>{upper(item.reviewItem.status) === "ACKNOWLEDGED" ? "Update Due" : "Acknowledge"}</ActionButton>
          <ActionButton busy={busy === item.reviewItem.review_item_id} tone="warning" onClick={() => onTransition(item.reviewItem!, "RESOLVED")}>Resolve</ActionButton>
        </div>
        <ReviewDecisionSource item={item.reviewItem} />
      </>}
    </article>;
  })}</div>;
}

export function BehaviorPanel({ value }: { value: Dict }) {
  if (Object.keys(value).length === 0) return <Empty>Behavior summary is unavailable.</Empty>;
  const primary = BEHAVIOR_PRIMARY_METRICS.map((item) => {
    const metric = asDict(value[item.name]);
    const presentation = item.kind === "rate"
      ? ratePresentation(metric)
      : item.kind === "payoff_amount"
        ? payoffPresentation(value, "amount")
        : item.kind === "payoff_return"
          ? payoffPresentation(value, "return")
        : countPresentation(metric);
    return { ...item, metric, presentation };
  });
  const scenarioMetrics = listOf<Dict>(value, "scenario_action_distribution");
  const secondary = [
    ...BEHAVIOR_SECONDARY_METRICS.map((name) => ({ name, metric: asDict(value[name]) })),
    ...scenarioMetrics.map((metric) => ({ name: text(metric.name, "scenario_action"), metric })),
  ];
  return <>
    <div className="behavior-primary-grid"><p className="behavior-payoff-help">Each Cycle Return = net P/L ÷ peak held purchase cost. Winning and losing returns are averaged separately with equal Cycle weights.</p>{primary.map(({ name, label, metric, presentation }) => <article key={name}>
      <header><span>{label}</span><Badge value={presentation.status} tone={presentation.status === "AVAILABLE" ? "good" : presentation.status === "INCONSISTENT" ? "bad" : "warn"} /></header>
      <strong>{presentation.result}</strong>
      <code>{presentation.formula}</code>
      <small>{metricInteger(metric.excluded_count)} excluded</small>
    </article>)}</div>
    <Disclosure variant="compact" title="Other Metrics & Audit Details" meta={`${secondary.length} METRICS`}><div className="table-wrap behavior-audit-table"><Table><thead><tr><th>Metric</th><th>Result</th><th>Calculation</th><th>Excluded</th><th>Status</th></tr></thead><tbody>{secondary.map(({ name, metric }) => { const presentation = secondaryMetricPresentation(name, metric); return <tr key={name}><td data-label="Metric"><strong>{metricLabel(name)}</strong>{metric.note ? <small className="table-sub">{text(metric.note)}</small> : null}</td><td data-label="Result">{presentation.result}</td><td data-label="Calculation"><code>{presentation.formula}</code></td><td data-label="Excluded">{metricInteger(metric.excluded_count)}<small className="table-sub">{listOf<string>(metric, "exclusion_reasons").map(exclusionLabel).join(" · ") || "None"}</small></td><td data-label="Status"><Badge value={presentation.status} tone={presentation.status === "AVAILABLE" ? "good" : presentation.status === "INCONSISTENT" ? "bad" : "warn"} />{metric.unavailable_reason ? <small className="table-sub">{exclusionLabel(text(metric.unavailable_reason))}</small> : null}</td></tr>; })}</tbody></Table></div></Disclosure>
  </>;
}

export function CurrentViewCard({
  subjectId,
  currentView,
  subject,
  loading,
  error,
}: {
  subjectId: string;
  currentView: Dict;
  subject: Dict;
  loading: boolean;
  error: string | null;
}) {
  let content: ReactNode;
  if (!subjectId) {
    content = <Empty>选择一个研究档案，查看已确认的观点。</Empty>;
  } else if (loading) {
    content = <Empty>正在读取已确认观点…</Empty>;
  } else if (error) {
    content = <div className="inline-error">暂时无法读取当前观点。 {error}</div>;
  } else if (!currentView.review) {
    content = <Empty>当前档案还没有从 Moomoo 笔记确认的观点。可在「笔记审阅」中查看近期变化。</Empty>;
  } else {
    const decision = asDict(currentView.decision);
    const thesis = asDict(currentView.thesis);
    const plan = asDict(currentView.trade_plan);
    content = <div className="journal-current-view"><div><span>决策</span><strong>{text(decision.title, "Confirmed Decision")}</strong><p>{text(decision.rationale, "未记录理由。")}</p></div><div><span>研究判断</span><strong>{text(thesis.title, "暂无生效判断")}</strong><p>{text(thesis.statement, "仍可查看已确认的决策。")}</p></div><div><span>交易计划</span><strong>{currentView.trade_plan ? `${shortId(plan.instrument_id)} · v${number(plan.version)}` : "暂无生效计划"}</strong><p>{currentView.trade_plan ? `${upper(plan.status)} · 已确认的执行依据` : "此观点未指定执行计划。"}</p></div><div><span>来源</span><strong>{text(currentView.source_title, "Imported Note")} · v{number(currentView.source_note_version)}</strong><p>保留对应的笔记原始版本。</p></div></div>;
  }
  return <Card kicker="当前研究档案" title="已确认观点" description={text(currentView.subject_title, text(subject.title, "选择研究档案"))} action={currentView.review ? <Badge value={upper(asDict(currentView.review).status, "CONFIRMED")} tone="good" /> : undefined}>{content}</Card>;
}

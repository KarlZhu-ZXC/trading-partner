"use client";

import { displayCode } from "../lib/display-code";
import { scorecardLabel, scorecardSummary } from "../lib/scorecard-display";
import { InvestmentProcessEntry } from "../components/investment-process-entry";
import { DecisionReasons } from "../components/decision-reasons";
import { useEffect, useState } from "react";
import { Badge, Button, Card, DescriptionList, Disclosure, Empty, ErrorNote, LinkButton, formatDate } from "../components/ui";
import { getJson } from "../lib/api";

type SourceRef = { kind: string; entity_id: string; version: number | null };
type Observation = { source_id: string; observed_at: string; occurred_at?: string | null; title: string; summary: string; status: string; source_refs: SourceRef[]; limitation_codes: string[] };
type ScorecardCard = { warning_codes: string[]; scorecard_id: string; thesis_revision_id: string; generated_at: string; dimension: { code: string; title: string; summary: string; status: string; result_code: string; facts: [string, string][]; source_refs: SourceRef[]; limitation_codes: string[] } };
type Calibration = {
  subject_id: string; as_of: string; review_status: string;
  baseline: null | { decision_id: string; decision_type: string; title: string; recorded_at: string; thesis_revision_ids: string[]; trade_plan_id: string | null; trade_plan_version: number | null; review_due_at: string | null };
  dimensions: { code: string; title: string; status: string; summary: string; cards: ScorecardCard[]; observations: Observation[]; limitation_codes: string[] }[];
  coverage: Record<string, string>; warning_codes: string[];
};

function provenance(refs: SourceRef[]) {
  return refs.map((ref) => `${displayCode(ref.kind)}： ${ref.entity_id}${ref.version == null ? "" : ` v${ref.version}`}`).join(" · ");
}

export function JudgmentCalibration({ subjectId, decisionId }: { subjectId: string; decisionId?: string }) {
  const [data, setData] = useState<Calibration | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setData(null); setLoading(true); setError(false);
    const query = new URLSearchParams();
    if (decisionId) query.set("decision_id", decisionId);
    void getJson(`/api/research/${encodeURIComponent(subjectId)}/calibration?${query}`, controller.signal)
      .then((response) => {
        if (controller.signal.aborted) return;
        const next = (response as { data?: Calibration }).data;
        if (!next || next.subject_id !== subjectId || !Array.isArray(next.dimensions)) throw new Error("校准无效");
        setData(next);
      })
      .catch(() => { if (!controller.signal.aborted) setError(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [subjectId, decisionId, nonce]);
  const current = data?.subject_id === subjectId && (!decisionId || data.baseline?.decision_id === decisionId) ? data : null;
  return <Card kicker="已复核判断" title="判断校准" action={<Button variant="secondary" onClick={() => setNonce((value) => value + 1)} disabled={loading}>刷新校准</Button>}>
    <p>对照已复核的决策版本，从四个独立维度进行复核。未知结果、未来复核及无交易并不意味着失败。</p>
    {loading && <p role="status">正在读取已保存的校准记录…</p>}
    {error && <ErrorNote>校准记录不可用。重试恢复覆盖范围，这并不意味着没有结果。</ErrorNote>}
    {current && <>
      {!current.baseline ? <Empty>还没有经本人确认的判断。确认判断（包括暂不行动）后即可在这里复盘。</Empty> : <DescriptionList columns={2} items={[
        { label: "已复核决策", value: `${current.baseline.title} · ${displayCode(current.baseline.decision_type)}`, detail: current.baseline.decision_id },
        { label: "复盘时间范围", value: <Badge value={current.review_status} />, detail: current.baseline.review_due_at ? formatDate(current.baseline.review_due_at) : "未设置复核日期" },
        { label: "对应的投资判断版本", value: current.baseline.thesis_revision_ids.join(" · ") || "未引用任何投资判断修订" },
        { label: "对应的交易计划版本", value: current.baseline.trade_plan_id ? `${current.baseline.trade_plan_id} v${current.baseline.trade_plan_version}` : "未引用交易计划" },
      ]} />}
      {current.baseline?.decision_type.toLowerCase() === "no_action" && <>
        <InvestmentProcessEntry anchor={{kind:"decision",subject_id:subjectId,decision_id:current.baseline.decision_id}}
          viewLabel="对照后续操作与复盘" />
        <DecisionReasons subject={subjectId} current={current.baseline} />
        <p>暂不行动 · {current.review_status === "DUE" ? "已到复核日，请检查原等待条件是否改变。" :
          current.review_status === "NOT_DUE" ? "尚未到复核日，保留当时依据。" : "未安排复核日期。"} 没有成交也可以核对原判断。</p>
        <LinkButton href={`/research?subject_id=${encodeURIComponent(subjectId)}&section=evidence&decision_id=${encodeURIComponent(current.baseline.decision_id)}`}>回到当时的证据</LinkButton>
      </>}
      <p>截至 {formatDate(current.as_of)} · {Object.entries(current.coverage).map(([key, value]) => `${displayCode(key)}：${displayCode(value)}`).join(" · ")}</p>
      {current.warning_codes.length > 0 && <p>{current.warning_codes.map(scorecardLabel).join(" · ")}</p>}
      {current.warning_codes.includes("NO_MATCHING_SCORECARD") && <LinkButton href={`/scorecards?subject_id=${encodeURIComponent(subjectId)}`}>打开评分卡</LinkButton>}
      {current.dimensions.map((dimension) => <Disclosure key={dimension.code} title={dimension.title}>
        <Badge value={dimension.status} /><p>{dimension.summary}</p>
        {dimension.limitation_codes.length > 0 && <p>{dimension.limitation_codes.map(scorecardLabel).join(" · ")}</p>}
        {dimension.cards.map((card) => <article key={`${card.scorecard_id}-${card.dimension.code}`}>
          <h4>{scorecardLabel(card.dimension.title)}</h4><Badge value={card.dimension.status} />
          {card.dimension.code === "REVISION_EVIDENCE_BALANCE" && <p>证据评估与已复核的影响关联分开统计，旧版缺失的计数按未知处理。</p>}
          <p>{scorecardSummary(card.dimension.summary)}</p><p>{scorecardLabel(card.dimension.result_code)}</p>
          <DescriptionList columns={2} items={card.dimension.facts.map(([label, value]) => ({ label: scorecardLabel(label), value: displayCode(value) }))} />
          <p>{formatDate(card.generated_at)} · {card.thesis_revision_id}</p>
          <p>{provenance(card.dimension.source_refs)}</p><p>{[...card.warning_codes, ...card.dimension.limitation_codes].map(scorecardLabel).join(" · ")}</p>
          <LinkButton href={`/scorecards?subject_id=${encodeURIComponent(subjectId)}#scorecard-${encodeURIComponent(card.scorecard_id)}`}>打开源评分卡</LinkButton>
        </article>)}
        {dimension.observations.map((observation, index) => <article key={`${observation.source_id}-${index}`}>
          <h4>{observation.title}</h4><Badge value={observation.status} /><p>{observation.summary}</p>
          <p>已记录 {formatDate(observation.observed_at)} · 发生 {observation.occurred_at ? formatDate(observation.occurred_at) : "未知"} · {provenance(observation.source_refs)}</p>
          <p>{observation.limitation_codes.map(scorecardLabel).join(" · ")}</p>
        </article>)}
      </Disclosure>)}
    </>}
  </Card>;
}

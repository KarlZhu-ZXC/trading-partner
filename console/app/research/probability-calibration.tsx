"use client";

import { displayCode } from "../lib/display-code";
import { useEffect, useState, type MouseEvent } from "react";
import { useApi } from "../lib/api";
import { EvidenceSourceReader } from "./evidence-source-reader";
import { Button, Card, DescriptionList, Disclosure, Empty, ErrorNote, FormField, LinkButton, Paginator, Select, Table, formatDate } from "../components/ui";

type Bin = {
  lower_percent: number; upper_percent: number; upper_inclusive: boolean;
  count: number; occurred_count: number;
  mean_probability_percent: string | null; observed_frequency_percent: string | null;
};
type Forecast = {
  question_id: string; question_version: number | null; event: string; rule: string;
  asked_at: string; deadline_exclusive: string; probability_percent: string;
  outcome: string | null; observed_at: string | null; answered_at: string | null;
  answer_explanation?: string | null;
  source_refs: { kind: string; source_id: string; monitor_id: string | null; rule_code: string | null;
    available_at_answer?: boolean; fact_at?: string | null; recorded_at?: string }[];
  exclusion: string | null;
  pending?: boolean;
};
type Report = {
  subject_id: string; as_of: string; coverage: string;
  question_count: number; forecast_count: number; omitted_forecast_count?: number;
  eligible_horizons?: {week: number; month: number; longer: number};
  brier_score?: string | null; eligible_count: number; excluded_count: number;
  pending_count?: number;
  bins: Bin[]; forecasts: Forecast[];
};

const reasons: Record<string, string> = {
  RECORDED_AFTER_DEADLINE: "记录于原始观察窗口之后",
  NOT_DUE: "尚未到观察截止时间",
  UNRESOLVED: "等待确认结果",
  ANSWER_NOT_VISIBLE: "回答在回看截止时间后才可见",
  UNCLASSIFIED_OUTCOME: "尚未确认是否发生",
  INSUFFICIENT_EVIDENCE: "回答确认时证据不足",
  INVALID_OBSERVATION_TIME: "观察时间不可用",
  OBSERVATION_OUTSIDE_REVIEW_WINDOW: "观察先于问题，或在问题回答之后",
  OBSERVATION_OUTSIDE_ORIGINAL_WINDOW: "观察未确立原始时间窗口",
  SOURCE_REQUIRED: "确认答案中无来源引用",
  SOURCE_UNAVAILABLE: "无法获取指定的答案来源",
  DATED_POST_FORECAST_EVIDENCE_REQUIRED: "预测后的日期证据不可用",
  WINDOW_END_EVIDENCE_REQUIRED: "所引用的证据早于观察窗口的结束时间",
  EVENT_TIME_EVIDENCE_REQUIRED: "引用的证据时间早于报告事件时间",
};

export function ProbabilityCalibration({ subjectId, onOpenQuestion }: {
  subjectId: string; onOpenQuestion: (href: string) => void;
}) {
  const read = useApi<{ data: Report }>(`/api/research/${encodeURIComponent(subjectId)}/probability-calibration`);
  const [offset, setOffset] = useState(0);
  const [cohort, setCohort] = useState("all");
  const [lastReport, setLastReport] = useState<Report | null>(null);
  const data = read.data?.data;
  const verified = data?.subject_id === subjectId && Array.isArray(data.bins) && Array.isArray(data.forecasts) ? data : null;
  useEffect(() => {
    if (verified) setLastReport(verified);
  }, [verified]);
  const report = verified ?? (lastReport?.subject_id === subjectId ? lastReport : null);
  const mismatched = !read.loading && !read.error && !verified;
  const bin = report?.bins.find(item => String(item.lower_percent) === cohort);
  const forecasts = (report?.forecasts ?? []).filter(forecast => {
    if (cohort === "all") return true;
    if (cohort === "pending") return forecast.pending === true;
    if (cohort === "awaiting-answer") return forecast.pending === true && forecast.exclusion === "UNRESOLVED";
    if (cohort === "excluded") return forecast.exclusion !== null && forecast.pending !== true;
    const probability = Number(forecast.probability_percent);
    return bin && forecast.exclusion === null && probability >= bin.lower_percent
      && (probability < bin.upper_percent || (bin.upper_inclusive && probability === bin.upper_percent));
  });
  const start = Math.min(offset, Math.floor(Math.max(0, forecasts.length - 1) / 10) * 10);
  const questionsUrl = `/research?subject_id=${encodeURIComponent(subjectId)}&section=thesis`;
  function openQuestion(event: MouseEvent<HTMLAnchorElement>) {
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onOpenQuestion(event.currentTarget.getAttribute("href")!);
  }
  return <Card kicker="预测复核" title="概率校准" action={<Button disabled={read.loading} onClick={read.refresh}>刷新概率校准</Button>}>
    <p>五个20点概率区间将保存的预测与经过明确复核的二元结果进行对比。每行保留其分母和原始观察窗口。</p>
    {read.loading && <p role="status">正在读取已保存的概率问题…</p>}
    {read.error && <ErrorNote>无法读取概率记录。请刷新以恢复覆盖范围。</ErrorNote>}
    {mismatched && <ErrorNote>概率记录与该研究标的不匹配。请刷新后重试。</ErrorNote>}
    {report && <>
      {(read.error || mismatched) && <p role="status">显示最近一次成功的快照。</p>}
      <DescriptionList columns={2} items={[
        { label: "预测问题", value: report.forecast_count },
        { label: "可判定样本", value: report.eligible_count },
        { label: "待处理", value: report.pending_count ?? "不可用" },
        { label: report.pending_count == null ? "已排除或待定" : "已排除",
          value: report.excluded_count - (report.pending_count ?? 0) },
      ]} />
      <p>截至 {formatDate(report.as_of)} · {displayCode(report.coverage)} · 已核对 {report.question_count} 个问题。</p>
      {report.coverage !== "COMPLETE" && <p role="status">{report.omitted_forecast_count
        ? `仅显示最近 ${report.forecast_count} 条预测，已省略更早的 ${report.omitted_forecast_count} 条。`
        : "仅包含最近500个问题。"}</p>}
      {report.eligible_horizons && report.eligible_count > 0 && <p>可判定样本按预测期限分组 ·
        7 天内 {report.eligible_horizons.week} · 超过 7 至 30 天 {report.eligible_horizons.month} ·
        超过 30 天 {report.eligible_horizons.longer}</p>}
      {report.brier_score != null && <p>布里尔分数 {report.brier_score} · 仅含 {report.eligible_count} 个可判定样本。预测与结果的均方误差越小，样本内越准确。每次均填 50% 的参照分为 0.2500。样本期限或构成不同请分开看。</p>}
      {report.eligible_count === 0 && <Empty>已到期的预测中，暂无可纳入统计的复核结果。</Empty>}
      <Table><thead><tr><th scope="col">先验概率</th><th scope="col">样本数</th><th scope="col">发生次数</th><th scope="col">先验均值</th><th scope="col">实际发生率</th><th scope="col">预测偏差</th></tr></thead>
        <tbody>{report.bins.map(bin => <tr key={bin.lower_percent}>
          <td>{bin.lower_percent}–{bin.upper_percent}%{bin.upper_inclusive ? "（含上限）" : "（不含上限）"}</td>
          <td>{bin.count}</td><td>{bin.occurred_count}</td>
          <td>{bin.mean_probability_percent === null ? "不可用" : `${bin.mean_probability_percent}%`}</td>
          <td>{bin.observed_frequency_percent === null ? "不可用" : `${bin.observed_frequency_percent}%`}</td>
          <td>{bin.mean_probability_percent == null || bin.observed_frequency_percent == null ? "—" :
            (Number(bin.mean_probability_percent) - Number(bin.observed_frequency_percent)).toFixed(2) + " 个百分点"}</td>
        </tr>)}</tbody></Table>
      <Disclosure title="预测记录及排除项">
        <FormField label="预测样本"><Select value={cohort} onChange={event => { setCohort(event.target.value); setOffset(0); }}>
          <option value="all">所有预测记录</option>
          {report.bins.map(item => <option key={item.lower_percent} value={item.lower_percent}>
            {item.lower_percent}–{item.upper_percent}% · {item.count} 项可判定
          </option>)}
          {report.pending_count != null && <option value="pending">待处理</option>}
          {report.pending_count != null && <option value="awaiting-answer">窗口已结束，等待回复</option>}
          <option value="excluded">{report.pending_count == null ? "已排除或待定" : "已排除"}</option>
        </Select></FormField>
        {forecasts.length === 0 && <Empty>此选择中无预测记录。</Empty>}
        {forecasts.slice(start, start + 10).map(forecast => <Disclosure key={forecast.question_id} title={forecast.event}>
          <DescriptionList columns={2} items={[
            { label: "原始前置", value: `${forecast.probability_percent}%` },
            { label: "已记录", value: formatDate(forecast.asked_at) },
            { label: "窗口结束时间（UTC，不包含）", value: forecast.deadline_exclusive },
            { label: "复核结果", value: displayCode(forecast.outcome, "未知") },
            { label: "观察时间", value: forecast.observed_at ?? "不可用" },
            { label: "确认回答时间", value: forecast.answered_at ?? "不可用" },
            { label: "样本状态", value: forecast.exclusion ? reasons[forecast.exclusion] ?? forecast.exclusion : "已计入" },
            { label: "对应问题版本", value: forecast.question_version == null
              ? `${forecast.question_id} · 版本不可用`
              : `${forecast.question_id} · v${forecast.question_version}` },
            { label: "原始规则", value: forecast.rule },
            ...(forecast.answer_explanation ? [{ label: "确认答案解释", value: forecast.answer_explanation }] : []),
          ]} />
          {forecast.question_version != null &&
            <LinkButton href={`${questionsUrl}&question_id=${encodeURIComponent(forecast.question_id)}&question_version=${forecast.question_version}`}
              onClick={openQuestion} wrap>打开此研究问题</LinkButton>}
          {forecast.source_refs.map(ref => <div key={JSON.stringify([ref.kind, ref.source_id, ref.monitor_id, ref.rule_code])}>
            <p>{[ref.kind, ref.source_id, ref.monitor_id, ref.rule_code].filter(Boolean).join(" · ")}</p>
            {ref.available_at_answer === false && <p>确认回答时不可用。</p>}
            {ref.available_at_answer && forecast.answered_at && <>
              <DescriptionList columns={2} items={[
                { label: "事实来源时间（UTC）", value: ref.fact_at ?? "不可用" },
                { label: "数据来源记录时间", value: formatDate(ref.recorded_at) },
              ]} />
              <EvidenceSourceReader subjectId={subjectId} source={ref} asOf={forecast.answered_at} showLocations={false} />
            </>}
          </div>)}
        </Disclosure>)}
        {forecasts.length > 10 && <Paginator offset={start} step={10} hasMore={start + 10 < forecasts.length} onOffsetChange={setOffset} />}
      </Disclosure>
    </>}
    <LinkButton href={questionsUrl} onClick={openQuestion}>待解决的研究问题</LinkButton>
  </Card>;
}

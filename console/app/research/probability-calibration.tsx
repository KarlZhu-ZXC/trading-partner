"use client";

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
  eligible_count: number; excluded_count: number;
  pending_count?: number;
  bins: Bin[]; forecasts: Forecast[];
};

const reasons: Record<string, string> = {
  RECORDED_AFTER_DEADLINE: "Recorded after the original observation window",
  NOT_DUE: "Observation window is still open",
  UNRESOLVED: "No confirmed answer",
  ANSWER_NOT_VISIBLE: "Answer is later than this read",
  UNCLASSIFIED_OUTCOME: "No explicit binary outcome in the confirmed answer",
  INSUFFICIENT_EVIDENCE: "Insufficient evidence at answer confirmation",
  INVALID_OBSERVATION_TIME: "Observation time is unavailable",
  OBSERVATION_OUTSIDE_REVIEW_WINDOW: "Observation precedes the question or follows its answer",
  OBSERVATION_OUTSIDE_ORIGINAL_WINDOW: "Observation does not establish the original window",
  SOURCE_REQUIRED: "No source reference in the confirmed answer",
  SOURCE_UNAVAILABLE: "An exact answer source is unavailable",
  DATED_POST_FORECAST_EVIDENCE_REQUIRED: "Dated evidence following the forecast is unavailable",
  WINDOW_END_EVIDENCE_REQUIRED: "The cited evidence predates the end of the observation window",
  EVENT_TIME_EVIDENCE_REQUIRED: "The cited evidence predates the reported event time",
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
  return <Card kicker="FORECAST REVIEW" title="Probability Calibration" action={<Button disabled={read.loading} onClick={read.refresh}>Refresh Probability Calibration</Button>}>
    <p>Five 20-point probability bins compare saved forecasts with explicitly reviewed binary outcomes. Each row keeps its denominator and original observation window.</p>
    {read.loading && <p role="status">Reading saved probability questions…</p>}
    {read.error && <ErrorNote>Probability records could not be read. Refresh to restore coverage.</ErrorNote>}
    {mismatched && <ErrorNote>Probability records do not match this Research Subject. Refresh to retry.</ErrorNote>}
    {report && <>
      {(read.error || mismatched) && <p role="status">Showing the last successful snapshot.</p>}
      <DescriptionList columns={2} items={[
        { label: "Forecast Questions", value: report.forecast_count },
        { label: "Eligible Outcomes", value: report.eligible_count },
        { label: "Pending", value: report.pending_count ?? "Unavailable" },
        { label: report.pending_count == null ? "Excluded or Pending" : "Excluded",
          value: report.excluded_count - (report.pending_count ?? 0) },
      ]} />
      <p>As of {formatDate(report.as_of)} · {report.coverage} · {report.question_count} saved questions checked for this Research Subject.</p>
      {report.coverage !== "COMPLETE" && <p role="status">{report.omitted_forecast_count
        ? `Showing the most recent ${report.forecast_count} forecasts. Earlier forecasts omitted: ${report.omitted_forecast_count}.`
        : "Only the most recent 500 questions are included."}</p>}
      {report.eligible_count === 0 && <Empty>No matured forecasts with an eligible reviewed outcome.</Empty>}
      <Table><thead><tr><th scope="col">Prior Probability</th><th scope="col">Outcomes</th><th scope="col">Occurred</th><th scope="col">Mean Prior</th><th scope="col">Observed Frequency</th></tr></thead>
        <tbody>{report.bins.map(bin => <tr key={bin.lower_percent}>
          <td>{bin.lower_percent}–{bin.upper_percent}%{bin.upper_inclusive ? " inclusive" : " upper exclusive"}</td>
          <td>{bin.count}</td><td>{bin.occurred_count}</td>
          <td>{bin.mean_probability_percent === null ? "Unavailable" : `${bin.mean_probability_percent}%`}</td>
          <td>{bin.observed_frequency_percent === null ? "Unavailable" : `${bin.observed_frequency_percent}%`}</td>
        </tr>)}</tbody></Table>
      <Disclosure title="Forecast Records and Exclusions">
        <FormField label="Forecast Cohort"><Select value={cohort} onChange={event => { setCohort(event.target.value); setOffset(0); }}>
          <option value="all">All Forecast Records</option>
          {report.bins.map(item => <option key={item.lower_percent} value={item.lower_percent}>
            {item.lower_percent}–{item.upper_percent}% · {item.count} included
          </option>)}
          {report.pending_count != null && <option value="pending">Pending</option>}
          {report.pending_count != null && <option value="awaiting-answer">Window Ended, Awaiting Answer</option>}
          <option value="excluded">{report.pending_count == null ? "Excluded or Pending" : "Excluded"}</option>
        </Select></FormField>
        {forecasts.length === 0 && <Empty>No forecast records in this selection.</Empty>}
        {forecasts.slice(start, start + 10).map(forecast => <Disclosure key={forecast.question_id} title={forecast.event}>
          <DescriptionList columns={2} items={[
            { label: "Original Prior", value: `${forecast.probability_percent}%` },
            { label: "Recorded", value: formatDate(forecast.asked_at) },
            { label: "Window Ends (Exclusive UTC)", value: forecast.deadline_exclusive },
            { label: "Reviewed Outcome", value: forecast.outcome ?? "Unknown" },
            { label: "Observation Time", value: forecast.observed_at ?? "Unavailable" },
            { label: "Confirmed Answer Time", value: forecast.answered_at ?? "Unavailable" },
            { label: "Cohort Status", value: forecast.exclusion ? reasons[forecast.exclusion] ?? forecast.exclusion : "Included" },
            { label: "Exact Question", value: forecast.question_version == null
              ? `${forecast.question_id} · Version unavailable`
              : `${forecast.question_id} · v${forecast.question_version}` },
            { label: "Original Rule", value: forecast.rule },
            ...(forecast.answer_explanation ? [{ label: "Confirmed Answer Explanation", value: forecast.answer_explanation }] : []),
          ]} />
          {forecast.question_version != null &&
            <LinkButton href={`${questionsUrl}&question_id=${encodeURIComponent(forecast.question_id)}&question_version=${forecast.question_version}`}
              onClick={openQuestion} wrap>Open This Research Question</LinkButton>}
          {forecast.source_refs.map(ref => <div key={JSON.stringify([ref.kind, ref.source_id, ref.monitor_id, ref.rule_code])}>
            <p>{[ref.kind, ref.source_id, ref.monitor_id, ref.rule_code].filter(Boolean).join(" · ")}</p>
            {ref.available_at_answer === false && <p>Unavailable at answer confirmation.</p>}
            {ref.available_at_answer && forecast.answered_at && <>
              <DescriptionList columns={2} items={[
                { label: "Source Fact Time (UTC)", value: ref.fact_at ?? "Unavailable" },
                { label: "Source Recorded At", value: formatDate(ref.recorded_at) },
              ]} />
              <EvidenceSourceReader subjectId={subjectId} source={ref} asOf={forecast.answered_at} showLocations={false} />
            </>}
          </div>)}
        </Disclosure>)}
        {forecasts.length > 10 && <Paginator offset={start} step={10} hasMore={start + 10 < forecasts.length} onOffsetChange={setOffset} />}
      </Disclosure>
    </>}
    <LinkButton href={questionsUrl} onClick={openQuestion}>Open Research Questions</LinkButton>
  </Card>;
}

"use client";

import { useState } from "react";
import { originalPeriodReviewHref } from "../components/original-period-review";
import { Button, DateRange, DescriptionList, Disclosure, Empty, ErrorNote, FilterBar, Paginator, Table, TextLink } from "../components/ui";
import { useApi } from "../lib/api";
import { historicalTime } from "../lib/historical-trade-plan";

const pageSize = 50;

type ActionTotals = {
  total: number;
  counts: Record<"APPLIED" | "REVISED" | "RESOLVED" | "UNRECORDED" | "UNAVAILABLE", number>;
  known_due_count: number;
  known_open_due_count: number;
  unknown_due_date_count: number;
};
type PeriodSummary = ActionTotals & {
  start: string;
  end: string;
  as_of: string;
  offset: number;
  total_runs: number;
  has_more: boolean;
  runs: (ActionTotals & {
    source: { run_id: string; review_id: string; version: number };
    period_start: string;
    period_end: string;
  })[];
};

export function RetroActionPeriodSummary() {
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [submitted, setSubmitted] = useState<{ start: string; end: string } | null>(null);
  const [page, setPage] = useState<{ offset: number; through: string } | null>(null);
  const reversed = Boolean(start && end && start > end);
  const route = submitted ? `/api/retro/action-period-summary?${new URLSearchParams({ ...submitted,
    ...(page ? { offset: String(page.offset), through: page.through } : {}),
  })}` : "";
  const read = useApi<{ data: PeriodSummary }>(route, { enabled: Boolean(submitted) });
  const result = read.dataRoute === route ? read.data?.data : null;
  const summary = result && result.start === submitted?.start && result.end === submitted?.end
    && result.offset === (page?.offset ?? 0) && historicalTime(result.as_of) !== null
    && (!page || historicalTime(result.as_of) === historicalTime(page.through)) ? result : null;

  return <Disclosure title="Action Outcomes Across Periods" variant="compact">
    <p>Filter by period end date (UTC) across all saved runs. Each run contributes its latest review you accepted.</p>
    <form onSubmit={event => {
      event.preventDefault();
      if (!start || !end || reversed) return;
      if (!page && start === submitted?.start && end === submitted?.end) read.refresh();
      setPage(null);
      setSubmitted({ start, end });
    }}>
      <FilterBar aria-label="Period End Date Range">
        <DateRange start={start} end={end} onStartChange={setStart} onEndChange={setEnd} invalid={reversed} />
        <Button type="submit" disabled={!start || !end || reversed}>Read Period Outcomes</Button>
      </FilterBar>
    </form>
    {reversed && <ErrorNote>End date must be on or after the start date.</ErrorNote>}
    {submitted && (read.loading || (!read.error && read.dataRoute !== route)
      ? <p role="status">Reading saved action outcomes…</p>
      : read.error || !summary
        ? <ErrorNote>Saved action outcomes are unavailable. Submit the date range again to retry.</ErrorNote>
        : <div aria-live="polite">
          <p>{summary.start} to {summary.end} (UTC) · {summary.total_runs} saved {summary.total_runs === 1 ? "run" : "runs"}</p>
          {!summary.runs.length ? <Empty>No accepted reviews in this date range.</Empty> : <>
            <DescriptionList columns={3} items={[
              { label: "Actions", value: summary.total },
              { label: "Adopted", value: summary.counts.APPLIED },
              { label: "Revised", value: summary.counts.REVISED },
              { label: "Explicitly Resolved", value: summary.counts.RESOLVED },
              { label: "Known Due", value: summary.known_due_count },
              { label: "Known Due and Open", value: summary.known_open_due_count },
              { label: "Unknown Due Date", value: summary.unknown_due_date_count },
              { label: "Outcome Unrecorded", value: summary.counts.UNRECORDED },
              { label: "Outcome Unavailable", value: summary.counts.UNAVAILABLE },
            ]} />
            <div className="table-wrap"><Table><thead><tr>
              <th>Period Review</th><th>Actions</th><th>Resolved</th><th>Known Due</th><th>Known Due and Open</th><th>Unknown Due Date</th>
            </tr></thead><tbody>{summary.runs.map(row => <tr key={row.source.run_id}>
              <td><TextLink href={originalPeriodReviewHref({
                runId: row.source.run_id, reviewId: row.source.review_id, version: row.source.version, cutoff: summary.as_of,
              })}>{row.period_start.slice(0, 10)} → {row.period_end.slice(0, 10)} · v{row.source.version}</TextLink></td>
              <td>{row.total}</td><td>{row.counts.RESOLVED}</td><td>{row.known_due_count}</td><td>{row.known_open_due_count}</td><td>{row.unknown_due_date_count}</td>
            </tr>)}</tbody></Table></div>
          </>}
          {(summary.has_more || summary.offset > 0) && <Paginator step={pageSize} offset={summary.offset}
            hasMore={summary.has_more} onOffsetChange={offset => setPage({ offset, through: summary.as_of })}
            summary={<small>Runs {summary.offset + 1}–{summary.offset + summary.runs.length} of {summary.total_runs}</small>} />}
        </div>)}
  </Disclosure>;
}

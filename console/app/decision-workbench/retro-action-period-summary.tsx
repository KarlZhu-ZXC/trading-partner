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

  return <Disclosure title="各时期行动结果" variant="compact">
    <p>按所有保存运行的截止日期（UTC）进行筛选。每个运行贡献其你已接受的最新复核。</p>
    <form onSubmit={event => {
      event.preventDefault();
      if (!start || !end || reversed) return;
      if (!page && start === submitted?.start && end === submitted?.end) read.refresh();
      setPage(null);
      setSubmitted({ start, end });
    }}>
      <FilterBar aria-label="周期结束日期范围">
        <DateRange start={start} end={end} onStartChange={setStart} onEndChange={setEnd} invalid={reversed} />
        <Button type="submit" disabled={!start || !end || reversed}>阅读周期结果</Button>
      </FilterBar>
    </form>
    {reversed && <ErrorNote>结束日期必须在开始日期或之后。</ErrorNote>}
    {submitted && (read.loading || (!read.error && read.dataRoute !== route)
      ? <p role="status">正在读取已保存的行动结果…</p>
      : read.error || !summary
        ? <ErrorNote>已保存的操作结果不可用，请重新提交日期范围以重试。</ErrorNote>
        : <div aria-live="polite">
          <p>{summary.start} 至 {summary.end} (UTC) · {summary.total_runs} 次已保存的运行</p>
          {!summary.runs.length ? <Empty>此日期范围内无已接受的复核。</Empty> : <>
            <DescriptionList columns={3} items={[
              { label: "操作", value: summary.total },
              { label: "已采纳", value: summary.counts.APPLIED },
              { label: "已修订", value: summary.counts.REVISED },
              { label: "明确已解决", value: summary.counts.RESOLVED },
              { label: "已知到期日", value: summary.known_due_count },
              { label: "已知待办与开放事项", value: summary.known_open_due_count },
              { label: "未知到期日", value: summary.unknown_due_date_count },
              { label: "结果未记录", value: summary.counts.UNRECORDED },
              { label: "结果不可用", value: summary.counts.UNAVAILABLE },
            ]} />
            <div className="table-wrap"><Table><thead><tr>
              <th>周期复核</th><th>操作</th><th>已解决</th><th>已知到期日</th><th>已知待办与开放事项</th><th>未知到期日</th>
            </tr></thead><tbody>{summary.runs.map(row => <tr key={row.source.run_id}>
              <td><TextLink href={originalPeriodReviewHref({
                runId: row.source.run_id, reviewId: row.source.review_id, version: row.source.version, cutoff: summary.as_of,
              })}>{row.period_start.slice(0, 10)} → {row.period_end.slice(0, 10)} · v{row.source.version}</TextLink></td>
              <td>{row.total}</td><td>{row.counts.RESOLVED}</td><td>{row.known_due_count}</td><td>{row.known_open_due_count}</td><td>{row.unknown_due_date_count}</td>
            </tr>)}</tbody></Table></div>
          </>}
          {(summary.has_more || summary.offset > 0) && <Paginator step={pageSize} offset={summary.offset}
            hasMore={summary.has_more} onOffsetChange={offset => setPage({ offset, through: summary.as_of })}
            summary={<small>运行记录 {summary.offset + 1}–{summary.offset + summary.runs.length} 共 {summary.total_runs}</small>} />}
        </div>)}
  </Disclosure>;
}

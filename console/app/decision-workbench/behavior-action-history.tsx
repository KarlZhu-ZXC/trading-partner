"use client";

import { displayCode } from "../lib/display-code";
import { useEffect, useState } from "react";
import { Badge, Button, DescriptionList, Disclosure, Empty, ErrorNote, Paginator, formatDate } from "../components/ui";
import { getJson, useApi } from "../lib/api";
import { textStringified as text } from "../lib/coerce";
import { historicalTime } from "../lib/historical-trade-plan";
import {
  decisionSubject, exactPreviousObservation, exactRetroReview, matchesReviewItem,
  historyIds, historyRecord, historyRows, matchesHistoricalDecision, matchesPreviousObservation, matchesRetroReview,
  type HistoryRecord as Dict,
} from "../lib/behavior-action-history";

type HistoryProps = {
  runs: Dict[];
  readFailed: boolean;
  retry: () => void;
  retroRuns: Dict[];
  subjects: Dict[];
  partialFailures: string[];
};
const PAGE_SIZE = 8;
const STATUS_DETAIL: Record<string, string> = {
  NEW: "此操作身份的首次记录观察。",
  PERSISTENT: "此操作身份仍存在于后续的完整源读取中。",
  RESOLVED: "此操作身份在完整源读取中缺失。这并不能证明有所改进。",
  RECURRED: "在已解决的观察之后，该操作身份再次出现。",
};
const joined = (value: unknown, key: string) => historyIds(value, key).join(", ") || "未指定";

function Cohort({ value }: { value: Dict }) {
  return <DescriptionList columns={2} items={[
    { label: "周期", value: `${displayCode(value.period_kind)} · ${text(value.period_start)} → ${text(value.period_end)}` },
    { label: "研究标的", value: joined(value, "subject_ids") },
    { label: "标的", value: joined(value, "instrument_ids") },
    { label: "策略/版本", value: `${text(value.strategy_code, "未指定")} / ${text(value.strategy_version, "未指定")}` },
    { label: "期限/货币", value: `${displayCode(value.horizon, "未指定")} / ${text(value.currency, "未指定")}` },
    { label: "交易周期", value: joined(value, "cycle_ids") },
    { label: "决策", value: joined(value, "decision_ids") },
    { label: "复盘记录", value: joined(value, "retro_run_ids") },
    { label: "回顾性复核", value: joined(value, "retro_review_ids") },
    { label: "复核项目来源键", value: joined(value, "review_item_source_keys") },
  ]} />;
}

function DecisionSource({ subjectId, decisionId, observedAt }: { subjectId: string; decisionId: string; observedAt: unknown }) {
  const [attempt, setAttempt] = useState(0);
  const [data, setData] = useState<Dict | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!attempt) return;
    const controller = new AbortController();
    setBusy(true); setData(null); setFailed(false);
    getJson(`/api/research/${encodeURIComponent(subjectId)}/decisions/${encodeURIComponent(decisionId)}/replay`, controller.signal)
      .then(value => {
        if (controller.signal.aborted) return;
        const next = historyRecord(historyRecord(value).data);
        if (!matchesHistoricalDecision(next, subjectId, decisionId, observedAt)) { setFailed(true); return; }
        setData(next);
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [attempt, subjectId, decisionId, observedAt]);
  return <section aria-label={`决策来源 ${decisionId}`}>
    <p>决策 {decisionId} · 研究标的 {subjectId}</p>
    <Button disabled={busy} onClick={() => setAttempt(value => value + 1)}>{busy ? "阅读决策…" : attempt ? "重新加载对应决策" : "查看对应决策"}</Button>
    {failed ? <ErrorNote>指定的决策来源不可用。重试此读取操作，不会替换为更新的决策。</ErrorNote> : data ? <>
      <h5>{text(data.title)}</h5><p>{text(data.rationale)}</p>
      <p>决策截止时间： {text(data.cutoff)} · 已记录： {text(data.recorded_at)}</p>
      <p>历史覆盖范围： {Object.entries(historyRecord(data.coverage)).map(([key, value]) => `${displayCode(key)}：${displayCode(value)}`).join("；") || "不可用"}</p>
      {historyIds(data, "warnings").length > 0 && <p>覆盖范围警告： {joined(data, "warnings")}</p>}
    </> : null}
  </section>;
}

function PreviousObservation({ item, saved }: {
  item: Dict; saved: ReturnType<typeof exactPreviousObservation>;
}) {
  const [open, setOpen] = useState(false);
  const read = useApi<{ data: { observation: Dict; cohort: Dict } }>(
    `/api/behavior-reviews/observations/${encodeURIComponent(text(item.observation_id))}/previous`,
    { enabled: open && !saved },
  );
  const fetched = read.data?.data;
  const exact = fetched && matchesPreviousObservation(historyRecord(fetched.observation), item);
  const observation = saved?.observation ?? (exact ? fetched.observation : null);
  const cohort = saved ? historyRecord(saved.run.cohort) : historyRecord(fetched?.cohort);
  return <Disclosure title="查看先前观察结果" variant="compact" onToggle={setOpen}>
    {open && (observation ? <>
      <Badge value={text(observation.status)} /><p>{text(observation.action_text)}</p>
      <p>观察时间 {text(observation.observed_at)} · {text(observation.observation_id)}</p>
      <Cohort value={cohort} />
    </> : read.loading ? <p role="status">阅读之前的观察记录…</p> : <>
      <ErrorNote>之前的观察不可用。其保存的引用版本仍被保留。</ErrorNote>
      <Button onClick={read.refresh}>重试前一次观察</Button>
    </>)}
  </Disclosure>;
}

function RetroReviewSource({ id, cutoff, saved }: { id: string; cutoff: string; saved: Dict | null }) {
  const [open, setOpen] = useState(false);
  const path = `/api/retro/review-by-id/${encodeURIComponent(id)}?${new URLSearchParams({ cutoff })}`;
  const read = useApi<{ data: Dict }>(path, { enabled: open && !saved });
  const fetched = read.dataRoute === path ? historyRecord(read.data?.data) : {};
  const review = saved ?? (matchesRetroReview(fetched, id, cutoff) ? fetched : null);
  const summary = review && <>
    <p>运行 {text(review.run_id)} · 保存 v{text(review.version)} · {text(review.created_at)} · {displayCode(review.reviewed_by)}</p>
    <Badge value={text(review.status)} /><p>{text(review.note_markdown, "无复核笔记")}</p>
    <ul>{historyIds(review, "action_items").map((action, index) => <li key={index}>{action}</li>)}</ul>
  </>;
  return <section><h5>交易复盘 · {id}</h5>{saved ? summary :
    <Disclosure title="阅读精确交易复盘" variant="compact" onToggle={setOpen}>
      {open && (summary ?? (read.loading ? <p role="status">正在阅读回顾复核…</p> : <>
        <ErrorNote>截至观测时点，无法读取对应的交易复盘。</ErrorNote>
        <Button onClick={read.refresh}>重试交易复盘</Button>
      </>))}
    </Disclosure>}
  </section>;
}

function ReviewItemSource({ observation, cutoff, sourceKey, index }: {
  observation: string; cutoff: unknown; sourceKey: string; index: number;
}) {
  const [open, setOpen] = useState(false);
  const path = `/api/behavior-reviews/observations/${encodeURIComponent(observation)}/review-item?source_index=${index}`;
  const read = useApi<{ data: Dict }>(path, { enabled: open });
  const data = !read.loading && !read.error && read.dataRoute === path ? read.data?.data : null;
  const at = historicalTime(cutoff);
  const source = historyRecord(data?.item);
  const exact = data?.observation_id === observation && data.source_index === index && at !== null
    && historicalTime(data.observed_at) === at && matchesReviewItem(source, sourceKey, cutoff);
  const observedStatus = data?.observed_status;
  const summary = exact ? <>
    <p>观察时状态 · {typeof observedStatus === "string" ? <Badge value={observedStatus} /> : "未知"}</p>
    <p>当前保存队列状态</p>
    <strong>{text(source.title)}</strong><p>{text(source.detail)}</p><Badge value={text(source.status)} />
    <p>{text(source.review_item_id)} · v{text(source.version)} · 来源 {text(source.source_ref)} · 最后看到 {text(source.last_seen_at)}</p>
  </> : null;
  return <section><h5>复核项目来源 · {sourceKey}</h5>
    <Disclosure title="阅读已保存的复核项" variant="compact" onToggle={setOpen}>
      {open && (summary ?? (read.loading ? <p role="status">正在读取已保存的复核项…</p> : <>
        <ErrorNote>已保存的复核项目来源不可用。</ErrorNote>
        <Button onClick={read.refresh}>重试复核项目</Button>
      </>))}
    </Disclosure>
  </section>;
}

function ActionSources({ item, context }: { item: Dict; context: HistoryProps }) {
  const [opened, setOpened] = useState(false);
  const previous = exactPreviousObservation(context.runs, item);
  const retroIds = historyIds(item, "retro_review_ids"), decisionIds = historyIds(item, "decision_ids"), sourceKeys = historyIds(item, "review_item_source_keys");
  return <>
    <Button onClick={() => setOpened(value => !value)}>{opened ? "关闭操作来源" : "检查操作来源"}</Button>
    {opened && <section aria-label={`资料来源 ${text(item.observation_id)}`}>
      <DescriptionList columns={2} items={[
        { label: "观察记录", value: text(item.observation_id) },
        { label: "稳定行动身份", value: text(item.stable_key) },
        { label: "操作代码", value: displayCode(item.action_code, "未指定") },
        { label: "观察时间", value: text(item.observed_at) },
        { label: "周期关键点", value: text(item.period_key) },
        { label: "群体关键指标", value: text(item.cohort_key) },
        { label: "之前观察", value: text(item.previous_observation_id, "无记录") },
        { label: "交易周期", value: joined(item, "cycle_ids") },
      ]} />
      {item.previous_observation_id ? <PreviousObservation key={text(item.observation_id)} item={item} saved={previous} /> : null}
      {retroIds.map(id => {
        const review = context.partialFailures.includes("retro") ? null : exactRetroReview(context.retroRuns, id, item.observed_at);
        return <RetroReviewSource key={id} id={id} cutoff={text(item.observed_at, "")} saved={review} />;
      })}
      {sourceKeys.map((key, index) => <ReviewItemSource key={key} observation={text(item.observation_id, "")}
        cutoff={item.observed_at} sourceKey={key} index={index} />)}
      {decisionIds.map(id => {
        const subject = context.partialFailures.some(key => ["research_subjects", "research_state"].includes(key)) ? null : decisionSubject(context.subjects, id);
        return subject ? <DecisionSource key={`${subject}:${id}`} subjectId={subject} decisionId={id} observedAt={item.observed_at} /> : <p key={id}>决策 {id}：研究标的精确映射不可用，未尝试读取任何来源。</p>;
      })}
      {retroIds.length === 0 && sourceKeys.length === 0 && decisionIds.length === 0 ? <p>此操作中未记录任何交易复盘、复核项来源或决策参考。</p> : null}
    </section>}
  </>;
}

export function BehaviorActionHistory(props: HistoryProps) {
  const [offset, setOffset] = useState(0);
  const safeOffset = Math.min(offset, Math.max(0, Math.ceil(props.runs.length / PAGE_SIZE) - 1) * PAGE_SIZE);
  return <section aria-label="行为操作历史">
    <h3>行为操作历史</h3>
    <p>其原始范围内的最近保存历史记录： {props.runs.length} 条运行记录，最多展示 50 条。这里仅展示部分历史，不能据此计算当前筛选条件下的复发率。</p>
    <p>操作次数统计的是某动作身份的出现次数，而非错误或独立交易周期。当存在操作码时，身份使用操作码，否则进行大小写和空格规范化，它不会对语义上相似的操作进行归类。</p>
    {props.readFailed ? <><ErrorNote>行为历史读取失败。这并不意味着没有复核记录。</ErrorNote><Button onClick={props.retry}>重试行为历史记录读取</Button></> : props.runs.length === 0 ? <Empty>当前记录中暂无周期行为复盘。</Empty> : <>
      <div className="journal-review-list">{props.runs.slice(safeOffset, safeOffset + PAGE_SIZE).map(run => {
        const cohort = historyRecord(run.cohort), actions = historyRows(run, "action_observations");
        const complete = run.source_read_complete === true && run.status === "COMPLETE";
        return <article className="journal-review-run" key={text(run.run_id)} aria-label={`行为复盘 ${text(run.run_id)}`}>
          <header><div><strong>{displayCode(text(cohort.period_kind))} · {text(cohort.period_start).slice(0, 10)} → {text(cohort.period_end).slice(0, 10)}</strong><small>已记录 {formatDate(run.generated_at)} · {text(run.run_id)}</small></div><Badge value={text(run.status)} /></header>
          <Disclosure title="查看已保存的分组" variant="compact"><Cohort value={cohort} /><p>算法： {text(run.algorithm_version)}</p></Disclosure>
          {!complete && <ErrorNote>来源读取不完整。本次运行无法确认任何操作已消失或改善。 {displayCode(run.source_error_code, "")}</ErrorNote>}
          {historyIds(run, "warning_codes").length > 0 && <p>警告： {joined(run, "warning_codes")}</p>}
          {actions.length === 0 ? <p>{complete ? "本次运行中未记录任何操作观察。" : "此不完整运行暂无操作生命周期结论。"}</p> : actions.map(item => <section key={text(item.observation_id)} aria-label={`操作观察 ${text(item.observation_id)}`}>
            <h4>{text(item.action_text)}</h4><Badge value={text(item.status)} />
            <p>{complete ? STATUS_DETAIL[text(item.status)] ?? "识别不到已保存的生命周期状态。" : "已保存的观察结果保留，本次运行的源数据不完整。"}</p>
            <p>观察次数： {typeof item.occurrence_count === "number" && Number.isSafeInteger(item.occurrence_count) && item.occurrence_count >= 0 ? item.occurrence_count : "不可用"} · 观测到 {formatDate(item.observed_at)}</p>
            {item.resolved_at ? <p>已决议 {text(item.resolved_at)} · {text(item.resolution_note, "未记录判定说明")}</p> : null}
            <ActionSources key={`${text(run.run_id)}:${text(item.observation_id)}`} item={item} context={props} />
          </section>)}
        </article>;
      })}</div>
      {props.runs.length > PAGE_SIZE && <Paginator step={PAGE_SIZE} offset={safeOffset} hasMore={safeOffset + PAGE_SIZE < props.runs.length} onOffsetChange={setOffset} summary={<small>{safeOffset + 1}–{Math.min(safeOffset + PAGE_SIZE, props.runs.length)} 共 {props.runs.length} 已返回的运行</small>} />}
    </>}
  </section>;
}

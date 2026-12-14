"use client";

import { useEffect, useState } from "react";
import { Button, Card, DescriptionList, ErrorNote, QuickLink, formatDate } from "../components/ui";
import { useApi, listOf } from "../lib/api";
import { asRecord as asDict, textStrict as text } from "../lib/coerce";
type Dict = Record<string, unknown>;

export function useResearchChangeReview(subjectId: string) {
  const [pinnedRevisionId, setPinnedRevisionId] = useState<string | null>(null);
  const [pinnedSubjectId, setPinnedSubjectId] = useState<string | null>(null);
  const [researchReturnHref, setResearchReturnHref] = useState<string | null>(null);
  const [changeReviewContext, setChangeReviewContext] = useState<{ id: string; baseline: string | null; offset: string } | null>(null);
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const requested = query.get("subject_id");
    const changeId = query.get("change_id");
    const revisionId = query.get("note_revision_id");
    if (revisionId) {
      setPinnedRevisionId(revisionId);
      setPinnedSubjectId(requested);
    }
    if (requested && changeId) {
      const baseline = query.get("changes_baseline");
      const returnParams = new URLSearchParams({ change_id: changeId });
      if (baseline) returnParams.set("changes_baseline", baseline);
      const offset = query.get("changes_offset");
      if (offset && /^\d+$/.test(offset)) returnParams.set("changes_offset", offset);
      setResearchReturnHref(`/research?${returnParams.toString()}#subject-${encodeURIComponent(requested)}`);
      setPinnedSubjectId(requested);
      setPinnedRevisionId(query.get("note_revision_id"));
      setChangeReviewContext({ id: changeId, baseline, offset: offset && /^\d+$/.test(offset) ? offset : "0" });
    }
  }, []);
  const pinnedObservationApi = useApi<Dict>(
    `/api/observations/${encodeURIComponent(pinnedRevisionId ?? "")}/revision${pinnedSubjectId ? `?subject_id=${encodeURIComponent(pinnedSubjectId)}` : ""}`,
    { enabled: Boolean(pinnedRevisionId && (!pinnedSubjectId || subjectId === pinnedSubjectId)) },
  );
  const pinnedObservation = asDict(pinnedObservationApi.data?.data);
  const pinnedRevisionMatches = text(asDict(pinnedObservation.revision).note_revision_id, "") === pinnedRevisionId && (!pinnedSubjectId || subjectId === pinnedSubjectId);
  const changeReviewApi = useApi<Dict>(
    `/api/research/${encodeURIComponent(pinnedSubjectId ?? "")}/changes?offset=${changeReviewContext?.offset ?? "0"}&limit=25&change_id=${encodeURIComponent(changeReviewContext?.id ?? "")}${changeReviewContext?.baseline ? `&baseline_decision_id=${encodeURIComponent(changeReviewContext.baseline)}` : ""}`,
    { enabled: Boolean(changeReviewContext && pinnedSubjectId && subjectId === pinnedSubjectId) },
  );
  const changeReviewData = asDict(changeReviewApi.data?.data);
  const reviewedChange = text(changeReviewData.subject_id, "") === pinnedSubjectId
    ? listOf<Dict>(changeReviewData, "items").find((item) => item.change_id === changeReviewContext?.id) : undefined;
  const pinnedItems = pinnedRevisionMatches && !pinnedObservationApi.loading && !pinnedObservationApi.error ? [pinnedObservation] : [];
  return { pinnedRevisionId, pinnedSubjectId, researchReturnHref, changeReviewContext, pinnedObservationApi, changeReviewApi, reviewedChange, pinnedItems,
    latestItems: (items: Dict[]) => pinnedRevisionId ? [] : items,
    noteItems: (items: Dict[]) => pinnedRevisionId ? pinnedItems : items,
    reviewWorkflowEnabled: (normal: boolean) => pinnedRevisionId ? pinnedObservation.review_workflow_enabled !== false : normal,
  };
}

export function ResearchChangeReview({ context, subjectId, canRecord, onRecord }: {
  context: ReturnType<typeof useResearchChangeReview>; subjectId: string; canRecord: boolean;
  onRecord: (change: Dict, baselineId: string | null) => void;
}) {
  const { researchReturnHref, pinnedRevisionId, pinnedSubjectId, changeReviewApi, reviewedChange, changeReviewContext } = context;
  return researchReturnHref ? <Card kicker="研究复核" title="复核上下文" action={<QuickLink href={researchReturnHref}>返回研究变更</QuickLink>}>
          <p className="card-note">此复核保留选定的源版本和复核基准。返回研究模块将保持该对比，在研究中选择“最新复核”可转至已确认的决策。</p>
          {changeReviewApi.loading ? <p role="status">加载固定变更…</p> : null}
          {changeReviewApi.error ? <ErrorNote>{changeReviewApi.error}<Button onClick={changeReviewApi.refresh}>重试复核上下文</Button></ErrorNote> : null}
          {reviewedChange && !changeReviewApi.loading && !changeReviewApi.error ? <>
            <h3>{text(reviewedChange.title)}</h3>
            <p>{text(reviewedChange.relation_detail)}</p>
            <DescriptionList items={[
              { label: "前值", value: text(reviewedChange.old_value, "暂无数据") },
              { label: "新值", value: text(reviewedChange.new_value, "暂无数据") },
              { label: "来源", value: text(reviewedChange.source_id) },
              { label: "已记录", value: formatDate(reviewedChange.recorded_at) },
            ]} />
            {!pinnedRevisionId ? <Button disabled={!canRecord || pinnedSubjectId !== subjectId} onClick={() => onRecord(reviewedChange, changeReviewContext?.baseline ?? null)}>记录复核决策</Button> : null}
          </> : null}
          {pinnedRevisionId ? <p>观察修订 <code>{pinnedRevisionId}</code></p> : null}
          {pinnedSubjectId !== subjectId ? <ErrorNote>所选研究标的已变更。在复核此数据源前，请返回原始复核上下文。</ErrorNote> : null}
        </Card> : null;

}

export function PinnedObservationStatus({ context }: { context: ReturnType<typeof useResearchChangeReview> }) {
  if (!context.pinnedRevisionId) return null;
  const api = context.pinnedObservationApi;
  const revisionMatches = text(asDict(asDict(api.data?.data).revision).note_revision_id, "") === context.pinnedRevisionId;
  return <>
    {!context.researchReturnHref && <p>该复核保留原始笔记版本。选择“独立决策记录”可无需模型解读或讨论进行复核。 <QuickLink href="/">返回你的笔记</QuickLink></p>}
    {api.loading ? <p role="status">加载精确观测复核…</p> : null}
    {api.error || (!api.loading && !revisionMatches) ? <ErrorNote>{api.error ?? "请求的笔记修订版本不可用。没有其他修订版本被替代。"}<Button onClick={api.refresh}>重新尝试精确修订</Button></ErrorNote> : null}
  </>;
}

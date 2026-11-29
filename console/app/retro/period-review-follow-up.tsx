"use client";

import { ConsoleShell } from "../components/console-shell";
import { OriginalPeriodReview, type OriginalPeriodReviewSource } from "../components/original-period-review";
import { Button, Card, ErrorNote, LinkButton } from "../components/ui";
import { RetroReviewList } from "../decision-workbench/retro-review-list";
import { useApi } from "../lib/api";
import { asObject } from "../lib/coerce";
import { RetroActionFollowUp } from "./retro-action-follow-up";

export function PeriodReviewFollowUp({ runId, source }: { runId: string; source?: OriginalPeriodReviewSource }) {
  const read = useApi<{ data: Record<string, unknown> }>(`/api/retro/${encodeURIComponent(runId)}/detail`);
  const run = read.data?.data;
  const latest = asObject(run?.latest_review);
  const exact = run?.run_id === runId && Array.isArray(run.findings)
    && (run.latest_review === null || (latest.run_id === runId && typeof latest.version === "number"
      && Number.isSafeInteger(latest.version) && latest.version > 0));
  const unavailable = Boolean(read.error) || (!read.loading && !exact);
  return <ConsoleShell active="decision-workbench">
    <Card title="Period Review Follow-Up" action={<LinkButton href="/decision-workbench#reviews">Open Journal Reviews</LinkButton>}>
      {source && <OriginalPeriodReview key={JSON.stringify(source)} {...source} linkToFollowUp={false}>
        {source.action !== undefined && <RetroActionFollowUp
          reference={{ ...source, action: source.action }} />}
      </OriginalPeriodReview>}
      {read.loading && <p role="status">Reading the saved period review…</p>}
      {unavailable && <><ErrorNote>The saved period review could not be verified.</ErrorNote>
        <Button onClick={read.refresh}>Retry Period Review Read</Button></>}
      {exact && <RetroReviewList runs={[run]} onUpdated={read.refresh} readUnavailable={read.loading || unavailable} />}
    </Card>
  </ConsoleShell>;
}

import { redirect } from "next/navigation";
import { historicalTime } from "../lib/historical-trade-plan";
import { PeriodReviewFollowUp } from "./period-review-follow-up";

/** Compatibility route for bookmarks created before Journal absorbed period reviews. */
export default async function TradeRetroPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { run_id, review_id, version, cutoff, action } = await searchParams;
  if (typeof run_id !== "string" || !/^retro_[a-z0-9_-]{1,100}$/.test(run_id)) {
    redirect("/decision-workbench#reviews");
  }
  const sourceVersion = Number(version);
  const sourceAction = action === undefined ? undefined : Number(action);
  const source = typeof review_id === "string" && /^retro_review_[a-z0-9_-]{1,100}$/.test(review_id)
    && typeof version === "string" && Number.isSafeInteger(sourceVersion) && sourceVersion > 0
    && typeof cutoff === "string" && historicalTime(cutoff) !== null
    && (sourceAction === undefined || (typeof action === "string" && Number.isInteger(sourceAction) && sourceAction >= 1 && sourceAction <= 20))
    ? { runId: run_id, reviewId: review_id, version: sourceVersion, cutoff, action: sourceAction }
    : undefined;
  return <PeriodReviewFollowUp key={run_id} runId={run_id} source={source} />;
}

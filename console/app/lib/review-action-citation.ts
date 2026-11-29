export type ReviewReference = { runId: string; reviewId: string; version: number };
export type ReviewActionCitation = ReviewReference & { action: number; readAt?: string };

const sourcePrefix = "来源：";
const decisionPrefix = " · 原判断 ";
const readAtPrefix = " · 读取截止 ";
const referencePattern = String.raw`(retro_[a-z0-9_-]+) / (retro_review_[a-z0-9_-]+) v([1-9]\d*) #([1-9]\d?)`;

export function reviewActionLabel({ runId, reviewId, version, action }: ReviewActionCitation) {
  return `${runId} / ${reviewId} v${version} #${action}`;
}

export function reviewActionSource(reference: ReviewActionCitation, decisions: string[]) {
  return sourcePrefix + reviewActionLabel(reference) + decisionPrefix + decisions.join(", ")
    + (reference.readAt ? readAtPrefix + reference.readAt : "");
}

export function readReviewActionCitations(rationale: unknown): ReviewActionCitation[] {
  if (typeof rationale !== "string") return [];
  const references = new Map<string, ReviewActionCitation>();
  const pattern = new RegExp(`^${sourcePrefix}${referencePattern}${decisionPrefix}([^\\r\\n]*)`, "gm");
  for (const [, runId, reviewId, version, action, rest] of rationale.matchAll(pattern)) {
    const readAt = rest.split(readAtPrefix)[1]?.trim();
    const reference = { runId, reviewId, version: Number(version), action: Number(action), readAt };
    if (Number.isSafeInteger(reference.version) && reference.action <= 20) {
      references.set(reviewActionLabel(reference), reference);
    }
  }
  return [...references.values()];
}

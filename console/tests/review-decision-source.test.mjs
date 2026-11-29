import assert from "node:assert/strict";
import test from "node:test";
import { reviewDecisionBinding, reviewDecisionPath, matchesReviewDecision } from "../app/lib/review-decision-source.ts";
const item = { review_item_id: "review_synthetic", version: 2, source_type: "DECISION_REVIEW_DUE", source_key: "decision-review-due-decision_original", source_ref: "decision_original", subject_id: "case_original", first_seen_at: "2026-10-23T00:00:00Z" };
const binding = reviewDecisionBinding(item);
const response = () => ({ subject_id: "case_original", decision_id: "decision_original", cutoff: "2026-08-01T00:00:00Z", recorded_at: "2026-10-01T00:00:00Z", generated_at: "2026-10-24T00:00:00Z", revisions: [{ revision_id: "revision_original", thesis_id: "thesis_original", subject_id: "case_original", revision_no: 1, confirmed_at: "2026-07-01T00:00:00Z", assumptions: [{ assumption_id: "assumption_original", thesis_id: "thesis_original", subject_id: "case_original", revision_no: 1, confirmed_at: "2026-07-02T00:00:00Z", status: null }] }] });
test("only exact durable due-Decision identities can open the source reader", () => {
  assert.equal(binding.decisionId, "decision_original");
  assert.equal(reviewDecisionPath(binding), "/api/research/case_original/decisions/decision_original/replay");
  for (const key of ["review_item_id", "version", "source_key", "source_ref", "subject_id", "first_seen_at"]) assert.equal(reviewDecisionBinding({ ...item, [key]: null }), null);
  for (const value of [0, 1.2, "2", true]) assert.equal(reviewDecisionBinding({ ...item, version: value }), null);
  assert.equal(reviewDecisionBinding({ ...item, first_seen_at: "2026-10-23T00:00:00" }), null);
  assert.equal(reviewDecisionBinding({ ...item, source_type: "SCORECARD_GAP" }), null);
});
test("backdated Decision records use event-time replay while record visibility must precede the reminder", () => {
  assert.equal(matchesReviewDecision(response(), binding), true);
  assert.equal(matchesReviewDecision({ ...response(), recorded_at: "2026-10-23T01:00:00Z" }, binding), false);
  assert.equal(matchesReviewDecision({ ...response(), cutoff: "2026-10-25T00:00:00Z" }, binding), false);
  assert.equal(matchesReviewDecision({ ...response(), cutoff: "2026-10-01T00:00:00.000001Z" }, binding), false);
  for (const key of ["decision_id", "subject_id", "cutoff", "recorded_at", "generated_at"]) assert.equal(matchesReviewDecision({ ...response(), [key]: "wrong" }, binding), false);
});
test("a malformed or missing historical Plan never hides a valid original Decision", () => {
  assert.equal(matchesReviewDecision({ ...response(), trade_plan_id: "plan_original", trade_plan_version: 2, trade_plan: null, coverage: { trade_plan: "UNAVAILABLE" } }, binding), true);
  assert.equal(matchesReviewDecision({ ...response(), trade_plan: { plan_id: "wrong", subject_id: "other" } }, binding), true);
});
test("nested original Thesis and assumptions cannot be substituted from a newer or different scope", () => {
  for (const [key, value] of [["subject_id", "case_other"], ["confirmed_at", "2026-09-01T00:00:00Z"], ["revision_no", 0]]) {
    const data = response(); data.revisions[0][key] = value;
    assert.equal(matchesReviewDecision(data, binding), false);
  }
  for (const [key, value] of [["subject_id", "case_other"], ["thesis_id", "thesis_other"], ["revision_no", 2], ["confirmed_at", "2026-09-01T00:00:00Z"]]) {
    const data = response(); data.revisions[0].assumptions[0][key] = value;
    assert.equal(matchesReviewDecision(data, binding), false);
  }
  assert.equal(matchesReviewDecision({ ...response(), revisions: [] }, binding), true);
});

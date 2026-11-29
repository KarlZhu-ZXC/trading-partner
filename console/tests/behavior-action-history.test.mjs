import assert from "node:assert/strict";
import test from "node:test";
import { decisionSubject, exactPreviousObservation, exactRetroReview, matchesHistoricalDecision, matchesReviewItem } from "../app/lib/behavior-action-history.ts";
const cutoff = "2026-10-22T00:00:00Z";
const review = { review_id: "review_exact", run_id: "retro_exact", version: 1, created_at: "2026-10-01T00:00:00Z" };
test("Retro source matches an immutable ID at the observation cutoff, never latest or ambiguous", () => {
  const run = { run_id: "retro_exact", review_history: [review], latest_review: { ...review, review_id: "review_latest", version: 2 } };
  assert.deepEqual(exactRetroReview([run], "review_exact", cutoff), review);
  for (const id of ["review_latest", "missing"]) assert.equal(exactRetroReview([run], id, cutoff), null);
  assert.equal(exactRetroReview([run], "review_exact", "2026-09-01T00:00:00Z"), null);
  const slightlyLater = { ...run, review_history: [{ ...review, created_at: "2026-10-22T00:00:00.000001Z" }] };
  assert.equal(exactRetroReview([slightlyLater], "review_exact", cutoff), null);
  assert.equal(exactRetroReview([{ ...run, run_id: "wrong" }], "review_exact", cutoff), null);
  assert.equal(exactRetroReview([run, run], "review_exact", cutoff), null);
});
test("previous observation preserves its own scope and rejects wrong action, future and ambiguous IDs", () => {
  const item = { observation_id: "obs_1", run_id: "run_1", stable_key: "action_a", observed_at: "2026-10-01T00:00:00Z" };
  const run = { run_id: "run_1", cohort: { subject_ids: ["case_old"] }, action_observations: [item] };
  const current = { previous_observation_id: "obs_1", stable_key: "action_a", observed_at: cutoff };
  assert.deepEqual(exactPreviousObservation([run], current), { run, observation: item });
  assert.equal(exactPreviousObservation([run], { ...current, stable_key: "different" }), null);
  assert.equal(exactPreviousObservation([run], { ...current, observed_at: "2026-09-01T00:00:00Z" }), null);
  const slightlyLater = { ...item, observed_at: "2026-10-22T00:00:00.000001Z" };
  assert.equal(exactPreviousObservation([{ ...run, action_observations: [slightlyLater] }], current), null);
  assert.equal(exactPreviousObservation([run, run], current), null);
  assert.equal(exactPreviousObservation([], current), null);
});
test("Decision source mapping and replay require exact identities and a historical cutoff", () => {
  const subjects = [{ subject: { subject_id: "case_exact", decision_ids: ["decision_exact"] } }];
  assert.equal(decisionSubject(subjects, "decision_exact"), "case_exact");
  assert.equal(decisionSubject(subjects, "missing"), null);
  assert.equal(decisionSubject([...subjects, { subject: { subject_id: "case_other", decision_ids: ["decision_exact"] } }], "decision_exact"), null);
  const response = { subject_id: "case_exact", decision_id: "decision_exact", cutoff: "2026-10-01T00:00:00Z", recorded_at: "2026-10-02T00:00:00Z" };
  assert.equal(matchesHistoricalDecision(response, "case_exact", "decision_exact", cutoff), true);
  for (const field of ["subject_id", "decision_id", "cutoff", "recorded_at"]) assert.equal(matchesHistoricalDecision({ ...response, [field]: "wrong" }, "case_exact", "decision_exact", cutoff), false);
  assert.equal(matchesHistoricalDecision({ ...response, recorded_at: "2026-11-01T00:00:00Z" }, "case_exact", "decision_exact", cutoff), false);
});
test("Review Item source uses the complete key and observation cutoff", () => {
  const row = { source_key: "retro:exact", review_item_id: "item_exact", version: 2, first_seen_at: cutoff };
  assert.equal(matchesReviewItem(row, "retro:exact", cutoff), true);
  assert.equal(matchesReviewItem(row, "retro:other", cutoff), false);
  assert.equal(matchesReviewItem(row, "retro:exact", "2026-10-21T23:59:59.999999Z"), false);
});

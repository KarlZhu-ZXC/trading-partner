import test from "node:test";
import assert from "node:assert/strict";
import { processMaterials, processPrompt } from "../app/lib/process-materials.ts";
import { syntheticHistoricalPlan } from "./fixtures/historical-trade-plan.ts";
const at = "2026-10-01T00:00:00Z", after = "2026-10-12T00:00:00Z", subject = "case_sample", id = "decision_sample";
const plan = syntheticHistoricalPlan(subject);
const decision = { subject_id: subject, decision_id: id, decided_at: at, recorded_at: at, trade_plan_id: plan.plan_id, trade_plan_version: 2, title: "PRIVATE_TITLE" };
const source = { source: { kind: "EVIDENCE", source_id: "evidence_verified" }, fact_at: at, recorded_at: at, title: "PRIVATE_SOURCE", body: "PRIVATE_BODY" };
const replay = { ...decision, cutoff: at, generated_at: after, rationale: "PRIVATE_RATIONALE", sources: [source, { ...source, source: { kind: "EVIDENCE", source_id: "late_source" }, fact_at: after }],
  trade_plan: plan, coverage: { trade_plan: "COMPLETE" } };
const review = { run_id: "retro_a", review_id: "review_a", review_version: 3, generated_at: after, reviewed_at: after, decision_ids: [id], review_note: "PRIVATE_REVIEW", account_ref: "PRIVATE_ACCOUNT" };

test("selected indexes distinguish original references, later period scope, and private or missing material", () => {
  const original = processMaterials(decision, replay, [review], "cutoff", after);
  assert.deepEqual(original.map(row => row.id), ["decision", "plan", "source:EVIDENCE:evidence_verified"]);
  const full = processMaterials(decision, replay, [review, { ...review, reviewed_at: at }, { ...review, decision_ids: ["other"] }, { ...review, review_version: null }], "followup", after);
  assert.equal(full.length, 4); assert.equal(full.at(-1).id, "review:retro_a:3:review_a");
  const prompt = processPrompt("review", [full.at(-1)], "followup", decision, after);
  assert.ok(prompt.includes(`retro_a 含该判断；人工复盘 review_a v3，记录于 ${after}，读取截止 ${after}`));
  assert.doesNotMatch(prompt, /PRIVATE_|evidence_verified|trade_plan_|decision_sample/);
  const decisionOnly = processPrompt("review", [full[0]], "followup", decision, after);
  assert.match(decisionOnly, /判断 decision_sample/);
  assert.doesNotMatch(decisionOnly, /review_a|evidence_verified|trade_plan_/);
  assert.equal(processPrompt("review", [], "cutoff", decision, after), "");
  assert.deepEqual(processMaterials(decision, { ...replay, decision_id: "wrong" }, [], "followup", after), []);
  assert.deepEqual(processMaterials(decision, { ...replay, cutoff: "2026-10-01T00:00:00" }, [], "followup", after), []);
});

test("a backfilled Decision does not supply its saved record or Plan binding to cutoff materials", () => {
  const late = "2026-10-01T00:00:00.000001Z";
  const backfilled = { ...decision, recorded_at: late };
  const response = { ...replay, recorded_at: late };
  const original = processMaterials(backfilled, response, [], "cutoff", after);
  assert.deepEqual(original.map(row => row.id), ["source:EVIDENCE:evidence_verified"]);
  const prompt = processPrompt("chronology", original, "cutoff", backfilled, after);
  assert.match(prompt, /判断后来才入库/);
  assert.ok(prompt.includes(`复核截止 ${at}`));
  assert.doesNotMatch(prompt, /decision_sample|trade_plan_/);
  assert.deepEqual(processMaterials(backfilled, response, [], "followup", after).map(row => row.id),
    ["decision", "plan", "source:EVIDENCE:evidence_verified"]);
});

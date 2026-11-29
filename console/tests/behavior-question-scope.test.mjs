import test from "node:test";
import assert from "node:assert/strict";
import { behaviorQuestionRequest, matchesBehaviorSubjects, matchesQuestionCohort } from "../app/lib/behavior-question-scope.ts";

test("a method-only read inherits the original subject, account, currency, classifications and exact period", () => {
  const cohort = { strategy_code: "main", strategy_version: null, horizon: null, instrument_ids: ["s2", "s1"], classifications: ["HEDGE"], currency: "HKD",
    start: "2026-06-01T20:00:00.000003Z", end: "2026-07-01T20:00:00Z", account_refs: ["a"] };
  const criteria = { strategy: "", version: "2", horizon: "swing" };
  const req = behaviorQuestionRequest(cohort, "case_exact", ["a"], criteria);
  assert.deepEqual(req, { ...cohort, strategy_version: "2", horizon: "swing", operation: "behavior_summary", case_id: "case_exact", account_refs: ["a"] });
  const exact = { ...req, instrument_ids: ["s1", "s2"], start: "2026-06-01T16:00:00.000003-04:00" };
  assert.ok(matchesQuestionCohort(exact, req));
  for (const patch of [{ start: "2026-06-01T20:00:00.000002Z" }, { currency: "USD" }, { horizon: null }, { strategy_version: "3" }, { classifications: [] }, { instrument_ids: ["s2"] }])
    assert.equal(matchesQuestionCohort({ ...exact, ...patch }, req), false);
  assert.equal(behaviorQuestionRequest({ ...cohort, instrument_ids: undefined }, "case_exact", ["a"], criteria), null);
  assert.equal(behaviorQuestionRequest(cohort, "case_exact", ["b"], criteria), null);
  assert.equal(matchesQuestionCohort({ ...exact, account_refs: ["b"] }, req), false);
  assert.equal(matchesQuestionCohort({ ...exact, account_refs: undefined }, req), false);
  assert.equal(matchesQuestionCohort({ ...exact, providers: ["schwab"] }, req), false);
});

test("method filters preserve a multi-Subject cohort even with a different open editor", () => {
  const base = { subject_ids: ["case_a", "case_b"], strategy_code: null, strategy_version: null, horizon: null, instrument_ids: [], classifications: [], currency: null, start: null, end: null };
  const req = behaviorQuestionRequest(base, "case_editor", [], { strategy: "v", version: "", horizon: "" });
  assert.equal(req.case_id, null);
  assert.deepEqual(req.subject_ids, ["case_a", "case_b"]);
  assert.ok(matchesQuestionCohort({ ...base, strategy_code: "v" }, req));
  assert.equal(matchesQuestionCohort({ ...base, subject_ids: ["case_a"], strategy_code: "v" }, req), false);
});

test("a legacy unverified union and a mismatched current scope cannot display as the selected Subjects", () => {
  assert.equal(matchesBehaviorSubjects({}, ["a", "b"], "behavior_summary_v4"), false);
  assert.equal(matchesBehaviorSubjects({}, [], "behavior_summary_v5"), false);
  assert.equal(matchesBehaviorSubjects({ subject_ids: ["b", "a"] }, ["a", "b"], "behavior_summary_v5"), true);
  assert.equal(matchesBehaviorSubjects({ subject_ids: ["a"] }, ["a", "b"], "behavior_summary_v5"), false);
});

import assert from "node:assert/strict";
import test from "node:test";
import { activityKey, executionActivities, latestActivityAnnotation, matchesExecutionDecision } from "../app/lib/execution-review.ts";
import { journalReceiptMarker, verifyExecutionSave } from "../app/lib/journal-receipt.ts";

const fill = { provider: "schwab", account_ref: "synthetic-a", provider_transaction_id: "same-id", kind: "TRADE" };
test("fill identity includes provider and account, with cycle activity duplicates removed", () => {
  const other = { ...fill, account_ref: "synthetic-b" };
  assert.notEqual(activityKey(fill), activityKey(other));
  assert.equal(activityKey({ ...fill, provider: "" }), null);
  assert.equal(executionActivities([fill, { ...fill }, other, { ...fill, kind: "DIVIDEND" }]).length, 2);
  assert.deepEqual(executionActivities([{ ...fill, kind: "trade" }, { ...other, kind: "dividend" }]), [{ ...fill, kind: "trade" }]);
  assert.equal(latestActivityAnnotation([{ ...other, version: 9 }, { ...fill, version: 2 }, { ...fill, version: 1 }], fill).version, 2);
});
test("save acknowledgement verifies the exact request, version, relationship and actor", async () => {
  const request = { ...fill, expected_version: 2, idempotency_key: "console-execution-review:00000000-0000-4000-8000-000000000001", status: "LINKED_DECISION_PLAN", decision_id: "decision_a", subject_id: "case_a", note: "Synthetic execution note" };
  const receipt = { ...request, annotation_id: "activity_annotation_a", version: 3, actor: "user" };
  const marker = await journalReceiptMarker("execution", request);
  assert.equal((await verifyExecutionSave(marker, receipt)).id, receipt.annotation_id);
  for (const [key, value] of [["account_ref", "other"], ["provider", "moomoo"], ["decision_id", "decision_b"], ["version", 4], ["actor", "external_agent"], ["idempotency_key", "other"], ["trade_plan_version", 5], ["note", "Another note"]]) {
    await assert.rejects(verifyExecutionSave(marker, { ...receipt, [key]: value }));
  }
});
test("replay cannot substitute another Decision or a naive or inconsistent cutoff", () => {
  const replay = { subject_id: "case_a", decision_id: "decision_a", rationale: "Synthetic rationale", cutoff: "2026-10-01T12:00:00Z", recorded_at: "2026-10-02T12:00:00Z" };
  assert.equal(matchesExecutionDecision(replay, "case_a", "decision_a"), true);
  assert.equal(matchesExecutionDecision(replay, "case_b", "decision_a"), false);
  assert.equal(matchesExecutionDecision(replay, "case_a", "decision_b"), false);
  assert.equal(matchesExecutionDecision({ ...replay, cutoff: "2026-10-01T12:00:00" }, "case_a", "decision_a"), false);
  assert.equal(matchesExecutionDecision({ ...replay, cutoff: "2026-10-02T12:00:00.000001Z" }, "case_a", "decision_a"), false);
});

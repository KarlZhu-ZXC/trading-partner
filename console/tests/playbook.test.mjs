import test from "node:test";
import assert from "node:assert/strict";
import { playbookReviewText } from "../app/lib/playbook.ts";
import { syntheticPlaybookVersion } from "../dev/playbook-fixtures.ts";
import { journalReceiptMarker, pendingReceipt, rememberJournalMarker, verifyJournalReceipt } from "../app/lib/journal-receipt.ts";

test("a selected Playbook needs explicit choices and retains the exact original version", () => {
  const version = syntheticPlaybookVersion();
  assert.equal(playbookReviewText(version, []), null);
  const review = playbookReviewText(version, ["CHECKED", "REVISE"]);
  assert.match(review, /Needs a method revision/);
  assert.ok(review.includes(version.version_id));
  assert.ok(review.includes(version.snapshot.rules[0]));
});

test("Decision recovery also verifies the exact selected method version", async () => {
  const storage = new Map();
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true,
    value: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) } });
  try {
    const version = syntheticPlaybookVersion();
    const id = "console-journal-decision-00000000-0000-4000-8000-000000000001";
    const request = { idempotency_key: id, case_id: "case_synthetic", strategy_code: version.snapshot.method_code,
      strategy_version: version.version_id, decided_by: "user", primary_instrument_id: "equity:US:SAMPLE" };
    assert.equal(rememberJournalMarker(await journalReceiptMarker("decision", request)), true);
    const marker = pendingReceipt("decision");
    const result = { request_id: id, status: "RECORDED", receipt: { ...request, subject_id: request.case_id, decision_id: "decision_synthetic" } };
    assert.deepEqual(await verifyJournalReceipt(marker, result), {
      id: "decision_synthetic",
      anchor: { kind: "decision", subject_id: "case_synthetic", decision_id: "decision_synthetic" },
      execution: { id: "decision_synthetic", subjectId: "case_synthetic", instrumentId: "equity:US:SAMPLE" },
    });
    await assert.rejects(verifyJournalReceipt(marker, { ...result, receipt: { ...result.receipt, strategy_version: "journal_other" } }));
    await assert.rejects(verifyJournalReceipt(marker, { ...result, receipt: { ...result.receipt, primary_instrument_id: "equity:US:OTHER" } }));
  } finally { delete globalThis.sessionStorage; }
});

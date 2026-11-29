import assert from "node:assert/strict";
import test from "node:test";
import { matchesProcess, processActivityRows, processAnchorKey } from "../app/lib/investment-process.ts";

const anchor = { kind: "activity", provider: "schwab", account_ref: "synthetic-a", provider_transaction_id: "shared" };
const detail = { anchor, generated_at: "2026-11-06T12:00:00Z", note: null, decisions: [], activities: [{ identity: anchor, annotation: null, transaction: null }], reviews: [], coverage: {}, warnings: [] };

test("process responses remain bound to exact source revision or provider/account/activity", () => {
  assert.equal(matchesProcess(detail, anchor), true);
  for (const [field, value] of [["provider", "moomoo"], ["account_ref", "synthetic-b"], ["provider_transaction_id", "other"]]) {
    assert.equal(matchesProcess({ ...detail, anchor: { ...anchor, [field]: value } }, anchor), false);
  }
  const note = { kind: "note", note_revision_id: "revision_one" };
  assert.equal(matchesProcess({ ...detail, anchor: { ...note, note_revision_id: "revision_two" } }, note), false);
  assert.equal(matchesProcess({ ...detail, anchor: note, note: { note_revision_id: "revision_two" } }, note), false);
  assert.equal(matchesProcess({ ...detail, anchor: note, decisions: [{ external_note_revision_id: "other" }] }, note), false);
  assert.equal(matchesProcess({ ...detail, activities: [{ identity: anchor, transaction: { ...anchor, account_ref: "b" } }] }, anchor), false);
  assert.equal(matchesProcess({ ...detail, note: { note_revision_id: "unlinked" } }, anchor), false);
  assert.equal(matchesProcess({ ...detail, activities: [] }, anchor), false);
  assert.equal(matchesProcess({ ...detail, decisions: [{ decision_id: "another", subject_id: "elsewhere" }] }, anchor), false);
  assert.equal(matchesProcess({ ...detail, anchor: {} }, {}), false);
  assert.equal(processAnchorKey({ kind: "activity", provider: "schwab", account_ref: "" }), null);
  assert.notEqual(processAnchorKey({ ...anchor, account_ref: "a:b", provider_transaction_id: "c" }), processAnchorKey({ ...anchor, account_ref: "a", provider_transaction_id: "b:c" }));
});

test("Decision selection keeps exact links separate, while retaining an unlinked anchor", () => {
  const activities = [
    { identity: anchor, transaction: null, annotation: null },
    { identity: { ...anchor, provider_transaction_id: "linked-a" }, transaction: null, annotation: { decision_id: "decision_a" } },
    { identity: { ...anchor, provider_transaction_id: "linked-b" }, transaction: null, annotation: { decision_id: "decision_b" } },
  ];
  assert.deepEqual(processActivityRows({ ...detail, activities }, "decision_a"), activities.slice(0, 2));
  assert.deepEqual(processActivityRows({ ...detail, activities }, ""), activities);
});

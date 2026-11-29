import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSleeveRecovery, sleeveDraftIdentity } from "../app/lib/position-sleeves.ts";

test("recovery retains only opaque slot and request identities", () => {
  const slot_key = `sleeve:${"a".repeat(64)}`;
  const request_id = "console-sleeve-00000000-0000-4000-8000-000000000001";
  assert.deepEqual(parseSleeveRecovery(JSON.stringify({ slot_key, request_id, private_text: "Synthetic excluded" })), { slot_key, request_id });
  assert.equal(parseSleeveRecovery("{}"), null);
  assert.equal(parseSleeveRecovery("invalid"), null);
});

test("draft identity includes transfer ordering and opening verification", () => {
  const move = { from_sleeve: "UNASSIGNED", to_sleeve: "TACTICAL", quantity: "5", effective_at: "2026-11-01T00:00:00Z" };
  assert.notEqual(sleeveDraftIdentity([move], false), sleeveDraftIdentity([move], true));
  assert.notEqual(sleeveDraftIdentity([move, { ...move, quantity: "2" }], true), sleeveDraftIdentity([{ ...move, quantity: "2" }, move], true));
});

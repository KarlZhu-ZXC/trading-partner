import test from "node:test";
import assert from "node:assert/strict";
import { decodeReadingCursor, matchesRange, orderedRange, readingScopeKey } from "../app/lib/process-reading-range.ts";
import { discardUnreadableReceipt, journalReceiptMarker, pendingReceipt, rememberJournalMarker, releaseJournalRequest, verifyJournalReceipt } from "../app/lib/journal-receipt.ts";

test("frozen membership deduplicates full identities, orders microseconds and screens out foreign ranges", () => {
  const id = "x".repeat(32), scope = { mode: "notes", subject_id: "", subjects: [], instruments: [], sort: "oldest", search: "" };
  const anchor = id => ({ kind: "note", note_revision_id: id });
  const a = { anchor: anchor("a"), at: "2026-05-01T00:00:00.000002Z" };
  const b = { anchor: anchor("b"), at: "2026-05-01T00:00:00.000001Z" };
  const items = orderedRange([a, a, b], "oldest");
  assert.deepEqual(items.anchors, [b.anchor, a.anchor]);
  assert.equal(matchesRange({ session_id: id, scope, anchors: items.anchors }, id, "notes"), true);
  assert.equal(matchesRange({ session_id: id, scope, anchors: [a.anchor, a.anchor] }, id, "notes"), false);
  assert.equal(matchesRange({ session_id: id, scope, anchors: items.anchors }, id, "execution"), false);
  assert.equal(decodeReadingCursor('{"id":"short","index":0,"section":"reviews"}'), null);
  assert.equal(readingScopeKey(scope), readingScopeKey({ search: "", ...scope }));
});

test("tab recovery retains only request identity and scope fingerprint, including exact account and versions", async () => {
  const storage = new Map();
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: { getItem: k => storage.get(k) ?? null, setItem: (k,v) => storage.set(k,v), removeItem: k => storage.delete(k) } });
  try {
    const id = "console-execution-review:00000000-0000-4000-8000-000000000001";
    const request = { idempotency_key: id, expected_version: 1, account_ref: "synthetic-private", provider: "schwab", provider_transaction_id: "same", status: "UNPLANNED", note: "private synthetic draft" };
    const original = await journalReceiptMarker("execution", request);
    assert.equal(rememberJournalMarker(original), true);
    assert.doesNotMatch([...storage.values()].join(""), /synthetic|UNPLANNED|same/);
    const marker = pendingReceipt("execution");
    assert.equal(discardUnreadableReceipt("execution"), false);
    storage.set("trading-partner:journal-receipt:decision", "invalid");
    assert.equal(discardUnreadableReceipt("decision"), true);
    assert.deepEqual(pendingReceipt("execution"), marker);
    const receipt = { ...request, actor: "user", version: 2, annotation_id: "activity_annotation_synthetic", note_sha256: original.noteSha256 };
    const result = { request_id: id, status: "RECORDED", receipt };
    assert.deepEqual(await verifyJournalReceipt(marker, result), {
      id: receipt.annotation_id,
      anchor: { kind: "activity", provider: "schwab", account_ref: "synthetic-private", provider_transaction_id: "same" },
    });
    await assert.rejects(verifyJournalReceipt(marker, { ...result, receipt: { ...receipt, account_ref: "other" } }));
    await assert.rejects(verifyJournalReceipt(marker, { ...result, receipt: { ...receipt, note_sha256: "0".repeat(64) } }));
    assert.equal(await verifyJournalReceipt(marker, { request_id: id, status: "NOT_FOUND", receipt: null }), null);
    const changed = await journalReceiptMarker("execution", { ...request, expected_version: 2 });
    assert.throws(() => rememberJournalMarker(changed));
    releaseJournalRequest("execution", "foreign");
    assert.deepEqual(pendingReceipt("execution"), marker);
    releaseJournalRequest("execution", id);
    assert.equal(pendingReceipt("execution"), null);
    globalThis.sessionStorage.setItem = () => { throw new DOMException("Disabled", "SecurityError"); };
    assert.equal(rememberJournalMarker(original), false);
  } finally { delete globalThis.sessionStorage; }
});

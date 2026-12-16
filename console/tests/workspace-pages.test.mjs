import assert from "node:assert/strict";
import test from "node:test";
import { verifiedWorkspace } from "../app/lib/saved-workspace.ts";

const ref = "equity:US:SYN";
const at = "2026-11-02T18:00:00.000001Z";
const newer = "2026-11-02T18:00:00.000002Z";
const trade = { ref: "same-fill", kind: "trade", provider: "schwab", account_ref: "first", instrument_id: ref, at };
const page = (...items) => ({
  as_of: at, instrument_id: ref, unavailable: [], holdings: [],
  groups: { trade: { items, offset: 0, next: null } },
});

test("workspace keeps separate accounts distinct and refuses future or duplicate records", () => {
  const second = { ...trade, account_ref: "second" };
  assert.ok(verifiedWorkspace(page(trade, second), ref));
  assert.equal(verifiedWorkspace(page(trade, trade), ref), false);
  assert.equal(verifiedWorkspace(page({ ...trade, source_at: newer }), ref), false);
  assert.equal(verifiedWorkspace(page({ ...trade, at: newer }), ref), false);
  assert.equal(verifiedWorkspace(page({ ...trade, account_ref: null }), ref), false);
  assert.equal(verifiedWorkspace({ ...page(), groups: { holdings: { items: [] } } }, ref), false);
});

test("continuations cannot add a new source, replay a page, or advance the visible cutoff", () => {
  const prefix = Array.from({ length: 8 }, (_, n) => ({ ...trade, ref: "fill" + n }));
  const cursor = { kind: "trade", group: { items: prefix, next: "a".repeat(64), offset: 0 }, asOf: at };
  function verify(row, fields = {}) {
    const data = page(row);
    data.as_of = newer;
    Object.assign(data.groups.trade, { offset: 8 }, fields);
    return verifiedWorkspace(data, ref, cursor);
  }
  assert.ok(verify(trade));
  assert.equal(verify(prefix[0]), false);
  assert.equal(verify(trade, { offset: 0 }), false);
  assert.equal(verify(trade, { next: cursor.group.next }), false);
  assert.equal(verify({ ...trade, at: newer }), false);
  const data = page(trade);
  data.groups.trade.offset = 8;
  data.groups.note = { items: [], offset: 0, next: null };
  assert.equal(verifiedWorkspace(data, ref, cursor), false);
});

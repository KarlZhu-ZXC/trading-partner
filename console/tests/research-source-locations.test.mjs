import assert from "node:assert/strict";
import test from "node:test";
import { parseLocationSelection, parseSourceLocator, parseSourceLocationList, parseSourceLocationPage, sourceLocationRequest } from "../app/lib/research-source-locations.ts";

const scope = { subjectId: "case_synthetic", source: { kind: "OBSERVATION", source_id: "revision_synthetic" }, asOf: "2026-10-10T00:00:00Z" };
const locator = { kind: "OBSERVATION_BLOCK", fingerprint: "a".repeat(64), block_ordinal: 3, path: [], field: null };
const envelope = () => ({ subject_id: scope.subjectId, source: { ...scope.source, monitor_id: null, rule_code: null }, as_of: "2026-10-10T00:00:00+00:00" });
const item = () => ({ locator: structuredClone(locator), label: "Original block 3", preview: "Synthetic preview", author: "NAMED_PERSON", recorded_by: null, warning_codes: [] });
const catalog = () => ({ data: { ...envelope(), items: [item()], offset: 0, has_more: false, warning_codes: ["BOUNDED_CATALOG"] } });
const passage = () => ({ data: { ...envelope(), source_locator: structuredClone(locator), author: "NAMED_PERSON", recorded_by: null, block_count: 1, content: { label: "Original block 3", block_index: 0, text_offset: 6000, text: "Synthetic continuation", next_text_offset: null, next_block_index: null, offset_basis: "REDACTED_DISPLAY_TEXT", content_redacted: true }, warning_codes: [] } });

test("whole-source remains default; saved location requires paired aware cutoff and closed variant", () => {
  assert.equal(parseLocationSelection(undefined, null), null);
  assert.deepEqual(parseLocationSelection(locator, scope.asOf, "OBSERVATION"), { locator, asOf: scope.asOf });
  assert.throws(() => parseLocationSelection(locator, null));
  assert.throws(() => parseLocationSelection(null, scope.asOf));
  assert.throws(() => parseLocationSelection(locator, "2026-10-10T00:00:00"));
  assert.throws(() => parseSourceLocator(locator, "EVIDENCE"));
  for (const patch of [{ block_ordinal: -1 }, { block_ordinal: true }, { block_ordinal: 1_000_001 }, { path: ["text"] }, { fingerprint: "A".repeat(64) }, { text_offset: 0 }, { field: "body" }]) assert.throws(() => parseSourceLocator({ ...locator, ...patch }));
  assert.deepEqual(parseSourceLocator({ ...locator, kind: "EVIDENCE_FIELD", block_ordinal: null, path: ["data", 0, "margin"] }, "EVIDENCE").path, ["data", 0, "margin"]);
  assert.throws(() => parseSourceLocator({ ...locator, kind: "EVIDENCE_FIELD", block_ordinal: null, path: ["x".repeat(129)] }));
  assert.throws(() => parseSourceLocator({ ...locator, kind: "MONITOR_FIELD", block_ordinal: null, field: "provider_payload" }));
  assert.equal(parseSourceLocator({ ...locator, kind: "MONITOR_FIELD", block_ordinal: null, field: "distance_percent" }).field, "distance_percent");
});

test("bounded catalogs preserve attribution and zero ordinal; identities stay in POST bodies", () => {
  assert.deepEqual(sourceLocationRequest(scope), { source: scope.source, as_of: scope.asOf, include_content: true });
  const data = parseSourceLocationList(catalog(), scope, 0);
  assert.equal(data.items[0].author, "NAMED_PERSON"); assert.equal(data.items[0].recordedBy, null);
  const value = catalog(); value.data.items[0].locator.block_ordinal = 0;
  assert.equal(parseSourceLocationList(value, scope, 0).items[0].locator.block_ordinal, 0);
  value.data.items[0].preview = "😀".repeat(500);
  assert.equal([...parseSourceLocationList(value, scope, 0).items[0].preview].length, 500);
});

test("catalog rejects stale scope, wrong source, malformed pages and unbounded previews", () => {
  for (const mutate of [
    (d) => { d.subject_id = "case_other"; }, (d) => { d.source.source_id = "other"; },
    (d) => { d.source.monitor_id = "monitor_other"; }, (d) => { d.source.rule_code = "RULE_OTHER"; },
    (d) => { d.as_of = "2026-10-11T00:00:00Z"; }, (d) => { d.offset = 20; },
    (d) => { d.items[0].preview = "x".repeat(501); }, (d) => { d.items.push(item()); },
    (d) => { d.has_more = true; }, (d) => { d.items[0].locator.kind = "EVIDENCE_TEXT"; },
  ]) { const value = catalog(); mutate(value.data); assert.throws(() => parseSourceLocationList(value, scope, 0)); }
});

test("exact field pages bind original locator independently of redacted display offset", () => {
  const page = parseSourceLocationPage(passage(), scope, locator, 6000);
  assert.equal(page.offset, 6000); assert.equal(page.nextOffset, null); assert.equal(page.redacted, true);
  for (const mutate of [
    (d) => { d.source_locator.fingerprint = "b".repeat(64); }, (d) => { d.source_locator.block_ordinal = 0; },
    (d) => { d.content.block_index = 3; }, (d) => { d.content.text_offset = 0; },
    (d) => { d.content.next_text_offset = 6000; }, (d) => { d.content.next_block_index = 1; },
    (d) => { d.content.offset_basis = "RAW_TEXT"; }, (d) => { d.block_count = 2; },
    (d) => { d.content.text = "x".repeat(6001); }, (d) => { d.as_of = "2026-10-11T00:00:00Z"; },
    (d) => { d.as_of = "2026-10-10T00:00:00.000001Z"; },
  ]) { const value = passage(); mutate(value.data); assert.throws(() => parseSourceLocationPage(value, scope, locator, 6000)); }
});

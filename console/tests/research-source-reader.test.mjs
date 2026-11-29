import assert from "node:assert/strict";
import test from "node:test";
import { parseSourceReadPage, sourceReadScopeKey, sourceReadUrl } from "../app/lib/research-source-reader.ts";

const scope = { subjectId: "case_synthetic", source: { kind: "OBSERVATION", source_id: "revision_synthetic" }, asOf: "2026-10-10T00:00:00Z" };
const position = { block: 1, offset: 6000 };
const response = () => ({ data: {
  subject_id: scope.subjectId, source: scope.source, as_of: "2026-10-10T00:00:00+00:00",
  metadata: { title: "Synthetic quote", origin: "EXTERNAL_OBSERVATION", fact_at: null, recorded_at: scope.asOf },
  author: "NAMED_PERSON", recorded_by: null, block_count: 3,
  content: { label: "Observation passage", block_index: 1, text_offset: 6000, text: "Quoted text; zero 0 is preserved.", speaker_label: "Quoted speaker", offset_basis: "REDACTED_DISPLAY_TEXT", next_text_offset: null, next_block_index: 2, content_redacted: true },
  warning_codes: ["SOURCE_ATTRIBUTION_REQUIRES_REVIEW"],
} });

test("source read URL contains only exact identity, cutoff and page coordinates", () => {
  const url = new URL(sourceReadUrl(scope, position), "http://synthetic.test");
  assert.equal(url.pathname, "/api/research/case_synthetic/evidence-source");
  assert.deepEqual(Object.fromEntries(url.searchParams), { kind: "OBSERVATION", source_id: "revision_synthetic", as_of: scope.asOf, include_content: "true", block_index: "1", text_offset: "6000" });
  assert.notEqual(sourceReadScopeKey(scope), sourceReadScopeKey({ ...scope, asOf: "2026-10-11T00:00:00Z" }));
});

test("source response retains attribution, missing fact time and bounded continuation", () => {
  const page = parseSourceReadPage(response(), scope, position);
  assert.equal(page.author, "NAMED_PERSON");
  assert.equal(page.factAt, null);
  assert.equal(page.speakerLabel, "Quoted speaker");
  assert.equal(page.redacted, true);
  assert.deepEqual(page.next, { block: 2, offset: 0 });
  assert.equal(page.text, "Quoted text; zero 0 is preserved.");
});

test("rejects mismatched identity, read cutoff, offset and malformed continuations", () => {
  for (const mutate of [
    (data) => { data.subject_id = "case_other"; },
    (data) => { data.source = { ...data.source, source_id: "revision_other" }; },
    (data) => { data.source = { ...data.source, monitor_id: "monitor_other" }; },
    (data) => { data.as_of = "2026-10-11T00:00:00Z"; },
    (data) => { data.as_of = "2026-10-10T00:00:00.000001Z"; },
    (data) => { data.content.text_offset = 0; },
    (data) => { data.content.block_index = 0; },
    (data) => { data.content.next_block_index = 8; },
    (data) => { data.content.next_text_offset = 5999; },
    (data) => { data.content.offset_basis = "RAW_TEXT"; },
  ]) {
    const value = response(); mutate(value.data);
    assert.throws(() => parseSourceReadPage(value, scope, position));
  }
});

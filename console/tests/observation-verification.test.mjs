import assert from "node:assert/strict";
import test from "node:test";
import { comparisonResearchState, exactThesisRevision, sourceComparisons } from "../app/lib/observation-verification.ts";

const block = { ordinal: 7, speaker_kind: "USER", speaker_label: "USER", body: "2025 actuals are not a 2026 forecast.", section_date: "2026-10-01" };
const revision = { note_revision_id: "revision_synthetic", coverage: "FULL", blocks: [block] };
const viewpoint = { speaker_kind: "USER", speaker_label: "USER", summary: "A draft to check", source_block_ordinals: [7] };
const interpretation = { note_revision_id: revision.note_revision_id, status: "SUCCEEDED", payload: { viewpoints: [viewpoint] } };

test("locates original citations by ordinal and preserves author, date and exact text", () => {
  assert.deepEqual(sourceComparisons(revision, interpretation), [{ viewpoint, sources: [block], gaps: [] }]);
});

test("never substitutes another revision or exposes summary-only source text", () => {
  for (const changed of [{ ...revision, note_revision_id: "other" }, { ...revision, coverage: "SUMMARY_ONLY" }]) {
    assert.equal(sourceComparisons(changed, interpretation), null);
  }
  assert.equal(sourceComparisons(revision, { ...interpretation, status: "FAILED" }), null);
  assert.equal(sourceComparisons(revision, { ...interpretation, note_revision_id: undefined }), null);
});

test("ambiguous, malformed and uncited blocks stay gaps instead of positional guesses", () => {
  for (const ordinals of [[0], ["7"], [true], [-1], [NaN], []]) {
    const result = sourceComparisons(revision, { ...interpretation, payload: { viewpoints: [{ ...viewpoint, source_block_ordinals: ordinals }] } });
    assert.deepEqual(result[0].sources, []);
    assert.equal(result[0].gaps.length, 1);
  }
  assert.deepEqual(sourceComparisons({ ...revision, blocks: [block, block] }, interpretation)[0].sources, []);
  assert.deepEqual(sourceComparisons({ ...revision, blocks: [{ ...block, body: "" }] }, interpretation)[0].sources, []);
});

test("quoted opinions cannot appear as owner evidence; valid citations survive a partial gap", () => {
  const quoted = { ...block, ordinal: 8, speaker_kind: "NAMED_PERSON", speaker_label: "Analyst", body: "Sell now." };
  const result = sourceComparisons({ ...revision, blocks: [block, quoted] }, { ...interpretation, payload: { viewpoints: [{ ...viewpoint, source_block_ordinals: [7, 7, 8, 9] }] } });
  assert.deepEqual(result[0].sources, [block]);
  assert.deepEqual(result[0].gaps, ["AUTHOR_MISMATCH", "SOURCE_UNAVAILABLE"]);
});

const subject = { subject_id: "subject_synthetic", primary_instrument_id: "equity:US:TEST" };
const thesis = { subject_id: subject.subject_id, thesis_id: "thesis_synthetic", latest_revision_id: "thesis_revision_synthetic", current_revision_no: 3 };
const thesisRevision = { subject_id: subject.subject_id, thesis_id: thesis.thesis_id, revision_id: thesis.latest_revision_id, revision_no: 3, statement: "Current reviewed view" };
const state = { subject, theses: [thesis], latest_revisions: [thesisRevision] };
const response = { subjects: [{ subject, state: { ok: true, data: state } }] };

test("research comparison requires the exact Subject and Instrument even for a successful envelope", () => {
  assert.equal(comparisonResearchState(response, subject.subject_id, subject.primary_instrument_id), state);
  assert.equal(comparisonResearchState(response, "other_subject", subject.primary_instrument_id), null);
  assert.equal(comparisonResearchState(response, subject.subject_id, "equity:US:OTHER"), null);
  assert.equal(comparisonResearchState({ subjects: [{ subject, state: { ok: false, data: state } }] }, subject.subject_id, subject.primary_instrument_id), null);
  assert.equal(comparisonResearchState({ subjects: [{ subject, state: { ok: true, data: { ...state, subject: { ...subject, subject_id: "different" } } } }] }, subject.subject_id, subject.primary_instrument_id), null);
});

test("Thesis statement is bound to its exact revision, version and Subject", () => {
  assert.equal(exactThesisRevision(thesis, state), thesisRevision);
  for (const changed of [{ revision_id: "different" }, { revision_no: 2 }, { subject_id: "other" }, { thesis_id: "other" }]) {
    assert.equal(exactThesisRevision(thesis, { ...state, latest_revisions: [{ ...thesisRevision, ...changed }] }), null);
  }
  assert.equal(exactThesisRevision(thesis, { ...state, latest_revisions: [thesisRevision, thesisRevision] }), null);
});

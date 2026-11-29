import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { impactBinding, impactPath, impactDigestValues, impactRequestDigest, matchesImpactContext, matchesImpactReceipt } from "../app/lib/catalyst-impact-review.ts";

const event = { agenda_item_id: "agenda_synthetic", version: 2, subject_id: null, instrument_id: "equity:A_SHARE:600519.SH", status: "OCCURRED" };
const binding = impactBinding(event);
const request = { event_version: 2, subject_id: null, instrument_id: event.instrument_id, as_of: "2026-10-23T12:00:00+00:00", valuation_journal_id: null, affected_assumption: "中文 assumptions", valuation_impact: "", review_condition: "Next filing", authorization_note: "Save my synthetic review", confirmed: true, idempotency_key: "synthetic-save" };
const response = () => ({ event: { ...event }, as_of: request.as_of, execution_effect: false, journal_id: "journal_synthetic", authored_by: "user", confirmed_by: "user", valuation: null });

test("only an exact occurred event binding opens an impact review", () => {
  assert.deepEqual(impactBinding({ ...event, status: "SUPERSEDED", persisted_status: "OCCURRED" }), binding);
  assert.equal(impactBinding({ ...event, status: "SUPERSEDED", persisted_status: "UPCOMING" }), null);
  assert.equal(impactPath(binding), "/api/agenda/agenda_synthetic/impact");
  assert.equal(matchesImpactContext(response(), binding), true);
  for (const [field, value] of [["status", "UPCOMING"], ["version", 0], ["version", "2"], ["subject_id", undefined], ["agenda_item_id", ""]]) assert.equal(impactBinding({ ...event, [field]: value }), null);
  for (const field of ["agenda_item_id", "version", "subject_id", "instrument_id", "status"]) {
    const result = response(); result.event[field] = "different";
    assert.equal(matchesImpactContext(result, binding), false);
  }
  assert.equal(matchesImpactContext({ ...response(), execution_effect: true }, binding), false);
});

test("receipt digest binds exact source versions, text and original save key", async () => {
  const digest = await impactRequestDigest(binding.agendaItemId, request);
  assert.equal(digest, createHash("sha256").update(JSON.stringify(["agenda_synthetic", 2, null, event.instrument_id, request.as_of, null, "中文 assumptions", "", "Next filing", "Save my synthetic review", true, "synthetic-save"])).digest("hex"));
  assert.equal(matchesImpactReceipt({ ...response(), request_digest: digest }, binding, request, digest), true);
  for (const field of Object.keys(request)) {
    const changed = { ...request, [field]: "changed" };
    assert.notDeepEqual(impactDigestValues(binding.agendaItemId, changed), impactDigestValues(binding.agendaItemId, request));
  }
  for (const [field, value] of [["request_digest", "old"], ["authored_by", "model"], ["confirmed_by", "model"], ["valuation", { journal_id: "unexpected" }], ["as_of", "2026-10-22T00:00:00Z"]]) assert.equal(matchesImpactReceipt({ ...response(), request_digest: digest, [field]: value }, binding, request, digest), false);
});

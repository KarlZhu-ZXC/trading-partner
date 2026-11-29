import test from "node:test";
import assert from "node:assert/strict";
import { archiveEvents, sameArchive, withinCutoff } from "../app/lib/decision-archive.ts";
import { DATE_LABEL_TIME_LIMITATION } from "../app/lib/technical-disclosures.ts";

const at = "2026-10-02T15:00:00Z", close = "2026-10-02T20:00:00Z";
const decision = { subject_id: "case_a", decision_id: "decision_a", decided_at: at, recorded_at: at, primary_instrument_id: "equity:US:SAMPLE" };
const scene = { instrument_id: decision.primary_instrument_id, bars_interval: "1d", as_of: close, bars: [{ timestamp: close }], timeframes: [{ interval: "1d", smart_money: null }] };
function fill(account, fields = {}) {
  const identity = { kind: "activity", provider: "synthetic", account_ref: account, provider_transaction_id: "same" };
  return { identity, transaction: { ...identity, kind: "trade", side: "buy", instrument_id: scene.instrument_id, price: "101.00000000000001", currency: "USD", occurred_at: at, ...fields },
    annotation: { status: "LINKED_DECISION_PLAN", subject_id: decision.subject_id, decision_id: decision.decision_id } };
}
test("day overlays require an exact relationship and preserve distinct accounts and native prices", () => {
  const a = fill("a"), b = fill("b", { currency: "HKD" });
  const { rows, markers } = archiveEvents(scene, decision, [a, a, b, fill("bad", { account_ref: "other" }), { ...a, annotation: { ...a.annotation, decision_id: "other" } }], "followup", null);
  assert.equal(rows.length, 3);
  assert.deepEqual(markers, [{ timestamp: close, label: "Decision · BUY ×2" }]);
  assert.deepEqual(rows.slice(1).map(row => row.price), ["101.00000000000001 USD", "101.00000000000001 HKD"]);
  assert.deepEqual(archiveEvents(scene, { ...decision, recorded_at: close }, [a], "cutoff", null).rows, []);
  assert.equal(archiveEvents(scene, decision, [a], "cutoff", null).rows.length, 1);
});
test("incompatible or ambiguous trading days and events after an archive stay unplotted", () => {
  for (const variant of [{ ...scene, bars_interval: "1w" }, { ...scene, instrument_id: "equity:UNKNOWN:SAMPLE" },
    { ...scene, bars: [scene.bars[0], scene.bars[0]] },
    { ...scene, timeframes: [{ interval: "1d", smart_money: { limitations: [DATE_LABEL_TIME_LIMITATION] } }] },
    { ...scene, bars: [{ timestamp: "2026-10-03T00:00:00Z" }], as_of: "2026-10-03T00:00:00Z" }]) {
    const result = archiveEvents(variant, decision, [], "followup", null);
    assert.equal(result.markers.length, 0); assert.ok(result.rows[0].gap);
  }
  const late = archiveEvents(scene, { ...decision, decided_at: "2026-10-02T20:00:00.000001Z" }, [], "followup", null);
  assert.match(late.rows[0].gap, /After/);
  assert.equal(withinCutoff("2026-10-02T16:00:00.000001-04:00", close), false);
  const query = { subject_id: "case_a", decision_id: "decision_a", instrument_id: scene.instrument_id, library: "subject", window: "cutoff", offset: 0, journal_id: null, through: close };
  assert.ok(sameArchive(query, query)); assert.ok(!sameArchive({ ...query, window: "followup" }, query));
  assert.ok(sameArchive({ ...query, through: "2026-10-02T16:00:00-04:00" }, query));
  assert.ok(!sameArchive({ ...query, through: "2026-10-02T20:00:00.000001Z" }, query));
});

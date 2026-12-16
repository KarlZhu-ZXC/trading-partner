import assert from "node:assert/strict";
import test from "node:test";
import { exactTargetKey, normalizeEvidenceLinks } from "../app/lib/evidence-links.ts";
import { sourceKey } from "../app/lib/research-source-reader.ts";

test("the shared evidence snapshot retains exact monitor rules and judgment versions", () => {
  const source = { kind: "MONITOR", source_id: "event", monitor_id: "monitor", rule_code: "A" };
  const otherRule = { ...source, rule_code: "B" };
  const target = { thesis_revision_id: "r1", assumption_id: "same" };
  const revised = { ...target, thesis_revision_id: "r2" };
  const view = normalizeEvidenceLinks({
    sources: [
      { source, title: "first", source_url: "https://user@example.test" },
      { source: otherRule, title: "second" },
      { source, title: "duplicate" },
    ],
    targets: [target, revised],
    decisions: [{ decision_id: "d1", decided_at: "2025-02-01T09:30:00.000001Z" }],
    coverage: { decisions: "PARTIAL" },
  }, "subject");
  assert.equal(view.sourceByKey.get(sourceKey(source)).title, "first");
  assert.equal(view.sourceByKey.get(sourceKey(source)).source_url_invalid, true);
  assert.equal(view.sourceByKey.get(sourceKey(otherRule)).title, "second");
  assert.equal(view.targetByKey.get(exactTargetKey(revised)).thesis_revision_id, "r2");
  assert.equal(view.targetByKey.size, 2);
  assert.equal(view.decisions[0].decided_at, "2025-02-01T09:30:00.000001Z");
  assert.equal(view.coverage.decisions, "PARTIAL");
});

test("history stays with its impact and a retracted link cannot enter the comparison", () => {
  const view = normalizeEvidenceLinks({
    impacts: [{ impact_id: "old", state: "RETRACTED" }, { impact_id: "live", state: "ACTIVE" }, { impact_id: "unknown" }],
    impact_history: [{ impact_id: "old", version: 1 }, { impact_id: "live", version: 1 }, { impact_id: "old", version: 2 }],
  }, "subject");
  assert.deepEqual(view.activeImpacts.map(item => item.impact_id), ["live"]);
  assert.deepEqual(view.savedImpacts.map(item => item.impact_id), ["live", "old"]);
  assert.deepEqual(view.historyByImpact.get("old").map(row => row.version), [1, 2]);
  assert.equal(view.coverage.sources, "UNKNOWN");
});

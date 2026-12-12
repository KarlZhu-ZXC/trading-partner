import assert from "node:assert/strict";
import test from "node:test";
import { monitorRunPresentation } from "../app/lib/monitor-runs.ts";

const monitorId = "monitor_alpha";
const primary = "equity:US:AAA";
const reference = "equity:US:BBB";
const current = [{ monitor: {
  monitor_id: monitorId, name: "Current rules", primary_instrument_id: primary, version: 2,
} }];
const observation = (version, instrumentId) => ({
  monitor_id: monitorId, monitor_version: version, instrument_id: instrumentId,
});

test("older and unversioned receipts do not acquire today's target, name or version", () => {
  for (const run of [
    { observations: [observation(1, null)] },
    { selected_monitor_ids: [monitorId], observation_history_complete: false },
    { requested_monitor_ids: [monitorId] },
    {
      requested_monitor_ids: [monitorId], selected_monitor_ids: [], observations: [],
      observation_history_complete: false, monitors_evaluated: 1,
    },
  ]) {
    const presentation = monitorRunPresentation(run, current);
    assert.equal(presentation.symbolLabel, "Target not recorded");
    assert.equal(presentation.targets[0].monitorId, monitorId);
    assert.equal(presentation.targets[0].version, run.observations?.[0]?.monitor_version ?? null);
    assert.equal(presentation.targets[0].monitorName, null);
  }
  const sameVersion = monitorRunPresentation({ observations: [observation(2, null)] }, current);
  assert.equal(sameVersion.symbolLabel, "AAA");
  assert.equal(sameVersion.nameLabel, "Current rules");
});

test("an empty selection cannot turn requested monitors into evaluated monitors", () => {
  const requested = [monitorId, "inactive_monitor"];
  for (const run of [
    { requested_monitor_ids: requested, selected_monitor_ids: [], observations: [] },
    {
      requested_monitor_ids: requested, selected_monitor_ids: [], observations: [],
      monitors_evaluated: 0, observation_history_complete: true, error_codes: ["NO_ACTIVE_MONITORS"],
    },
    {
      requested_monitor_ids: requested, selected_monitor_ids: [], observations: [],
      monitors_evaluated: 0, observation_history_complete: false,
    },
    {
      requested_monitor_ids: requested, selected_monitor_ids: [], observations: [],
      monitors_evaluated: 1, observation_history_complete: false,
    },
  ]) {
    const presentation = monitorRunPresentation(run, current);
    assert.deepEqual(presentation.targets, []);
    if (run.monitors_evaluated === 0) assert.equal(presentation.nameLabel, "No monitors evaluated");
  }
});

test("one historical monitor can observe multiple instruments and repeated rules", () => {
  const presentation = monitorRunPresentation({
    observations: [observation(1, reference), observation(1, primary), observation(1, reference)],
    selected_monitor_ids: [monitorId],
    requested_monitor_ids: [monitorId, "inactive_monitor"],
  }, current);
  assert.equal(presentation.targets.length, 1);
  assert.equal(presentation.symbolLabel, "BBB / AAA");
  assert.match(presentation.nameLabel, /v1/);
});

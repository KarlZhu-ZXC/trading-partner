import assert from "node:assert/strict";
import test from "node:test";
import { groupTimelineEntries } from "../app/lib/timeline.ts";

test("diary groups calendar days in the viewer time zone without changing source order", () => {
  const entries = [
    { id: "note", occurredAt: "2026-10-22T16:15:00Z" },
    { id: "discussion", occurredAt: "2026-10-22T16:00:00Z" },
    { id: "conclusion", occurredAt: "2026-10-22T15:59:59Z" },
  ];
  const groups = groupTimelineEntries(entries, "Asia/Shanghai");
  assert.deepEqual(groups.map(group => group.entries.map(entry => entry.id)), [["note", "discussion"], ["conclusion"]]);
  assert.deepEqual(groups.map(group => group.label), ["23 Oct 2026", "22 Oct 2026"]);
  assert.deepEqual(groups.flatMap(group => group.entries), entries);
});

test("missing dates and out-of-order source pages remain visible in their original order", () => {
  const entries = [
    { occurredAt: "2026-10-22T16:00:00Z" },
    { occurredAt: null }, { occurredAt: "invalid" }, { occurredAt: "" },
    { occurredAt: "2026-10-22T15:00:00Z" },
  ];
  const groups = groupTimelineEntries(entries, "UTC");
  assert.equal(groups[1].label, "Date unavailable");
  assert.equal(new Set(groups.map(group => group.key)).size, groups.length);
  assert.deepEqual(groups.flatMap(group => group.entries), entries);
  assert.deepEqual(groupTimelineEntries([]), []);
});

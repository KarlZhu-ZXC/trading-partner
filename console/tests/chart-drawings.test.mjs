import assert from "node:assert/strict";
import test from "node:test";
import { collectUserDrawings } from "../app/lib/chart-drawings.ts";

const time = Date.parse("2026-10-22T20:00:00Z");
function overlay(overrides = {}) {
  return { groupId: "user:drawing", name: "horizontalStraightLine", currentStep: -1,
    points: [{ timestamp: time, value: 123.25000001 }], extendData: "", ...overrides };
}
test("only completed user geometry becomes exact decimal string anchors", () => {
  assert.deepEqual(collectUserDrawings([overlay(), overlay({ groupId: "derived:smc", name: "tpZone" })], new Set([time])), [
    { tool: "horizontalStraightLine", points: [{ timestamp: "2026-10-22T20:00:00.000Z", value: "123.25000001" }], annotation: "" },
  ]);
  for (const value of [overlay({ currentStep: 1 }), overlay({ name: "tpZone" }), overlay({ name: "segment" }),
    overlay({ points: [{ timestamp: time + 1, value: 100 }] }), overlay({ points: [{ timestamp: time, value: Infinity }] })]) {
    assert.throws(() => collectUserDrawings([value], new Set([time])));
  }
  assert.deepEqual(collectUserDrawings([], new Set()), []);
});
test("annotation remains bounded plain text and restored geometry keeps signed zero-safe values", () => {
  const annotation = overlay({ name: "simpleAnnotation", extendData: "Synthetic support" });
  assert.equal(collectUserDrawings([annotation], new Set([time]))[0].annotation, "Synthetic support");
  for (const extendData of ["", "<script>", "x".repeat(501), "line\nbreak"]) {
    assert.throws(() => collectUserDrawings([{ ...annotation, extendData }], new Set([time])));
  }
  assert.equal(collectUserDrawings([overlay({ points: [{ timestamp: time, value: 0 }] })], new Set([time]))[0].points[0].value, "0");
});

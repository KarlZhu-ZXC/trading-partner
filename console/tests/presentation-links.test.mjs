import assert from "node:assert/strict";
import test from "node:test";
import { safeArtifactLinks, safeHttpUrl, safeWebLinks } from "../app/lib/presentation-links.ts";

test("only absolute HTTP sources without credentials are offered for reading", () => {
  assert.equal(safeHttpUrl("  HTTP://Example.test  "), "http://example.test/");
  for (const value of [null, {}, "//example.test", "javascript:void(0)", "https://user:pass@example.test"]) {
    assert.equal(safeHttpUrl(value), null);
    assert.deepEqual(safeWebLinks([value]), []);
  }
  const raw = "https://example.test/report?q=raw%20data#part";
  assert.deepEqual(safeWebLinks([raw, raw, raw + "x".repeat(2048)]), [raw]);
});

test("a single tool chart survives completion, unsafe artifact paths never reach the preview", () => {
  const root = "/api/agent/artifacts/";
  const chart = root + "report-1.png";
  const live = safeArtifactLinks(chart);
  assert.deepEqual(live, [chart]);
  const rejected = ["../a.png", "%2fother.png", "a.png?x", "a.svg", "a/b.png"].map(name => root + name);
  assert.deepEqual(safeArtifactLinks([chart, "https://example.test" + chart, ...rejected], live), [chart]);
  const more = Array.from({ length: 25 }, (_, i) => root + i + ".png");
  assert.deepEqual(safeArtifactLinks(more, live), [chart, ...more.slice(0, 19)]);
});

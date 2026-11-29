import assert from "node:assert/strict";
import test from "node:test";
import { ensureEvidenceHistoryBoundary } from "../app/lib/evidence-impact-history-boundary.ts";
import { protectEvidenceImpactHistory } from "../app/lib/evidence-impact-history-guard.ts";

function fixture(indexed = true) {
  const target = new EventTarget(), navigation = new EventTarget();
  navigation.currentEntry = { index: 2 };
  const state = { __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: ["synthetic-tree"] };
  target.location = { href: "https://synthetic.test/research#subject-case_synthetic" };
  const moves = [], pushes = [];
  target.history = { state, go: (delta) => moves.push(delta), pushState: (value, _, url) => { pushes.push({ value, url }); target.history.state = value; target.location.href = url; } };
  if (indexed) target.navigation = navigation;
  return { target, state, moves, pushes, travel(index, url) { navigation.currentEntry = { index }; target.location.href = url; target.dispatchEvent(new Event("popstate")); }, replace(url) { target.location.href = url; const event = new Event("currententrychange"); event.navigationType = "replace"; navigation.dispatchEvent(event); } };
}

test("declined backward and forward traversals restore the original index without replacing Next state", () => {
  const api = fixture(); let allowed = false, decisions = 0, routerEvents = 0;
  const dispose = protectEvidenceImpactHistory(() => { decisions++; return allowed; }, api.target);
  api.target.addEventListener("popstate", () => { routerEvents++; });
  const originalUrl = api.target.location.href;
  api.travel(1, "https://synthetic.test/portfolio");
  assert.deepEqual(api.moves, [1]); assert.equal(routerEvents, 0);
  api.travel(2, originalUrl);
  assert.equal(routerEvents, 0); assert.equal(decisions, 1);
  api.travel(3, "https://synthetic.test/portfolio");
  assert.deepEqual(api.moves, [1, -1]);
  api.travel(2, originalUrl);
  assert.equal(routerEvents, 0); assert.equal(decisions, 2);
  assert.equal(api.target.history.state, api.state); assert.deepEqual(api.pushes, []);
  allowed = true; api.travel(3, "https://synthetic.test/portfolio");
  assert.equal(routerEvents, 1); assert.equal(decisions, 3);
  dispose(); api.travel(2, originalUrl); assert.equal(routerEvents, 2); assert.equal(decisions, 3);
});

test("same-entry updates are not blocked; legacy restoration preserves exact Next state and URL", () => {
  const api = fixture(); let decisions = 0;
  const dispose = protectEvidenceImpactHistory(() => { decisions++; return false; }, api.target);
  api.replace("https://synthetic.test/research?module=evidence#subject-case_synthetic");
  api.travel(2, api.target.location.href); assert.equal(decisions, 0);
  dispose();
  const legacy = fixture(false), originalUrl = legacy.target.location.href;
  const release = protectEvidenceImpactHistory(() => false, legacy.target);
  legacy.travel(1, "https://synthetic.test/portfolio");
  assert.deepEqual(legacy.pushes, [{ value: legacy.state, url: originalUrl }]);
  assert.equal(legacy.target.location.href, originalUrl); assert.equal(legacy.target.history.state, legacy.state);
  release();
});


test("early dispatcher precedes the router and is inert after the draft is closed", () => {
  const api = fixture(); let decisions = 0, routerEvents = 0, allowed = false;
  ensureEvidenceHistoryBoundary(api.target);
  api.target.addEventListener("popstate", () => { routerEvents++; });
  const release = protectEvidenceImpactHistory(() => { decisions++; return allowed; }, api.target);
  const originalUrl = api.target.location.href;
  api.travel(1, "https://synthetic.test/portfolio");
  assert.equal(routerEvents, 0); assert.equal(decisions, 1); assert.deepEqual(api.moves, [1]);
  api.travel(2, originalUrl);
  assert.equal(routerEvents, 0); assert.equal(decisions, 1);
  allowed = true; api.travel(3, "https://synthetic.test/portfolio");
  assert.equal(routerEvents, 1); assert.equal(decisions, 2);
  release(); api.travel(2, originalUrl);
  assert.equal(routerEvents, 2); assert.equal(decisions, 2);
});

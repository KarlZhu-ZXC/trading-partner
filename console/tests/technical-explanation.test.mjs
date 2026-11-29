import assert from "node:assert/strict";
import test from "node:test";
import { offerTechnicalDraft, technicalExplanationPrompt, TECHNICAL_DRAFT_EVENT } from "../app/lib/technical-explanation.ts";

const technical = { id: "technical", label: "Synthetic daily/weekly", text: "equity:US:SYNTECH\n2026-10-23T00:00:00Z · USD · split-adjusted\nSYNTHETIC_PROVIDER · STALE\nDAILY UP / WEEKLY DOWN · GAP incomplete week" };
const relative = { id: "relative", label: "Synthetic interval comparison", text: "2026-09-01 / 2026-10-20 · benchmark etf:US:SYNB\nCOMMON_DATES · ADJUSTED_CLOSE · NOT_TOTAL_RETURN" };

function browser(t, panel = false) {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const window = new EventTarget();
  window.setTimeout = setTimeout;
  window.clearTimeout = clearTimeout;
  Object.defineProperty(globalThis, "window", { value: window, configurable: true });
  Object.defineProperty(globalThis, "document", { value: { getElementById: () => panel ? {} : null }, configurable: true });
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow); else delete globalThis.window;
    if (previousDocument) Object.defineProperty(globalThis, "document", previousDocument); else delete globalThis.document;
  });
  return window;
}

test("selected excerpts retain provenance, conflict and gaps without unrelated private object fields", () => {
  const prompt = technicalExplanationPrompt([{ ...technical, private_note: "PRIVATE_NOTE", account: "PRIVATE_ACCOUNT", assumption: "PRIVATE_C1", duties: "PRIVATE_G" }, relative]);
  assert.ok(prompt.includes(technical.text));
  assert.ok(prompt.includes(relative.text));
  assert.match(prompt, /INFERENCE/);
  assert.match(prompt, /GAP/);
  for (const privateValue of ["PRIVATE_NOTE", "PRIVATE_ACCOUNT", "PRIVATE_C1", "PRIVATE_G"]) assert.ok(!prompt.includes(privateValue));
  assert.ok(!technicalExplanationPrompt([technical]).includes(relative.text));
});

test("unsupported, duplicate, blank and overlong excerpts fail closed without truncation", () => {
  for (const input of [[], [technical, technical], [technical, relative, relative], [{ ...technical, id: "private-note" }], [{ ...technical, text: " " }]]) assert.equal(technicalExplanationPrompt(input), "");
  const overhead = technicalExplanationPrompt([{ ...technical, text: "x" }]).length - 1;
  const boundary = "x".repeat(24000 - overhead);
  assert.equal(technicalExplanationPrompt([{ ...technical, text: boundary }]).length, 24000);
  assert.equal(technicalExplanationPrompt([{ ...technical, text: boundary + "x" }]), "");
});

test("first lazy handoff waits for ready before delivering exactly one draft offer", async t => {
  const window = browser(t);
  const events = [];
  window.addEventListener("tp:copilot-load", () => events.push("load"));
  window.addEventListener(TECHNICAL_DRAFT_EVENT, event => { events.push(event.detail.prompt); event.detail.respond("accepted"); });
  const pending = offerTechnicalDraft("Synthetic explanation request", new AbortController().signal);
  assert.deepEqual(events, ["load"]);
  window.dispatchEvent(new Event("tp:copilot-ready"));
  assert.equal(await pending, "accepted");
  assert.deepEqual(events, ["load", "Synthetic explanation request"]);
  window.dispatchEvent(new Event("tp:copilot-ready"));
  assert.equal(events.length, 2);
});

test("occupied and unavailable panels preserve ownership of the composer", async t => {
  const window = browser(t, true);
  let loads = 0;
  window.addEventListener("tp:copilot-load", () => loads++);
  const receive = event => event.detail.respond("occupied");
  window.addEventListener(TECHNICAL_DRAFT_EVENT, receive);
  assert.equal(await offerTechnicalDraft("Draft", new AbortController().signal), "occupied");
  assert.equal(loads, 0);
  window.removeEventListener(TECHNICAL_DRAFT_EVENT, receive);
  assert.equal(await offerTechnicalDraft("Draft", new AbortController().signal), "unavailable");
});

test("source-change abort during lazy loading cannot insert a stale prompt when ready arrives", async t => {
  const window = browser(t);
  let delivered = 0;
  window.addEventListener(TECHNICAL_DRAFT_EVENT, () => delivered++);
  const abort = new AbortController();
  const pending = offerTechnicalDraft("Old source", abort.signal);
  abort.abort();
  window.dispatchEvent(new Event("tp:copilot-ready"));
  assert.equal(await pending, "unavailable");
  assert.equal(delivered, 0);
  for (const prompt of ["", " ", "x".repeat(24001)]) assert.equal(await offerTechnicalDraft(prompt, new AbortController().signal), "unavailable");
  assert.equal(await offerTechnicalDraft("Already aborted", abort.signal), "unavailable");
  assert.equal(delivered, 0);
});

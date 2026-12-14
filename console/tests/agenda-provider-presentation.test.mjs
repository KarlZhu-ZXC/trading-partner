import assert from "node:assert/strict";
import test from "node:test";
import { agendaLimitationLabel, agendaWindowLabel, hasUnverifiedAgendaOutcome } from "../app/lib/agenda-provider-presentation.mjs";

test("CNINFO appointments use the Shanghai calendar day even when stored as UTC", () => {
  assert.equal(agendaWindowLabel({ source_vendor: "cninfo", window_start: "2026-10-29T16:00:00Z", window_end: "2026-10-30T15:59:59.999999Z" }), "2026-10-30 （仅日期，上海时区）");
});

test("missing CNINFO bounds never imply a precise appointment", () => {
  assert.equal(agendaWindowLabel({ source_vendor: "cninfo", window_start: "invalid", window_end: null }), "预约日期不可用");
});

test("other sources retain their full supplied window and missing bounds", () => {
  assert.equal(agendaWindowLabel({ source_vendor: "fred", window_start: "2026-10-30T12:00:00Z" }), "2026-10-30T12:00:00Z → —");
  assert.equal(agendaWindowLabel({}), "无");
});

test("unrecognized limitations remain visible", () => {
  assert.equal(agendaLimitationLabel("FUTURE_PROVIDER_LIMITATION"), "FUTURE_PROVIDER_LIMITATION");
});

test("unverified outcomes distinguish overdue catalysts from upcoming events", () => {
  for (const code of ["AGENDA_EVENT_OUTCOME_UNVERIFIED", "AGENDA_OUTCOME_UNVERIFIED"]) {
    assert.equal(hasUnverifiedAgendaOutcome({ limitation_codes: [code] }), true);
  }
  assert.equal(hasUnverifiedAgendaOutcome({ limitation_codes: ["AGENDA_DATE_REVERIFY_REQUIRED"] }), false);
  assert.equal(hasUnverifiedAgendaOutcome({}), false);
});

import assert from "node:assert/strict";
import test from "node:test";
import {
  applyResearchQuestionTemplate,
  forecastReminder,
  prospectiveQuestion,
  hasProbabilityTerms,
  probabilityAnswer,
  getResearchQuestionTemplate,
  RESEARCH_QUESTION_TEMPLATES,
} from "../app/lib/research-question-templates.ts";

test("reviewed probability outcomes preserve the explicit UTC time and narrative", () => {
  const text = prospectiveQuestion("Released?", "80", "2026-12-31", "Check the release.", Date.parse("2026-11-01T00:00:00Z")).text;
  assert.equal(hasProbabilityTerms(text), true);
  assert.equal(hasProbabilityTerms("Ordinary question"), false);
  assert.equal(probabilityAnswer("Reviewed source.", "OCCURRED", "2026-11-05T10:00:00"),
    "Forecast outcome v1: OCCURRED\nObserved at (UTC): 2026-11-05T10:00:00.000Z\n\nReviewed source.");
  assert.equal(probabilityAnswer("Unknown result.", "", ""), "Unknown result.");
  assert.equal(probabilityAnswer("Invalid date.", "OCCURRED", "2026-02-30T10:00:00"), null);
});

test("question templates are local, versioned, and cover the three review workflows", () => {
  assert.deepEqual(RESEARCH_QUESTION_TEMPLATES.map((template) => template.id), [
    "earnings_review",
    "competitive_position",
    "thesis_invalidation",
  ]);
  for (const template of RESEARCH_QUESTION_TEMPLATES) {
    assert.equal(template.version, 1);
    assert.ok(template.title);
    assert.ok(template.question);
    assert.ok(template.evidence_requirements.length >= 2);
  }
});

test("applying a template returns only question text and requirements", () => {
  const template = getResearchQuestionTemplate("earnings_review");
  assert.ok(template);
  assert.deepEqual(applyResearchQuestionTemplate(template), {
    text: template.question,
    evidenceRequirements: template.evidence_requirements.join("\n"),
  });
  assert.equal(getResearchQuestionTemplate("missing"), null);
});

test("a prospective question keeps its original terms when the later reminder deadline changes", () => {
  const now = Date.parse("2026-10-01T00:00:00Z");
  const draft = prospectiveQuestion("Qualifying filing released?", "32.5", "2026-12-31", "Use the filing acceptance timestamp.", now);
  assert.ok(draft);
  assert.match(draft.text, /32.5%/);
  assert.match(draft.text, /2026-12-31/);
  assert.match(draft.text, /filing acceptance timestamp/);
  assert.deepEqual(forecastReminder(draft.text), { date: "2026-12-31", cutoff: "2027-01-01T00:00:00.000Z" });
  assert.ok(prospectiveQuestion("Released?", "32.5", "2026-12-31", "Check filing", Date.parse("2026-12-31T23:59:59.999Z")));
  assert.equal(prospectiveQuestion("Released?", "32.5", "2026-12-31", "Check filing", Date.parse("2027-01-01T00:00:00Z")), null);
  assert.equal(prospectiveQuestion("Released?", "32.5", "2026-09-30", "Check filing", now), null);
});

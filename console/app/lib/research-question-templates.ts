export type ResearchQuestionTemplate = Readonly<{
  id: string;
  version: number;
  title: string;
  question: string;
  evidence_requirements: readonly string[];
}>;

/**
 * Local, versioned prompts reduce repetitive drafting without creating a
 * Candidate or filling any fact, source, deadline, or Decision field.
 */
export const RESEARCH_QUESTION_TEMPLATES: readonly ResearchQuestionTemplate[] = [
  {
    id: "earnings_review",
    version: 1,
    title: "Earnings Review",
    question: "What did the latest earnings report change about the assumptions behind the active Thesis?",
    evidence_requirements: [
      "Latest reported revenue, margin, and cash-flow facts are available for the relevant period.",
      "The reported facts are comparable with the Thesis assumption's basis and time window.",
      "Any variance from the assumption is explained by a durable or temporary factor.",
    ],
  },
  {
    id: "competitive_position",
    version: 1,
    title: "Competitive Position",
    question: "What evidence shows that the Research Subject's competitive position is strengthening, stable, or weakening?",
    evidence_requirements: [
      "At least one current customer, product, market-share, or competitor fact is available.",
      "The evidence is dated and scoped to this Research Subject.",
      "The conclusion distinguishes an observed change from an unverified interpretation.",
    ],
  },
  {
    id: "thesis_invalidation",
    version: 1,
    title: "Thesis Invalidation",
    question: "What observable fact would falsify the active Thesis, and does current evidence meet that condition?",
    evidence_requirements: [
      "The falsification condition is stated as an observable fact or threshold.",
      "Current evidence is checked against the exact condition and time window.",
      "Any missing or conflicting source is recorded before concluding that invalidation occurred.",
    ],
  },
] as const;

export function getResearchQuestionTemplate(id: string): ResearchQuestionTemplate | null {
  return RESEARCH_QUESTION_TEMPLATES.find((template) => template.id === id) ?? null;
}

export function applyResearchQuestionTemplate(template: ResearchQuestionTemplate): { text: string; evidenceRequirements: string } {
  return {
    text: template.question,
    evidenceRequirements: template.evidence_requirements.join("\n"),
  };
}

function utcDayEnd(date: string): number {
  const start = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(start) && new Date(start).toISOString().slice(0, 10) === date
    ? start + 86_400_000 : NaN;
}

export function forecastReminder(text: string): { date: string; cutoff: string } | null {
  const date = text.match(/\nPrior probability: \d{1,3}(?:\.\d{1,2})?%\nObservation deadline \(UTC\): (\d{4}-\d{2}-\d{2}) end of day\nResolution rule: /)?.[1];
  if (!date || !hasProbabilityTerms(text)) return null;
  const cutoff = utcDayEnd(date);
  return Number.isFinite(cutoff) ? { date, cutoff: new Date(cutoff).toISOString() } : null;
}

/** Pin the original deadline and resolution rule in the immutable question text. */
export function prospectiveQuestion(event: string, percent: string, deadline: string, rule: string, now: number) {
  if (!event.trim() || !rule.trim()) return null;
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(percent) || Number(percent) > 100) return null;
  const cutoff = utcDayEnd(deadline);
  if (!Number.isFinite(cutoff) || cutoff <= now) return null;
  const text = `Event: ${event.trim()}\nPrior probability: ${percent}%\nObservation deadline (UTC): ${deadline} end of day\nResolution rule: ${rule.trim()}`;
  if (text.length > 2000) return null;
  return { text, dueAt: deadline, evidenceRequirements: "Link dated evidence for the stated event and observation window.\nRecord occurred, did not occur, or insufficient evidence against the original rule." };
}

export function hasProbabilityTerms(text: string): boolean {
  return text.startsWith("Event: ") && text.includes("\nPrior probability: ")
    && text.includes("\nObservation deadline (UTC): ") && text.includes("\nResolution rule: ");
}

export function probabilityAnswer(summary: string, outcome: string, observedAt: string): string | null {
  if (!outcome) return summary.trim();
  if (outcome === "INSUFFICIENT_EVIDENCE") {
    const answer = `Forecast outcome v1: INSUFFICIENT_EVIDENCE\n\n${summary.trim()}`;
    return summary.trim() && answer.length <= 4000 ? answer : null;
  }
  if (!["OCCURRED", "DID_NOT_OCCUR"].includes(outcome) || !summary.trim()) return null;
  const time = Date.parse(`${observedAt}Z`);
  if (!Number.isFinite(time)) return null;
  const iso = new Date(time).toISOString();
  if (!iso.startsWith(observedAt)) return null;
  const answer = `Forecast outcome v1: ${outcome}\nObserved at (UTC): ${iso}\n\n${summary.trim()}`;
  return answer.length <= 4000 ? answer : null;
}

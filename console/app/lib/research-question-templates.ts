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
    title: "财报复核",
    question: "最新财报改变了当前投资判断中的哪些假设？",
    evidence_requirements: [
      "列出对应期间最新披露的营收、利润率及现金流。",
      "核对披露数据与原假设的统计口径和时间范围。",
      "解释偏差来自短期因素还是持续性变化。",
    ],
  },
  {
    id: "competitive_position",
    version: 1,
    title: "竞争地位",
    question: "有哪些证据表明该研究标的的竞争地位在增强、稳定或减弱？",
    evidence_requirements: [
      "至少有一个当前客户、产品、市场份额或竞争对手的事实可用。",
      "证据日期及范围限定于该研究标的。",
      "结论将观察到的变化与未经验证的解读区分开来。",
    ],
  },
  {
    id: "thesis_invalidation",
    version: 1,
    title: "投资判断失效",
    question: "哪些可观察的事实会推翻当前投资判断？现有证据是否满足这些条件？",
    evidence_requirements: [
      "将失效条件表述为可观察的事实或明确阈值。",
      "逐项核对证据是否符合原条件和时间范围。",
      "判定失效前，先列出缺失或相互矛盾的来源。",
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
  return { text, dueAt: deadline, evidenceRequirements: "关联能核实事件和观察期的带日期证据。\n按原规则记录已发生、未发生或证据不足。" };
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

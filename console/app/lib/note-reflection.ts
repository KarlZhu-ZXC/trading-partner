/** Optional personal Journal tags. The owner writes the answer and chooses its context. */
export const REFLECTION_QUESTIONS = [
  ["reflection_new_learning", "新认识是什么？"],
  ["reflection_execution_difference", "行动为什么和原计划不同？"],
  ["reflection_next_change", "下次准备改变什么？"],
] as const;
export const REFLECTION_CONTEXTS = [
  ["review_during_holding", "持仓期间"], ["review_after_earnings", "财报之后"],
  ["review_contrary_evidence", "出现反证"], ["review_without_trade", "没有交易"],
] as const;

export function reflectionLabels(tags: unknown): string[] {
  return Array.isArray(tags) ? [...REFLECTION_QUESTIONS, ...REFLECTION_CONTEXTS]
    .filter(([code]) => tags.includes(code)).map(([, label]) => label) : [];
}

export function reflectionContent(body: string, question: string, context: string) {
  const tags: string[] = [];
  if (REFLECTION_QUESTIONS.some(([code]) => code === question)) tags.push(question);
  if (REFLECTION_CONTEXTS.some(([code]) => code === context)) tags.push(context);
  const text = body.trim();
  return { tags: ["personal_conclusion_v1", ...tags],
    fingerprintInput: tags.length ? JSON.stringify([text, ...tags]) : text };
}

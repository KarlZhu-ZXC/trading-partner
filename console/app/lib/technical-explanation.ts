export const TECHNICAL_DRAFT_EVENT = "tp:technical-explanation-draft";
export const TECHNICAL_PROMPT_PREFIX = "请解释我选择的技术摘要。";
export type TechnicalExcerpt = { id: "technical" | "relative"; label: string; text: string };
export type TechnicalDraftOutcome = "accepted" | "occupied" | "unavailable";
export type TechnicalDraftOffer = { kind?: "technical" | "process"; prompt: string; respond: (outcome: TechnicalDraftOutcome) => void };

// This is user-provided context, never a canonical evidence receipt or a capability authorization.
export function technicalExplanationPrompt(excerpts: TechnicalExcerpt[]): string {
  if (!excerpts.length || excerpts.length > 2 || new Set(excerpts.map(item => item.id)).size !== excerpts.length
    || excerpts.some(item => !["technical", "relative"].includes(item.id) || !item.text.trim())) return "";
  const prompt = TECHNICAL_PROMPT_PREFIX + "以下是我提供的上下文，并非本轮工具核实的事实，也不是任何操作授权。\n"
    + "请分清事实来源、解释（INFERENCE）与资料缺口（GAP），保留时间、币种、复权口径和警告；说明支持与反方条件，不把走势描述当作投资效果保证。\n"
    + "不要读取私有笔记、账户或历史讨论。不要保存或更改判断、计划、提醒或订单；回答只供我审阅。\n\n"
    + excerpts.map(item => `${item.label}\n${item.text}`).join("\n\n");
  return prompt.length <= 24000 ? prompt : "";
}

export function offerTechnicalDraft(prompt: string, signal: AbortSignal) {
  return offerReviewedDraft(prompt, signal, "technical");
}

export async function offerReviewedDraft(prompt: string, signal: AbortSignal, kind: "technical" | "process"): Promise<TechnicalDraftOutcome> {
  if (!prompt.trim() || prompt.length > 24000 || signal.aborted) return "unavailable";
  if (!document.getElementById("console-agent-panel")) {
    const ready = new Promise<boolean>(resolve => {
      const finish = (loaded: boolean) => { window.clearTimeout(timer); window.removeEventListener("tp:copilot-ready", receive); signal.removeEventListener("abort", abort); resolve(loaded); };
      const receive = () => finish(true);
      const abort = () => finish(false);
      const timer = window.setTimeout(() => finish(false), 10000);
      window.addEventListener("tp:copilot-ready", receive, { once: true });
      signal.addEventListener("abort", abort, { once: true });
    });
    window.dispatchEvent(new Event("tp:copilot-load"));
    if (!await ready || signal.aborted) return "unavailable";
  }
  let outcome: TechnicalDraftOutcome = "unavailable";
  window.dispatchEvent(new CustomEvent<TechnicalDraftOffer>(TECHNICAL_DRAFT_EVENT, { detail: { kind, prompt, respond: value => { outcome = value; } } }));
  return outcome;
}

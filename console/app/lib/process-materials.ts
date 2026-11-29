import { historicalTime, historicalTradePlan } from "./historical-trade-plan.ts";
import type { ProcessDecision, ProcessRow } from "./investment-process.ts";
import type { ReplayWindow } from "./decision-archive.ts";
import type { ReviewReference } from "./review-action-citation.ts";

export const PROCESS_PROMPT_PREFIX = "请按我选定的资料索引复核这次投资过程。";
export const processQuestions = {
  chronology: "还原判断、执行和复盘的先后次序，指出哪些内容在决策时已有记录。",
  differences: "列出原计划与实际执行中需要我解释的差异；缺少可比价格、仓位或币种时说明原因。",
  review: "准备一份可编辑的复盘草稿，列出下一次可以检查的问题及其依据。",
};
export type ProcessQuestion = keyof typeof processQuestions;
export type Material = { id: string; label: string; lines: string[]; review?: ReviewReference };
const idOk = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/u.test(value);
const record = (value: unknown): ProcessRow => value && typeof value === "object" ? value as ProcessRow : {};

/** Only whitelisted immutable references and times leave the source view. Never serialize a whole row. */
export function processMaterials(decision: ProcessDecision, replay: ProcessRow, reviews: ProcessRow[], window: ReplayWindow, readAt: string): Material[] {
  const cutoff = historicalTime(decision.decided_at), recorded = historicalTime(decision.recorded_at), asOf = historicalTime(readAt);
  if (!idOk(decision.subject_id) || !idOk(decision.decision_id) || cutoff === null || recorded === null || asOf === null || cutoff > recorded || recorded > asOf
    || replay.subject_id !== decision.subject_id || replay.decision_id !== decision.decision_id
    || historicalTime(replay.cutoff) !== cutoff || historicalTime(replay.recorded_at) !== recorded) return [];
  const materials: Material[] = [];
  if (window === "followup" || recorded === cutoff) {
    materials.push({ id: "decision", label: "Decision reference and record times", lines: [
      `判断 ${decision.decision_id}，归属 ${decision.subject_id}；决策时间 ${decision.decided_at}，入库时间 ${decision.recorded_at}。`,
    ] });
    const original = historicalTradePlan(replay, { subjectId: decision.subject_id, decisionId: decision.decision_id });
    if (original.status === "COMPLETE" && idOk(original.plan.plan_id) && original.plan.plan_id === decision.trade_plan_id
      && original.plan.version === decision.trade_plan_version) {
      materials.push({ id: "plan", label: "Original Plan version", lines: [`原计划 ${original.plan.plan_id} v${original.plan.version}（Decision 保存的版本引用）。`] });
    }
  }
  for (const row of Array.isArray(replay.sources) ? replay.sources : []) {
    const source = record(row.source), received = historicalTime(row.recorded_at), fact = historicalTime(row.fact_at);
    if (!["EVIDENCE", "OBSERVATION", "MONITOR"].includes(String(source.kind)) || !idOk(source.source_id) || received === null || received > cutoff
      || (row.fact_at != null && (fact === null || fact > cutoff)) || (source.kind === "MONITOR" && (!idOk(source.monitor_id) || !idOk(source.rule_code)))) continue;
    const ref = source.kind === "MONITOR" ? `${source.source_id} / ${source.monitor_id} / ${source.rule_code}` : source.source_id;
    materials.push({ id: `source:${source.kind}:${ref}`, label: `${source.kind} · ${ref}`, lines: [`来源 ${source.kind} ${ref}，事实时间 ${row.fact_at ?? "缺失"}，入库时间 ${row.recorded_at}。`] });
  }
  if (window === "followup") for (const review of reviews) {
    const generated = historicalTime(review.generated_at), reviewed = historicalTime(review.reviewed_at);
    const { review_version: version } = review;
    if (!Array.isArray(review.decision_ids) || !review.decision_ids.includes(decision.decision_id) || !idOk(review.run_id)
      || !idOk(review.review_id) || typeof version !== "number" || !Number.isSafeInteger(version) || version < 1
      || reviewed === null || generated === null || generated < recorded || reviewed < generated || reviewed > asOf) continue;
    materials.push({ id: `review:${review.run_id}:${version}:${review.review_id}`, label: `Period review · ${review.review_id} · v${version}`,
      review: { runId: review.run_id, reviewId: review.review_id, version }, lines: [
      `期间快照 ${review.run_id} 含该判断；人工复盘 ${review.review_id} v${version}，记录于 ${review.reviewed_at}，读取截止 ${readAt}。按所选版本核对，复盘适用于整个期间。`,
    ] });
  }
  return materials;
}

export function processPrompt(question: ProcessQuestion, items: Material[], window: ReplayWindow, decision: ProcessDecision, readAt: string): string {
  if (!items.length || !Object.hasOwn(processQuestions, question) || !idOk(decision.subject_id) || !idOk(decision.decision_id)) return "";
  const backfilled = window === "cutoff" && historicalTime(decision.recorded_at) !== historicalTime(decision.decided_at);
  const scope = backfilled ? `判断后来才入库，复核截止 ${decision.decided_at}` : `决策时点 ${decision.decided_at}`;
  const prompt = [PROCESS_PROMPT_PREFIX, processQuestions[question],
    `资料范围：研究标的 ${decision.subject_id}，${scope}，${window === "cutoff" ? "仅考虑此时已公开且已入库的材料" : `区分当时资料与截至 ${readAt} 的后续记录`}。`,
    "以下是用户选择的索引。请仅核对获准读取的所选来源，逐项给出标识和时点。无法回读就标为缺口。请勿读取笔记正文、账户、成交明细或历史讨论。",
    ...items.flatMap(item => item.lines),
    "分别列出可核对事实、可能解释、尚缺信息和待我审阅的建议。数字只引用已验证快照并保留计价币种、算法和样本分母；不合并不同币种。勿以事后走势推定原因或心理。",
    "输出供我修改、采纳或拒绝。不要写入判断、计划、提醒、复盘或订单。"].join("\n");
  return prompt.length <= 24000 ? prompt : "";
}

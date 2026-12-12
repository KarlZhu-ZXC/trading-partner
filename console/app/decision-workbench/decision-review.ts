import { shortId } from "../components/ui";
import { type PriorDecisionReference } from "./prior-decision-picker";
import { type DecisionAction, type DecisionScenario } from "./journal-types";

export const DECISION_ACTIONS: Array<{ value: DecisionAction; label: string }> = [
  { value: "no_action", label: "不采取行动" },
  { value: "watch", label: "观察" },
  { value: "hold", label: "持有" },
  { value: "initiate_intent", label: "建仓意向" },
  { value: "add_intent", label: "加仓意向" },
  { value: "reduce_intent", label: "减仓意向" },
  { value: "exit_intent", label: "退出意向" },
  { value: "avoid", label: "回避" },
  { value: "research_more", label: "继续研究" },
];

export const DECISION_SCENARIOS: DecisionScenario[] = ["UPSIDE", "SIDEWAYS", "PULLBACK", "INVALIDATION"];

export function buildDecisionRationale(
  manualSourceReview: boolean,
  decisionScenario: DecisionScenario,
  selectedAction: string,
  reason: string,
  decisionReviewDate: string,
  decisionSourceNote: string | null,
  scenarioLines: string[],
): string {
  if (manualSourceReview) {
    return [
      "Manual Source Review",
      `Action: ${selectedAction}`,
      `Reason: ${reason}`,
      `Review Due: ${decisionReviewDate || "Not Set"}`,
      ...(decisionSourceNote ? ["", `Source Note Revision: ${decisionSourceNote}`] : []),
      "",
      "This independent Decision does not adopt or close the Observation review.",
      "This Decision Record does not submit, modify, or authorize an order.",
    ].join("\n");
  }
  return [
    "Strategy: strategy_v1",
    `Current Scenario: ${decisionScenario}`,
    `Action: ${selectedAction}`,
    `Reason: ${reason}`,
    `Review Due: ${decisionReviewDate || "Not Set"}`,
    "",
    ...scenarioLines,
    ...(decisionSourceNote ? ["", `Source Note Revision: ${decisionSourceNote}`] : []),
    "",
    "This Decision Record does not submit, modify, or authorize an order.",
  ].join("\n");
}

export function decisionDialogTitle(manualSourceReview: boolean, sourceRevisionId: string | null): string {
  if (manualSourceReview) return "独立审阅笔记";
  return sourceRevisionId ? "审阅观点变化" : "记录决策";
}

export function decisionDialogDescription(
  manualSourceReview: boolean,
  priorDecision: PriorDecisionReference | null,
  sourceRevisionId: string | null,
): string {
  if (manualSourceReview && priorDecision) return `基于这版完整笔记，记录「${priorDecision.title ?? shortId(priorDecision.id)}」的后续决策。`;
  if (manualSourceReview) return "用这版完整笔记记录独立决策。笔记的审阅状态保持不变，不会被采纳或关闭。";
  if (priorDecision) return `核对后用新决策取代 ${shortId(priorDecision.id)}。此操作不会提交或授权订单。`;
  if (sourceRevisionId) return "对照导入观点和已确认的判断，修改结论后再记录决策。持仓、监控和订单不会自动变更。";
  return "保存到本地决策记录。此操作不会提交或授权订单。";
}

export function decisionDialogConfirmLabel(manualSourceReview: boolean, sourceRevisionId: string | null): string {
  if (manualSourceReview) return "确认记录独立决策";
  return sourceRevisionId ? "确认并记录决策" : "保存决策";
}

export function decisionDialogNote(
  manualSourceReview: boolean,
  planLinkReady: boolean,
  planVersion: number,
  decisionSourceNote: string | null,
): string {
  if (manualSourceReview) return "决策将引用这版完整原文，笔记审阅状态保持不变。";
  const planSummary = planLinkReady ? `，关联交易计划 v${planVersion}` : "";
  return `策略记为 strategy_v1${planSummary}。所选情景记录本次行动，其他情景保留为 REVIEW。${decisionSourceNote ? "草稿来自指定笔记版本，请核对并编辑后再保存。" : ""}`;
}

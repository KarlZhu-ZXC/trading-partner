import { displayCode } from "./display-code.ts";
import { positionRows, positionSummary, previewValue, samePositionAccount, type PositionPreview } from "./note-position-preview.ts";

export type PositionScenario = { id: string; name: string; result: PositionPreview };
export const MAX_POSITION_SCENARIOS = 3;
export function positionScenarioLabel(item: PositionScenario, index: number): string {
  return `${index + 1}. ${item.name}`;
}

export function samePositionScope(left: PositionPreview, right: PositionPreview): boolean {
  return left.note_revision_id === right.note_revision_id && left.instrument_id === right.instrument_id
    && left.snapshot_id === right.snapshot_id && samePositionAccount(left.account, right.account);
}

export function positionComparisonRows(scenarios: PositionScenario[]): string[][] {
  if (!scenarios.length) return [];
  if (scenarios.some(item => !samePositionScope(scenarios[0].result, item.result))) throw new Error("对比范围不匹配");
  return [
    ["假设成交价", ...scenarios.map(item => item.result.inputs.price)],
    ["目标仓位", ...scenarios.map(item => `${item.result.inputs.target_percent}%`)],
    ["压力价", ...scenarios.map(item => item.result.inputs.stress_price ?? "未填写")],
    ["重估账户净资产", ...scenarios.map(item => previewValue(item.result.revalued_nav))],
    ["计算状态", ...scenarios.map(item => displayCode(item.result.status))],
    ...positionRows(scenarios[0].result).map(([label], index) => [label, ...scenarios.map(item => {
      const [, before, after] = positionRows(item.result)[index];
      return `${before} → ${after}`;
    })]),
  ];
}

export function positionComparisonSummary(scenarios: PositionScenario[], preference: string): string {
  if (!scenarios.length) return "";
  // Validate identity before producing any saved comparison text.
  positionComparisonRows(scenarios);
  const chosen = scenarios.find(item => item.id === preference);
  const choice = preference === "KEEP_CURRENT" ? "维持现状" : chosen ? positionScenarioLabel(chosen, scenarios.indexOf(chosen)) : "待决定";
  return ["A2 独立仓位方案比较（个人思考，未执行）", `当前倾向：${choice}`,
    "各方案从同一历史账户快照独立计算；假设价格不同时各自重估净资产。方案不连续执行，不相加，也不代表可执行购买力。",
    ...scenarios.map((item, index) => `方案：${positionScenarioLabel(item, index)}\n${positionSummary(item.result)}`),
  ].join("\n\n");
}

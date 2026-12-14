import { displayCode } from "./display-code.ts";
import { matchesPreviewInputs, positionWarning, previewValue, samePositionAccount, type PositionAccount, type PositionPreview } from "./note-position-preview.ts";

export type StageInput = PositionPreview["inputs"] & { condition: string };
type StageValues = PositionPreview["before"] & { remaining_value: string };
export type PositionStageResult = {
  index: number; inputs: StageInput; status: string; before: StageValues | null; after: StageValues | null;
  revalued_nav: string | null; theoretical_target_quantity: string | null;
  theoretical_delta_quantity: string | null; theoretical_delta_value: string | null;
  delta_quantity: string | null; delta_value: string | null; total_delta_value: string | null;
  cash_deficit: string | null; original_sellable_remaining: string | null;
  trade_unit: string | null; trade_unit_basis: string; warning_codes: string[];
};
export type StagedPositionPreview = {
  note_revision_id: string; instrument_id: string; snapshot_id: string; account: PositionAccount;
  status: string; stages: PositionStageResult[]; warning_codes: string[];
  total_delta_value: string | null; final_quantity: string | null; final_cash: string | null;
  execution_effect: false; basis: "ORDERED_ONE_ACCOUNT_HYPOTHETICAL_STAGES";
};
export const STAGED_LIMITS = "各阶段假设按列出顺序全部发生，条件仅是你的文字记录，系统不会判断触发或执行。后续阶段承接前一步假设余额；新买股份不视为已结算可卖。账面现金不是购买力，现金缺口不代表获准融资。未计费用、税费、滑点、其他持仓或期权的价格变化；未创建计划、监控或订单。";

export function matchesStagedPreview(result: StagedPositionPreview, revision: string, instrument: string, account: PositionAccount, inputs: StageInput[]): boolean {
  return result.note_revision_id === revision && result.instrument_id === instrument
    && result.snapshot_id === account.snapshot_id && samePositionAccount(result.account, account)
    && result.execution_effect === false && result.basis === "ORDERED_ONE_ACCOUNT_HYPOTHETICAL_STAGES"
    && result.stages.length === inputs.length && result.stages.every((stage, index) => stage.index === index + 1
      && matchesPreviewInputs(stage.inputs, inputs[index]) && stage.inputs.condition === inputs[index].condition);
}

export function stagedWarning(code: string): string {
  return ({
    ORDERED_STAGES_ASSUMED_NOT_TRIGGERED: "阶段顺序与条件均为假设，未检查触发条件。",
    NEW_SHARES_NOT_ASSUMED_SETTLED: "新增股份不会补充原快照的可卖量；结算和执行可行性未核实。",
    PREVIOUS_STAGE_UNAVAILABLE: "上一阶段没有可承接的取整结果，本阶段无法计算。",
    OTHER_ACCOUNT_POSITIONS_EXCLUDED: "其他账户的该标的持仓未合并。",
  } as Record<string, string>)[code] ?? positionWarning(code);
}

export function stagedRows(stage: PositionStageResult, currency: string): string[][] {
  const suffix = ` ${currency}`;
  const stress = stage.inputs.stress_price !== null;
  return [
    ["持仓股数", previewValue(stage.before?.quantity), previewValue(stage.after?.quantity)],
    ["占本阶段重估净资产", previewValue(stage.before?.weight_percent, "%"), previewValue(stage.after?.weight_percent, "%")],
    ["现货市值", previewValue(stage.before?.market_value, suffix), previewValue(stage.after?.market_value, suffix)],
    ["假设账面现金", previewValue(stage.before?.cash, suffix), previewValue(stage.after?.cash, suffix)],
    ["其余净值（含现金）", previewValue(stage.before?.remaining_value, suffix), previewValue(stage.after?.remaining_value, suffix)],
    ["本阶段现货压力损失", stress ? previewValue(stage.before?.stress_loss, suffix) : "未计算", stress ? previewValue(stage.after?.stress_loss, suffix) : "未计算"],
    ["本阶段压力损失 / 净资产", stress ? previewValue(stage.before?.stress_percent, "%") : "未计算", stress ? previewValue(stage.after?.stress_percent, "%") : "未计算"],
  ];
}

export function stagedSummary(result: StagedPositionPreview): string {
  const account = result.account;
  return [
    "A3 顺序分阶段仓位假设（个人可编辑记录，未执行）",
    `笔记版本：${result.note_revision_id}；标的：${result.instrument_id}`,
    `原始账户：${displayCode(account.provider)} / 环境：${displayCode(account.environment, "未知")} / ${account.account_ref} / ${account.currency}`,
    `原始快照：${result.snapshot_id}；截至：${account.account_as_of}；读取时间：${account.fetched_at}；持仓覆盖：${displayCode(account.positions_coverage)}`,
    `原始净资产：${previewValue(account.net_assets)}；市值：${previewValue(account.market_value)}；股数：${previewValue(account.quantity)}；现金：${previewValue(account.cash)}；可卖量：${previewValue(account.sellable_quantity)}`,
    ...result.stages.map(stage => [
      `阶段 ${stage.index}：${displayCode(stage.status)}；用户条件：${stage.inputs.condition || "未填写"}`,
      `假设价：${stage.inputs.price}；目标占净资产：${stage.inputs.target_percent}%；压力价：${stage.inputs.stress_price ?? "未填写"}；本阶段净资产：${previewValue(stage.revalued_nav)}`,
      ...stagedRows(stage, account.currency).map(([label, before, after]) => `${label}：阶段前 ${before} → 阶段后 ${after}`),
      `理论股数调整：${previewValue(stage.theoretical_delta_quantity)}；理论金额：${previewValue(stage.theoretical_delta_value)}；取整股数调整：${previewValue(stage.delta_quantity)}；本次资金占用（正为占用）：${previewValue(stage.delta_value)}`,
      `累计资金占用（相对原快照）：${previewValue(stage.total_delta_value)}；现金缺口：${previewValue(stage.cash_deficit)}；剩余原快照可卖量：${previewValue(stage.original_sellable_remaining)}；交易单位：${previewValue(stage.trade_unit)} / ${stage.trade_unit_basis}`,
      `阶段限制：${stage.warning_codes.map(stagedWarning).join("；") || "无额外数据警告"}`,
    ].join("\n")),
    `整体状态：${displayCode(result.status)}；最终股数：${previewValue(result.final_quantity)}；最终假设现金：${previewValue(result.final_cash)}；累计资金占用：${previewValue(result.total_delta_value)}`,
    `共同限制：${result.warning_codes.map(stagedWarning).join("；")}`, STAGED_LIMITS,
  ].join("\n\n");
}

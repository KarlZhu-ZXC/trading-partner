export type ObservationResearchSource = {
  note_revision_id: string;
  note_id: string;
  note_version: number;
  coverage?: "FULL" | "SUMMARY_ONLY";
  title: string;
  instrument_id: string | null;
  observed_at: string;
  analysis_kind: "ESCALATED_REVIEW" | "INTERPRETATION" | null;
  analysis_id: string | null;
  provider: string | null;
  model: string | null;
  created_at: string | null;
};

type Viewpoint = {
  speaker_kind: string;
  speaker_label: string;
  summary: string;
  direction: string;
  holding_horizon: string;
  structure: string;
  source_block_ordinals: number[];
};

type Scenario = {
  scenario: string;
  action: string;
  condition: string;
  confirmation: string;
  loss_boundary: string;
};

export type ObservationResearchDraft = {
  source: ObservationResearchSource;
  payload: {
    change_relation?: string;
    suggested_next_step?: string;
    material_change_summary: string;
    viewpoints: Viewpoint[];
    user_scenarios: Scenario[];
    catalysts: string[];
    key_levels: string[];
    missing_evidence: string[];
    contradictions: string[];
  } | null;
  warnings: string[];
};

export type ObservationResearchSeed = {
  source: ObservationResearchSource;
  warnings: string[];
  ready: boolean;
  subject: {
    subjectType: string; title: string; summary: string; instrument: string;
    tags: string; linkedSubjectIds: string;
  };
  thesis: { title: string; statement: string; rationale: string; invalidationCheckNote: string };
  plan: {
    instrument: string;
    notes: string;
    conditions: {
      conditionCode: string; phase: string; mode: string; description: string;
      severity: string; factType: string; metricKey: string;
      comparator: string; threshold: string; unit: string;
    }[];
  };
  keyLevels: string[];
  fullReviewText: string;
  otherViewpoints: { speaker: string; summary: string }[];
};

/** Project an already-parsed, exact Observation into editable form text only. */
export function observationResearchSeed(draft: ObservationResearchDraft): ObservationResearchSeed {
  const { source, payload } = draft;
  const warnings = [...draft.warnings];
  const bound = (value: string, maximum: number, field: string): string => {
    if (value.length <= maximum) return value;
    warnings.push(`${field} 超出编辑器字数限制，仍可查看完整解析。`);
    return value.slice(0, maximum);
  };
  const symbol = source.instrument_id?.split(":").at(-1) ?? "观察记录";
  const userViews = payload?.viewpoints.filter((item) => item.speaker_kind === "USER") ?? [];
  const otherViews = payload?.viewpoints.filter((item) => item.speaker_kind !== "USER") ?? [];
  const scenarios = payload?.user_scenarios ?? [];
  const origin = `观察复核： ${source.note_revision_id} (v${source.note_version})\n分析：${source.analysis_kind ?? "unavailable"} · ${source.model ?? "unknown"} · ${source.analysis_id ?? "none"}`;
  const userText = userViews.map((item) => `${item.summary}\n方向：${item.direction}，持有周期：${item.holding_horizon}。\n结构：${item.structure}\n原文段落：${item.source_block_ordinals.join(", ")}`).join("\n\n");
  const scenarioText = scenarios.map((item) => `${item.scenario} · ${item.action}\n条件：${item.condition}\n确认依据：${item.confirmation}\n损失边界：${item.loss_boundary}`).join("\n\n");
  const reference = (label: string, values: string[] | undefined): string => values?.length
    ? `${label}\n${values.map((item) => `- ${item}`).join("\n")}` : "";
  const referenceText = [
    payload?.change_relation ? `关系变更： ${payload.change_relation}` : "",
    payload?.material_change_summary ? `变化摘要\n${payload.material_change_summary}` : "",
    reference("解析层级引用（使用前请核实发言者、日期和角色）", payload?.key_levels),
    reference("催化事件引用", payload?.catalysts),
    reference("缺少证据", payload?.missing_evidence),
    reference("与复核内容矛盾", payload?.contradictions),
    payload?.suggested_next_step ? `模型下一步： ${payload.suggested_next_step}` : "",
  ].filter(Boolean).join("\n\n");
  const rationale = [origin, userText, scenarioText, referenceText].filter(Boolean).join("\n\n");
  const invalidation = scenarios.find((item) => item.scenario === "INVALIDATION");
  if (payload && !userViews.length) warnings.push("未识别出本人观点。请先填写自己的投资判断，再提交候选项。");
  const token = source.note_revision_id.replace(/[^a-zA-Z0-9]/g, "").slice(-12);
  return {
    source,
    warnings,
    ready: Boolean(payload && source.instrument_id),
    subject: {
      subjectType: source.instrument_id?.startsWith("equity:") ? "company" : "theme",
      title: `${symbol} 研究`,
      summary: `研究 ${symbol} 基本面、催化事件、估值、市场结构以及不断变化的外部观察。`,
      instrument: source.instrument_id ?? "",
      tags: `${symbol.toLowerCase()}, observation_source`,
      linkedSubjectIds: "",
    },
    thesis: {
      title: `${symbol} 投资判断草稿`,
      statement: bound(userViews.map((item) => item.summary).join("\n\n"), 8000, "投资判断陈述"),
      rationale: bound(rationale, 16000, "投资判断理由"),
      invalidationCheckNote: invalidation
        ? bound(`${invalidation.condition}\n${invalidation.confirmation}\n${invalidation.loss_boundary}`, 4000, "无效说明") : "",
    },
    plan: {
      instrument: source.instrument_id ?? "",
      notes: bound(rationale, 8000, "交易计划笔记"),
      conditions: userViews.length ? scenarios.map((item) => ({
        conditionCode: `obs_${item.scenario.toLowerCase()}_${token}`,
        phase: "REVIEW", mode: "MANUAL",
        description: bound(`${item.scenario} · ${item.action}\n条件：${item.condition}\n确认依据：${item.confirmation}\n损失边界：${item.loss_boundary}`, 2000, "场景条件"),
        severity: "MEDIUM", factType: "PRICE", metricKey: "last_price",
        comparator: "GTE", threshold: "", unit: "",
      })) : [],
    },
    keyLevels: payload?.key_levels ?? [],
    fullReviewText: [rationale, ...otherViews.map((item) => `其他发言人： ${item.speaker_label}\n${item.summary}\n方向：${item.direction}，持有周期：${item.holding_horizon}。\n结构：${item.structure}\n原文段落：${item.source_block_ordinals.join(", ")}`)].join("\n\n"),
    otherViewpoints: otherViews.map((item) => ({ speaker: item.speaker_label, summary: item.summary })),
  };
}

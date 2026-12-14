"use client";

import { displayCode } from "../lib/display-code";
import { researchOutcome, navigateQuestionResearch } from "../lib/question-research";
import { Badge, DescriptionList, Disclosure, LinkButton } from "./ui";
import type { AgentReceipt, CopilotResearch, CopilotResearchProfile } from "../lib/agent-api";
import styles from "./copilot-research-progress.module.css";

const labels: Record<string, string> = { READ: "收集证据", SYNTHESIZE: "生成回答", CHALLENGE: "反向复核", EVIDENCE_CHECK: "核查证据", COMPLETED: "已完成", TIME_BUDGET: "时间预算已用尽", MODEL_BUDGET: "模型调用预算已用尽", TOOL_BUDGET: "工具调用预算已达", ROUND_LIMIT: "轮次限制已达到", EVIDENCE_GAP: "证据缺口", CANCELLED: "已取消", FAILED: "失败" };

export function CopilotResearchProgress({ research, recoveredStatus, receipts = [], usage, conversationId, messageId }: { conversationId?: string; messageId?: string; research: CopilotResearch; recoveredStatus?: string; receipts?: AgentReceipt[]; usage?: { input_tokens?: unknown; output_tokens?: unknown } }) {
  const recovered = Boolean(recoveredStatus);
  const questionHref = research.question_context ? `/research?subject_id=${encodeURIComponent(research.question_context.subject_id)}&section=thesis#question-${encodeURIComponent(research.question_context.question_id)}` : "";
  const sourcesHref = research.question_context && conversationId && messageId ? `/research?subject_id=${encodeURIComponent(research.question_context.subject_id)}&section=evidence&research_conversation_id=${encodeURIComponent(conversationId)}&research_message_id=${encodeURIComponent(messageId)}` : "";
  const modelUnknown = recovered || research.gaps.includes("MODEL_USAGE_UNAVAILABLE") || research.gaps.includes("MODEL_PROGRESS_UNAVAILABLE");
  const progressUnknown = recovered || research.gaps.includes("MODEL_PROGRESS_UNAVAILABLE");
  const tokenCount = (value: unknown) => !recovered && typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
  const inputTokens = tokenCount(usage?.input_tokens);
  const outputTokens = tokenCount(usage?.output_tokens);
  const usageCoverage = inputTokens === null && outputTokens === null ? "不可用" : research.usage_complete && inputTokens !== null && outputTokens !== null ? "完整" : "部分";
  return <section aria-label="研究进展" className={styles.progress}>
    <header className={styles.heading}><strong>{research.mode === "challenge" ? "反向复核" : "研究"}</strong><Badge value={recoveredStatus ?? research.phase} /></header>
    <ul aria-label="研究重点"><li>哪些来源事实能回答这个问题？</li><li>仍存在哪些证据缺口或矛盾？</li><li>哪些证据支持这一结论？</li></ul>
    {recovered ? <p>恢复后无法获取进度和模型使用情况。以下保存的工具回执显示已完成步骤，原始预算仍保留。</p> : <ol className={styles.steps}>{research.steps.map((step) => <li key={step.code}><span>{labels[step.code]}</span><Badge value={step.status} /></li>)}</ol>}
    <DescriptionList columns={2} items={[
      { label: "模型调用", value: `${modelUnknown ? "不可用" : research.model_calls_attempted} / ${research.max_model_calls}` },
      { label: "工具调用", value: `${progressUnknown ? "不可用" : research.tool_calls_attempted} / ${research.max_tool_calls}` },
      { label: "已用时间", value: `${progressUnknown ? "不可用" : `${(research.elapsed_ms / 1000).toFixed(1)}s`} / ${research.max_seconds}s` },
      { label: "成本", value: "不可用" },
      { label: "已报告的输入令牌", value: inputTokens ?? "不可用" },
      { label: "已报告的输出令牌", value: outputTokens ?? "不可用" },
      { label: "用量统计完整性", value: usageCoverage },
      { label: "已完成阅读", value: recovered ? "查看已保存的回执" : research.completed_reads },
      { label: "字段证据", value: recovered ? "不可用" : displayCode(research.evidence_status) },
    ]} />
    {!recovered && research.phase === "FINISHED" && research.evidence_status !== "NOT_CHECKED" && <DescriptionList columns={2} items={[{ label: "精确字段匹配", value: research.verified_claims }, { label: "未通过核查的陈述数", value: research.blocked_claims }]} />}
    <p>字段检查验证源值和上下文，而非模型解释的含义。引用的解读仍可能误读范围。令牌值仅包含已报告的使用情况，服务商内部尝试和成本信息不可获得。</p>
    {(research.stop_reason || recovered) && <div aria-label="研究结果"><strong>{researchOutcome(recoveredStatus ?? research.stop_reason, research.verified_claims, recovered ? [...research.gaps, "MODEL_PROGRESS_UNAVAILABLE"] : research.gaps).title}</strong><p>{researchOutcome(recoveredStatus ?? research.stop_reason, research.verified_claims, recovered ? [...research.gaps, "MODEL_PROGRESS_UNAVAILABLE"] : research.gaps).next}</p><p>已保存的问题和判断未发生变更。</p></div>}
    {research.question_context && <div><p>问题v{research.question_context.question_version} · 证据截止 {research.question_context.evidence_cutoff} · 已准备的来源 {displayCode(research.question_context.source_coverage)}</p><LinkButton href={questionHref} onClick={(event) => navigateQuestionResearch(event, questionHref)}>返回研究问题</LinkButton>{conversationId && messageId && !recovered && research.phase === "FINISHED" && <LinkButton href={sourcesHref} onClick={(event) => navigateQuestionResearch(event, sourcesHref)}>复核准备的来源</LinkButton>}</div>}
    {research.stop_reason && !recovered && <p role="status"><strong>{labels[research.stop_reason]}</strong></p>}
    {research.gaps.length > 0 && !recovered && <p>证据缺口： {research.gaps.map(code => displayCode(code)).join(" · ")}</p>}
    {recovered && receipts.length > 0 && <Disclosure title={`已保存的工具步骤 · ${receipts.length}`} variant="compact"><ol>{receipts.map((receipt) => <li key={receipt.receipt_id}>{displayCode(receipt.capability)} · {displayCode(receipt.operation)} · {receipt.error_codes.length ? receipt.error_codes.join(" · ") : "已记录"}</li>)}</ol></Disclosure>}
  </section>;
}


export function CopilotResearchProfiles({ profiles }: { profiles: CopilotResearchProfile[] }) {
  if (profiles.length === 0) return null;
  return <Disclosure title="研究使用概况" variant="compact"><p>不同提示词的描述性样本和证据需求，而非模型排名。令牌总数仅包含已报告的使用量，成本仍不可用。</p>{profiles.slice(0, 20).map((profile, index) => <section key={index} className={styles.progress}><strong>{profile.provider ?? "未知服务商"} · {profile.model ?? "未知模型"} · {profile.reasoning_effort ?? "服务商默认值"} · {displayCode(profile.mode)}</strong><p>预算： {profile.max_seconds}s · {profile.max_model_calls} 模型调用 · {profile.max_tool_calls} 工具调用</p><DescriptionList columns={2} items={[{ label: "样本 / 已完成", value: `${profile.sample_count} / ${profile.completed_count}` }, { label: "已用时 P50 / P95", value: `${(profile.p50_elapsed_ms / 1000).toFixed(1)}s / ${(profile.p95_elapsed_ms / 1000).toFixed(1)}s` }, { label: "已报告的输入令牌", value: profile.input_tokens ?? "不可用" }, { label: "已报告的输出令牌", value: profile.output_tokens ?? "不可用" }, { label: "用量统计完整性", value: profile.usage_complete ? "完整" : "部分" }, { label: "成本", value: "不可用" }]} /></section>)}</Disclosure>;
}

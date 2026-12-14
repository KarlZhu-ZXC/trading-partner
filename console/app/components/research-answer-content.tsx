"use client";

import { displayCode } from "../lib/display-code";
import { useMemo } from "react";
import { Disclosure } from "./ui";
import { AgentMessageContent } from "./agent-message-content";
import {
  humanizeResearchEvidenceField,
  parseResearchPresentation,
  segmentResearchEvidence,
  type ResearchEvidenceField,
} from "../lib/research-evidence-presentation";
import styles from "./research-answer-content.module.css";

type ResearchAnswerContentProps = {
  content: string;
  presentation?: unknown;
};

function contextClassName(key: string): string | undefined {
  if (key === "warnings") return styles.warning;
  if (key === "degraded") return styles.degraded;
  return undefined;
}

const HIDDEN_CONTEXT_KEYS = new Set(["source", "sources", "url", "source_url"]);

function materialContext(field: ResearchEvidenceField): Array<[string, string]> {
  return Object.entries(field.metadata).filter(([key, value]) => {
    if (HIDDEN_CONTEXT_KEYS.has(key)) return false;
    if (key === "degraded") return value === "true";
    if (key === "warnings") return value.trim().length > 0;
    return true;
  });
}

function ResearchEvidenceFieldView({ field }: { field: ResearchEvidenceField }) {
  const context = materialContext(field);
  return (
    <section
      aria-label={`研究证据 · ${humanizeResearchEvidenceField(field)}`}
      className={styles.field}
      data-evidence-path={field.path}
      data-evidence-null={field.isNull ? "true" : "false"}
    >
      <div className={styles.valueLine}>
        <span className={styles.label}>{humanizeResearchEvidenceField(field)}</span>
        <strong className={styles.value}>{field.isNull ? "不可用（空值）" : field.scalar}</strong>
      </div>
      {context.length > 0 && (
        <p className={styles.context} aria-label="证据上下文">
          {context.map(([key, value]) => (
            <span className={contextClassName(key)} key={key}>
              <span className={styles.contextLabel}>{humanizeContextKey(key)}：</span>{contextValue(key, value)}
            </span>
          ))}
        </p>
      )}
      <Disclosure
        className={styles.raw}
        description="完整字段路径及源上下文"
        title="查看原始证据字段"
        variant="code"
      >
        <div className={styles.rawBody}>
          <pre><code>{field.raw}</code></pre>
        </div>
      </Disclosure>
    </section>
  );
}

const CONTEXT_LABELS: Record<string, string> = {
  instrument_id: "标的代码",
  account_ref: "账户",
  metric_code: "指标代码",
  unit: "单位",
  units: "单位",
  scale: "比例",
  period_end: "期末",
  period_type: "周期类型",
  adjustment: "调整",
  currency: "币种",
  as_of: "截至",
  observed_at: "观察时间",
  timestamp: "时间",
  published_at: "发布时间",
  quote_at: "报价时间",
  snapshot_at: "快照时间",
  source_as_of: "来源日期",
  price_basis: "价格基准",
  basis: "依据",
  freshness: "时效",
  source: "来源",
  sources: "来源",
  warnings: "注意事项",
  degraded: "受限",
  confirmed: "已确认",
  confirmed_at: "确认时间",
  status: "状态",
  direction: "方向",
  url: "URL",
  source_url: "源 URL",
};

function contextValue(key: string, value: string): string {
  if (["price_basis", "freshness", "adjustment", "degraded", "confirmed", "status", "direction", "warnings"].includes(key)) {
    return displayCode(value);
  }
  return value;
}

function humanizeContextKey(key: string): string {
  return CONTEXT_LABELS[key]
    ?? key.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function ResearchAnswerContent({ content, presentation }: ResearchAnswerContentProps) {
  const segments = useMemo(
    () => parseResearchPresentation(presentation, content) ?? segmentResearchEvidence(content),
    [content, presentation],
  );
  if (!segments) return <AgentMessageContent content={content} />;
  const facts = segments.flatMap(s => s.kind === "field" ? [s.field] : []);
  const missing = facts.filter(f => f.isNull).length;
  const cautions = facts.filter(f => f.metadata.degraded === "true" || f.metadata.warnings?.trim()).length;
  const undated = facts.filter(f => !Object.entries(f.metadata).some(([k,v]) =>
    /^(as_of|observed_at|published_at|timestamp|source_as_of|snapshot_at|quote_at)$/.test(k) && v.trim()
  )).length;

  return (
    <div className={`${styles.answer} agent-message-content`}>
      {facts.length > 0 && <p className={styles.context} aria-label="引用核查">
        引用字段 {facts.length} 处 · 缺值 {missing} · 有警告或降级 {cautions} · 未附时点 {undated}。字段之外的判断需另行核实。
      </p>}
      {segments.map((segment, index) => segment.kind === "field" ? (
        <ResearchEvidenceFieldView
          field={segment.field}
          key={`evidence-${index}-${segment.field.path}`}
        />
      ) : segment.kind === "metadata" ? (
        <Disclosure title="查看答案参考" variant="code" key={`metadata-${index}`}>
          <div className={styles.rawBody}><pre><code>{segment.metadata.raw}</code></pre></div>
        </Disclosure>
      ) : segment.text ? (
        <AgentMessageContent content={segment.text} key={`text-${index}`} />
      ) : null)}
    </div>
  );
}

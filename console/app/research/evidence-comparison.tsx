"use client";

import { displayCode } from "../lib/display-code";
import { sourceKey, type SourceReadRef } from "../lib/research-source-reader";

import { useMemo, useState } from "react";
import {
  Badge,
  DescriptionList,
  Disclosure,
  Empty,
  ErrorNote,
  FormField,
  Select,
  TextLink,
  formatDate,
} from "../components/ui";
import type {
  EvidenceImpact,
  EvidenceLinks,
  EvidenceSource,
  EvidenceTarget,
  SharedEvidenceLinksRead,
} from "./evidence-impact-panel";
import styles from "../styles/evidence-comparison.module.css";
import { EvidenceSourceReader } from "./evidence-source-reader";

type Lane = "supports" | "contradicts" | "uncertain";

const LANE_LABELS: Record<Lane, string> = {
  supports: "支持",
  contradicts: "反驳",
  uncertain: "不确定",
};

type Props = {
  subjectId: string;
  snapshot: EvidenceLinks | null;
  linksRead?: SharedEvidenceLinksRead;
};

function exactTargetKey(target: Pick<EvidenceTarget, "thesis_revision_id" | "assumption_id">): string {
  return `${target.thesis_revision_id}:${target.assumption_id}`;
}

function sourceReference(ref: SourceReadRef): string {
  const parts = [`${ref.kind} · ${ref.source_id}`];
  if (ref.kind === "MONITOR" || ref.monitor_id || ref.rule_code) {
    parts.push(`monitor_id=${ref.monitor_id ?? "unavailable"}`);
    parts.push(`rule_code=${ref.rule_code ?? "unavailable"}`);
  }
  return parts.join(" · ");
}

function safeHttpUrl(value: string | null | undefined): string | null {
  if (!value?.trim()) return null;
  try {
    const parsed = new URL(value.trim());
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password || !parsed.hostname) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function sourceForImpact(snapshot: EvidenceLinks, impact: EvidenceImpact): EvidenceSource {
  const source = snapshot.sources.find((item) => sourceKey(item.source) === sourceKey(impact.source));
  if (source) return source;
  return {
    source: impact.source,
    title: impact.source_available === false ? "来源不可用" : "源元数据不可用",
    source_name: null,
    source_url: null,
    source_url_invalid: false,
    fact_at: null,
    recorded_at: null,
    origin: "历史不可变参考",
    warning_codes: ["SOURCE_METADATA_UNAVAILABLE"],
  };
}

function sourceIsUnavailable(snapshot: EvidenceLinks, impact: EvidenceImpact): boolean {
  if (impact.source_available === false) return true;
  if (impact.source_available === true) return false;
  return !snapshot.sources.some((item) => sourceKey(item.source) === sourceKey(impact.source));
}

function sourceHref(subjectId: string, source: EvidenceSource): { href: string; external: boolean } | null {
  if (source.source.kind === "OBSERVATION") {
    return {
      href: `/decision-workbench?subject_id=${encodeURIComponent(subjectId)}&note_revision_id=${encodeURIComponent(source.source.source_id)}#notes`,
      external: false,
    };
  }
  const url = safeHttpUrl(source.source_url);
  return url ? { href: url, external: true } : null;
}

function targetForImpact(snapshot: EvidenceLinks, impact: EvidenceImpact): EvidenceTarget | null {
  return snapshot.targets.find((target) => exactTargetKey(target) === exactTargetKey(impact)) ?? null;
}

function targetLabel(target: EvidenceTarget | null, impact?: Pick<EvidenceImpact, "thesis_revision_id" | "assumption_id">): string {
  if (!target) return `历史目标 · 复核 ${impact?.thesis_revision_id ?? "unavailable"} · 假设 ${impact?.assumption_id ?? "unavailable"}`;
  return `${target.thesis_title} · v${target.revision_no} · ${target.is_current ? "current" : "historical"}`;
}

function laneFor(impact: EvidenceImpact): Lane | null {
  if (impact.stance === "supports" || impact.stance === "contradicts" || impact.stance === "uncertain") return impact.stance;
  return null;
}

function sourceDisplayName(source: EvidenceSource): string {
  return source.title || source.source_name?.trim() || "无标题来源";
}

function SourceDetails({ subjectId, source, impact, asOf }: { subjectId: string; source: EvidenceSource; impact: EvidenceImpact; asOf: string }) {
  const link = sourceHref(subjectId, source);
  return <Disclosure className={styles.detail} title="来源详情" variant="compact">
    <DescriptionList columns={2} items={[
      { label: "原始来源", value: link ? <TextLink href={link.href} target={link.external ? "_blank" : undefined} rel={link.external ? "noopener noreferrer" : undefined}>{sourceDisplayName(source)}</TextLink> : sourceDisplayName(source) },
      ...(source.source_name?.trim() ? [{ label: "来源名称", value: source.source_name.trim() }] : []),
      { label: "来源", value: source.origin || "不可用" },
      { label: "事实时间", value: formatDate(source.fact_at) },
      { label: "记录时间", value: formatDate(source.recorded_at) },
      { label: "精确来源引用", value: sourceReference(source.source) },
      { label: "影响 ID / 版本", value: `${impact.impact_id} · v${impact.version}` },
      { label: "投资判断修订", value: impact.thesis_revision_id },
      { label: "假设", value: impact.assumption_id },
    ]} />
    {source.source_url_invalid && <p className={styles.unavailable}>返回了源 URL 但无法安全打开，确切的 URL 未被渲染。</p>}
    <p>来源 ID 与存储内容完全一致。不会从来源类型或来源推断外部 URL。</p>
    <p>警告码</p>
    {source.warning_codes.length > 0 ? <ul>{source.warning_codes.map((warning) => <li key={warning}>{warning}</li>)}</ul> : <p>无记录。</p>}
    <EvidenceSourceReader subjectId={subjectId} source={source.source} asOf={asOf} />
  </Disclosure>;
}

function ImpactCard({ subjectId, snapshot, impact }: { subjectId: string; snapshot: EvidenceLinks; impact: EvidenceImpact }) {
  const target = targetForImpact(snapshot, impact);
  const source = sourceForImpact(snapshot, impact);
  const sourceUnavailable = sourceIsUnavailable(snapshot, impact);
  const knownStance = impact.stance === "supports" || impact.stance === "contradicts" || impact.stance === "uncertain";
  return <article className={styles.item}>
    <div className={styles.itemHeader}>
      <strong>{targetLabel(target, impact)}</strong>
      {!knownStance && <Badge value="STANCE UNAVAILABLE" />}
    </div>
    {target ? <p className={styles.statement}>{target.statement}</p> : <p className={styles.statement}>历史投资判断的目标标签不可用，指定的修订和假设 ID 已保留如下。</p>}
    <div className={`${styles.source}${sourceUnavailable ? ` ${styles.unavailable}` : ""}`}>
      <strong>{sourceDisplayName(source)}</strong>
      <small>{displayCode(source.source.kind)}</small>
      {sourceUnavailable && <small>源元数据目前不可用，此不可变关联仍被保留。</small>}
    </div>
    <p className={styles.rationale}>{impact.rationale || "未记录任何理由。"}</p>
    <p className={styles.meta}>已确认 {formatDate(impact.confirmed_at)} · 复核人 {impact.confirmed_by ?? "unknown"}</p>
    <SourceDetails subjectId={subjectId} source={source} impact={impact} asOf={snapshot.as_of} />
  </article>;
}

export function EvidenceComparison({ subjectId, snapshot, linksRead }: Props) {
  const [targetFilter, setTargetFilter] = useState("");
  const targetOptions = useMemo(() => {
    if (!snapshot) return [];
    const values = [...snapshot.targets];
    const seen = new Set(values.map(exactTargetKey));
    for (const impact of snapshot.impacts.filter((item) => item.state === "ACTIVE")) {
      const key = exactTargetKey(impact);
      if (seen.has(key)) continue;
      values.push({
        thesis_id: impact.thesis_id,
        thesis_revision_id: impact.thesis_revision_id,
        revision_no: 0,
        thesis_title: "历史投资判断目标",
        assumption_id: impact.assumption_id,
        statement: "目标标签不可用",
        is_current: false,
      });
      seen.add(key);
    }
    return values;
  }, [snapshot]);

  if (linksRead?.error && !snapshot) return <section className={styles.root} aria-label="证据对比"><ErrorNote role="alert">证据对比功能在共享数据源范围恢复前不可用。 {linksRead.error}</ErrorNote></section>;
  if (linksRead?.loading && !snapshot) return <section className={styles.root} aria-label="证据对比"><p className={styles.scope} role="status">加载证据对比…</p></section>;
  if (!snapshot) return null;

  const activeImpacts = snapshot.impacts.filter((impact) => impact.state === "ACTIVE").filter((impact) => !targetFilter || exactTargetKey(impact) === targetFilter);
  const lanes: Record<Lane, EvidenceImpact[]> = { supports: [], contradicts: [], uncertain: [] };
  const unavailableStance: EvidenceImpact[] = [];
  for (const impact of activeImpacts) {
    const lane = laneFor(impact);
    if (lane) lanes[lane].push(impact); else unavailableStance.push(impact);
  }
  const sourceCoverage = snapshot.coverage.sources;
  const impactCoverage = snapshot.coverage.impacts;

  return <section className={styles.root} aria-label="证据对比">
    <div className={styles.heading}><p className="card-kicker">比较工作台</p><h3>证据对比</h3></div>
    <p className={styles.scope}>对比已复核的支持位、反证及未解决的解读。展开一个来源以检查其来源和精确引用。</p>
    <div className={styles.controls}><FormField label="精确投资判断修订 + 假设过滤"><Select aria-label="精确投资判断修订 + 假设过滤" value={targetFilter} onChange={(event) => setTargetFilter(event.target.value)}><option value="">所有精确目标</option>{targetOptions.map((target) => <option key={exactTargetKey(target)} value={exactTargetKey(target)}>{targetLabel(target)}</option>)}</Select></FormField></div>
    {linksRead?.error && <p className={styles.warning} role="status">共享证据读取报告刷新错误，保留最后一次加载的对比数据。 {linksRead.error}</p>}
    {sourceCoverage === "UNAVAILABLE" ? <ErrorNote role="alert">源元数据不可用。已保存的关联关系和精确源 ID 仍可见，原始源详情可能不完整。</ErrorNote> : sourceCoverage === "PARTIAL" ? <p className={styles.warning} role="status">来源覆盖不完整。来源元数据缺失的关联仍以不可用的历史参考形式显示。</p> : null}
    {impactCoverage === "UNAVAILABLE" ? <ErrorNote role="alert">此读取的证据关联不可用。未推断出空状态。</ErrorNote> : impactCoverage === "PARTIAL" ? <p className={styles.warning} role="status">证据关联的覆盖范围不完整，此比较可能遗漏超出读取范围的链接。</p> : null}
    {impactCoverage === "UNAVAILABLE" ? null : activeImpacts.length === 0 ? <Empty>{targetFilter ? "没有活跃的证据关联匹配此确切目标。" : "目前该研究标的没有可用的已确认活跃证据关联。"}</Empty> : <><div className={styles.lanes}>{(Object.keys(LANE_LABELS) as Lane[]).map((lane) => <section className={styles.lane} key={lane} aria-label={`${LANE_LABELS[lane]}证据`}><div className={styles.laneHeader}><h4>{LANE_LABELS[lane]}</h4><Badge value={`${lanes[lane].length} LINK${lanes[lane].length === 1 ? "" : "S"}`} /></div>{lanes[lane].length === 0 ? <p className={styles.empty}>此通道中无活跃链接。</p> : <div className={styles.items}>{lanes[lane].map((impact) => <ImpactCard key={`${impact.impact_id}:${impact.version}`} subjectId={subjectId} snapshot={snapshot} impact={impact} />)}</div>}</section>)}</div>{unavailableStance.length > 0 && <section className={styles.lane} aria-label="无立场证据"><div className={styles.laneHeader}><h4>立场不可用</h4><Badge value={`${unavailableStance.length} 未分类`} /></div><p className={styles.warning}>这些活跃的关联关系保留其精确存储值，并且不计入三个复核立场的统计中。</p><div className={styles.items}>{unavailableStance.map((impact) => <ImpactCard key={`${impact.impact_id}:${impact.version}`} subjectId={subjectId} snapshot={snapshot} impact={impact} />)}</div></section>}</>}
  </section>;
}

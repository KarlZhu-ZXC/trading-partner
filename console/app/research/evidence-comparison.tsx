"use client";

import { withinCutoff } from "../lib/decision-archive";

import { safeHttpUrl } from "../lib/presentation-links";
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
import {
  exactTargetKey,
  type EvidenceImpact,
  type EvidenceLinks,
  type EvidenceSource,
  type EvidenceTarget,
} from "../lib/evidence-links";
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
  snapshot: EvidenceLinks;
};

function sourceReference(ref: SourceReadRef): string {
  const parts = [`${displayCode(ref.kind)} · ${ref.source_id}`];
  if (ref.kind === "MONITOR" || ref.monitor_id || ref.rule_code) {
    parts.push(`监控编号 ${ref.monitor_id ?? "不可用"}`);
    parts.push(`规则代码 ${ref.rule_code ?? "不可用"}`);
  }
  return parts.join(" · ");
}

function missingSource(impact: EvidenceImpact): EvidenceSource {
  return {
    source: impact.source,
    title: impact.source_available === false ? "来源不可用" : "来源信息暂缺",
    source_name: null,
    source_url: null,
    source_url_invalid: false,
    fact_at: null,
    recorded_at: null,
    origin: "历史引用",
    warning_codes: ["SOURCE_METADATA_UNAVAILABLE"],
  };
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

function targetLabel(target: EvidenceTarget | null, impact?: Pick<EvidenceImpact, "thesis_revision_id" | "assumption_id">): string {
  if (!target) return `历史关联 · 判断版本 ${impact?.thesis_revision_id ?? "不可用"} · 假设 ${impact?.assumption_id ?? "不可用"}`;
  return `${target.thesis_title} · v${target.revision_no} · ${target.is_current ? "当前版本" : "历史版本"}`;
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
      { label: "来源", value: displayCode(source.origin, "不可用") },
      { label: "事实时间", value: formatDate(source.fact_at) },
      { label: "记录时间", value: formatDate(source.recorded_at) },
      { label: "原始来源编号", value: sourceReference(source.source) },
      { label: "关联编号与版本", value: `${impact.impact_id} · v${impact.version}` },
      { label: "投资判断版本", value: impact.thesis_revision_id },
      { label: "假设", value: impact.assumption_id },
    ]} />
    {source.source_url_invalid && <p className={styles.unavailable}>来源链接无法安全打开，已隐藏。</p>}
    <p>警告码</p>
    {source.warning_codes.length > 0 ? <ul>{source.warning_codes.map((warning) => <li key={warning}>{warning}</li>)}</ul> : <p>无记录。</p>}
    <EvidenceSourceReader subjectId={subjectId} source={source.source} asOf={asOf} />
  </Disclosure>;
}

function ImpactCard({ subjectId, index, impact }: { subjectId: string; index: EvidenceLinks; impact: EvidenceImpact }) {
  const target = index.targetByKey.get(exactTargetKey(impact)) ?? null;
  const matched = index.sourceByKey.get(sourceKey(impact.source));
  const source = matched ?? missingSource(impact);
  const sourceUnavailable = !(impact.source_available ?? Boolean(matched));
  return <article className={styles.item}>
    <div className={styles.itemHeader}>
      <strong>{targetLabel(target, impact)}</strong>
      {!laneFor(impact) && <Badge value="证据立场未知" />}
    </div>
    {target ? <p className={styles.statement}>{target.statement}</p> : <p className={styles.statement}>暂时无法读取这条历史判断，仍可按版本和假设编号查找。</p>}
    <div className={`${styles.source}${sourceUnavailable ? ` ${styles.unavailable}` : ""}`}>
      <strong>{sourceDisplayName(source)}</strong>
      <small>{displayCode(source.source.kind)}</small>
      {sourceUnavailable && <small>暂时无法读取来源详情，原有关联已保留。</small>}
    </div>
    <p className={styles.rationale}>{impact.rationale || "未记录任何理由。"}</p>
    <p className={styles.meta}>已确认 {formatDate(impact.confirmed_at)} · 复核人 {displayCode(impact.confirmed_by, "未知")}</p>
    <SourceDetails subjectId={subjectId} source={source} impact={impact} asOf={index.as_of} />
  </article>;
}

export function EvidenceComparison({ subjectId, snapshot }: Props) {
  const [targetFilter, setTargetFilter] = useState("");
  const labels = useMemo(() => {
    const options = new Map<string, string>();
    for (const [key, target] of snapshot.targetByKey) options.set(key, targetLabel(target));
    for (const impact of snapshot.activeImpacts) {
      const key = exactTargetKey(impact);
      if (!options.has(key)) options.set(key, targetLabel(null, impact));
    }
    return options;
  }, [snapshot]);

  const activeImpacts = targetFilter
    ? snapshot.activeImpacts.filter((impact) => exactTargetKey(impact) === targetFilter)
    : snapshot.activeImpacts;
  const lanes: Record<Lane, EvidenceImpact[]> = { supports: [], contradicts: [], uncertain: [] };
  const unavailableStance: EvidenceImpact[] = [];
  for (const impact of activeImpacts) {
    const lane = laneFor(impact);
    if (lane) lanes[lane].push(impact); else unavailableStance.push(impact);
  }
  const supported = new Set(lanes.supports.map(exactTargetKey));
  const conflicts = new Set(lanes.contradicts.map(exactTargetKey).filter(key => supported.has(key)));
  const review = activeImpacts.filter(impact => {
    const source = snapshot.sourceByKey.get(sourceKey(impact.source));
    return !source || impact.source_available === false || !source.fact_at ||
      source.warning_codes.some(code => /STALE|SUPERSEDED|REVISED|EXPIRED/.test(code)) ||
      (source.recorded_at && impact.confirmed_at && !withinCutoff(source.recorded_at, impact.confirmed_at));
  });
  const reviewed = new Set(review);
  for (const lane of Object.values(lanes)) {
    lane.sort((a, b) => Number(conflicts.has(exactTargetKey(b))) - Number(conflicts.has(exactTargetKey(a)))
      || Number(reviewed.has(b)) - Number(reviewed.has(a)));
  }
  const sourceCoverage = snapshot.coverage.sources;
  const impactCoverage = snapshot.coverage.impacts;

  return <section className={styles.root} aria-label="证据对比">
    <div className={styles.heading}><p className="card-kicker">比较工作台</p><h3>证据对比</h3></div>
    <p className={styles.scope}>对照支持或反驳投资假设的证据，查看哪些信息仍难以判断。展开来源详情可核对原文。</p>
    {[...conflicts].map(key => <p className={styles.warning} key={key}>同一版本的假设同时有支持和反驳依据 · {snapshot.targetByKey.get(key)?.statement ?? labels.get(key)}</p>)}
    {review.length > 0 && <p className={styles.warning}>有 {review.length} 条关联需复查来源、时效或修订记录。{review.slice(0, 3).map(item => snapshot.sourceByKey.get(sourceKey(item.source))?.title ?? "来源不可用").join("、")}</p>}
    <div className={styles.controls}><FormField label="按判断版本和假设筛选"><Select aria-label="按判断版本和假设筛选" value={targetFilter} onChange={(event) => setTargetFilter(event.target.value)}><option value="">全部判断版本和假设</option>{Array.from(labels, ([key, label]) => <option key={key} value={key}>{label}</option>)}</Select></FormField></div>
    {sourceCoverage === "UNAVAILABLE" ? <ErrorNote role="alert">来源信息暂缺。已保留关联和来源编号。</ErrorNote> : sourceCoverage === "PARTIAL" ? <p className={styles.warning} role="status">部分来源信息暂缺，已保留历史引用。</p> : null}
    {impactCoverage === "UNAVAILABLE" ? <ErrorNote role="alert">暂时无法读取证据关联，无法判断是否有记录。</ErrorNote> : impactCoverage === "PARTIAL" ? <p className={styles.warning} role="status">仅加载了部分关联，以下对比可能不完整。</p> : null}
    {impactCoverage === "UNAVAILABLE" ? null : activeImpacts.length === 0 ? <Empty>{targetFilter ? "当前筛选条件下没有有效的证据关联。" : "该研究标的暂无已确认且仍有效的证据关联。"}</Empty> : <><div className={styles.lanes}>{(["contradicts", "uncertain", "supports"] as Lane[]).map((lane) => <section className={styles.lane} key={lane} aria-label={`${LANE_LABELS[lane]}证据`}><div className={styles.laneHeader}><h4>{LANE_LABELS[lane]}</h4><Badge value={`${lanes[lane].length} 条关联`} /></div>{lanes[lane].length === 0 ? <p className={styles.empty}>该类暂无有效关联。</p> : <div className={styles.items}>{lanes[lane].map((impact) => <ImpactCard key={`${impact.impact_id}:${impact.version}`} subjectId={subjectId} index={snapshot} impact={impact} />)}</div>}</section>)}</div>{unavailableStance.length > 0 && <section className={styles.lane} aria-label="无立场证据"><div className={styles.laneHeader}><h4>立场不可用</h4><Badge value={`${unavailableStance.length} 未分类`} /></div><p className={styles.warning}>以下关联仍然有效，因立场不明，未计入上述三类。</p><div className={styles.items}>{unavailableStance.map((impact) => <ImpactCard key={`${impact.impact_id}:${impact.version}`} subjectId={subjectId} index={snapshot} impact={impact} />)}</div></section>}</>}
  </section>;
}

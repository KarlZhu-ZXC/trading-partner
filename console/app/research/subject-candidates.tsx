"use client";

import { Tag } from "../components/ui/controls";
import { useRef, useState } from "react";
import type { ReactNode } from "react";
import Link from "next/link";
import { ActionGroup, ActionButton, Badge, Card, DescriptionList, Disclosure, ErrorNote, Empty, QuickLink, displayJson, formatDate, shortId, Button, Input } from "../components/ui";
import { envelopeData, listOf } from "../lib/api";
import { OriginalNoteDisclosure } from "../components/original-note-reader";
import { asObject as asDict, textDash as text } from "../lib/coerce";
import { SavedEvidenceLocation } from "./evidence-source-locations";
import { historicalTime } from "../lib/historical-trade-plan";
import { type Dict, type MonitorAggregate, stringList } from "./research-library";

export function MonitorLinks({ monitorData, subjectId, loading }: { monitorData: Dict | null; subjectId: string; loading: boolean }) {
  const dashboard = envelopeData<Dict>(monitorData?.dashboard);
  const monitorItems = listOf<MonitorAggregate>(dashboard, "items");
  const linked = monitorItems.map((item) => item.monitor ?? item).filter((monitor) => text(monitor.subject_id, "") === subjectId);
  return (
    <Card className="research-related-card" kicker="MONITORING" title="Linked Monitors" description="Definitions bound to this Research Subject." action={<QuickLink className="text-link" href="/monitors">Open Monitor workspace</QuickLink>}>
      {loading ? <Empty>Reading Monitor links…</Empty> : linked.length === 0 ? <Empty>This Research Subject has no linked Monitors. Bind one by exact Research Subject ID in the Monitor workspace.</Empty> : <div className="research-monitor-links">{linked.map((monitor) => <Link href={`/monitors#monitor-${text(monitor.monitor_id)}`} className="research-monitor-link" key={text(monitor.monitor_id)}><div><strong>{text(monitor.name, "Unnamed Monitor")}</strong><small>{shortId(monitor.primary_instrument_id)} · {text(monitor.cadence)}</small></div><Badge value={text(monitor.status, "UNKNOWN")} /></Link>)}</div>}
    </Card>
  );
}

function ThesisSummary({ thesis, revision, assumptions, invalidations, action }: { thesis: Dict; revision?: Dict; assumptions: Dict[]; invalidations: Dict[]; action?: ReactNode }) {
  return (
    <article className="research-thesis-summary">
      <header><div><strong>{text(thesis.title, "Unnamed Thesis")}</strong><small className="mono">{text(thesis.thesis_id)}</small></div><div className="research-thesis-badges"><Badge value={text(thesis.status, "UNKNOWN").toUpperCase()} /><Tag>{text(thesis.role).toUpperCase()}</Tag>{action}</div></header>
      <div className="research-thesis-facts"><div><span>创建时间</span><strong>{formatDate(thesis.created_at)}</strong></div><div><span>状态</span><strong>{text(thesis.status).toUpperCase()}</strong></div><div><span>角色</span><strong>{text(thesis.role).toUpperCase()}</strong></div><div><span>评级</span><strong>{text(revision?.rating).toUpperCase()}</strong></div><div><span>信心水平</span><strong>{text(revision?.confidence_band).toUpperCase()}</strong></div><div><span>当前版本</span><strong>v{text(thesis.current_revision_no)}</strong><small>最新 v{text(revision?.revision_no)} · {formatDate(revision?.created_at)}</small></div></div>
      <section className="research-latest-revision"><header><div><span>最新版本</span><strong>判断内容与依据</strong></div><Badge value={`V${text(revision?.revision_no, text(thesis.current_revision_no))}`} /></header><p className="research-latest-statement">{text(revision?.statement, "当前版本暂无判断内容。")}</p>{revision && <div className="research-thesis-detail-grid"><div><span>判断依据</span><p>{text(revision.rationale)}</p></div><div><span>失效检查</span><p>{text(revision.invalidation_check_note)}</p></div></div>}</section>
      {(text(thesis.parent_thesis_id, "") || stringList(thesis.rival_thesis_ids).length > 0) && <div className="research-thesis-relations">{text(thesis.parent_thesis_id, "") && <span>上级判断 · <code>{shortId(thesis.parent_thesis_id)}</code></span>}{stringList(thesis.rival_thesis_ids).length > 0 && <span>竞争性判断 · {stringList(thesis.rival_thesis_ids).map((id) => <code key={id}>{shortId(id)}</code>)}</span>}</div>}
      <div className="research-inline-columns"><div><span>关键假设 · {assumptions.length}</span>{assumptions.length === 0 ? <small className="muted">None</small> : <ul>{assumptions.map((item) => <li key={text(item.assumption_id)}>{text(item.statement)}</li>)}</ul>}</div><div><span>失效条件 · {invalidations.length}</span>{invalidations.length === 0 ? <small className="muted">None</small> : <ul>{invalidations.map((item) => <li key={text(item.invalidation_id)}>{text(item.description)}</li>)}</ul>}</div></div>
    </article>
  );
}

export function ThesisRelationshipList({ theses, revisions, assumptions, invalidations, onEdit, onActivate, onReadRevision, canActivate, busy }: { theses: Dict[]; revisions: Map<string, Dict>; assumptions: Dict[]; invalidations: Dict[]; onEdit: (target?: Dict, createNew?: boolean) => void; onActivate: (target: Dict) => void; onReadRevision: (id: string) => void; canActivate: boolean; busy: boolean }) {
  const byId = new Map(theses.map((item) => [text(item.thesis_id), item]));
  const roots = theses.filter((item) => text(item.role) !== "sub" || !byId.has(text(item.parent_thesis_id, "")));
  const childrenByParent = new Map<string, Dict[]>();
  for (const item of theses.filter((candidate) => text(candidate.role) === "sub")) {
    const parentId = text(item.parent_thesis_id, "");
    childrenByParent.set(parentId, [...(childrenByParent.get(parentId) ?? []), item]);
  }
  const renderThesis = (thesis: Dict, depth: number): ReactNode => {
    const thesisId = text(thesis.thesis_id);
    const revision = revisions.get(thesisId);
    const revisionId = text(revision?.revision_id, "");
    return <div className={`research-thesis-node depth-${depth}`} key={thesisId}><ThesisSummary thesis={thesis} revision={revision} assumptions={assumptions.filter((item) => String(item.thesis_id) === thesisId)} invalidations={invalidations.filter((item) => String(item.thesis_id) === thesisId)} action={<ActionGroup className="research-thesis-actions" align="end">{revisionId && <Button onClick={() => onReadRevision(revisionId)}>读取已确认版本</Button>}<Button className="close-button" type="button" onClick={() => onEdit(thesis)}>起草新版本</Button>{text(thesis.status).toLowerCase() === "draft" && <Button variant="primary" disabled={!canActivate || busy} onClick={() => onActivate(thesis)}>提议启用判断</Button>}</ActionGroup>} />{(childrenByParent.get(thesisId) ?? []).map((child) => renderThesis(child, depth + 1))}</div>;
  };
  return <div className="research-thesis-list">{roots.map((thesis) => renderThesis(thesis, 0))}</div>;
}

const CANDIDATE_NARRATIVE_FIELDS = ["statement", "rationale", "invalidation_check_note", "summary", "notes", "thesis_hint", "selection_reason"];

function candidateFieldLabel(value: string): string {
  return value.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function candidateTitle(kind: string, payload: Dict): string {
  if (kind === "trade_plan") return `Trade Plan · ${shortId(payload.instrument_id)}`;
  if (kind === "thesis_revision") return `Thesis Revision · ${text(payload.title, "Untitled Thesis")}`;
  if (kind === "evidence_impact") return `Evidence Impact · ${text(payload.action, "proposal").toUpperCase()}`;
  if (kind === "open_question") return `Research Question · ${text(payload.action, "proposal").toUpperCase()}`;
  if (kind === "watchlist_item") return `Instrument · ${text(payload.display_name, shortId(payload.instrument_id))}`;
  if (kind === "subject_status_change" || kind === "case_status_change") return `Research Subject Status · ${text(payload.new_status, "UNKNOWN").toUpperCase()}`;
  return candidateFieldLabel(kind || "Candidate Proposal");
}

function CandidateCollection({ name, items }: { name: string; items: unknown[] }) {
  return <Disclosure className="research-candidate-collection" variant="compact" defaultOpen title={<>{candidateFieldLabel(name)} · {items.length}</>}><div>{items.map((item, index) => {
    const value = item && typeof item === "object" ? item as Dict : null;
    if (!value) return <article key={`${name}-${index}`}><strong>{text(item)}</strong></article>;
    const description = text(value.title, text(value.description, text(value.statement, text(value.source_id, text(value.condition_code, `${candidateFieldLabel(name)} ${index + 1}`)))));
    const condition = [value.metric_key, value.comparator, value.threshold].filter((entry) => entry !== null && entry !== undefined && entry !== "").map(String).join(" ");
    const context = [value.kind, value.source_id, value.monitor_id, value.rule_code, value.phase, value.mode, value.fact_type, value.instrument_id, value.observable, value.severity].filter((entry) => entry !== null && entry !== undefined && entry !== "").map(String).join(" · ");
    return <article key={`${name}-${index}`}><strong>{description}</strong>{context && <small>{context}</small>}{condition && <code>{condition}</code>}{value.basis ? <p><span>Basis</span>{text(value.basis)}</p> : null}{value.falsifiability ? <p><span>Falsifiability</span>{text(value.falsifiability)}</p> : null}</article>;
  })}</div></Disclosure>;
}

export function noteThesisProvenance(revision: string) {
  return `Thesis draft based on Observation revision ${revision}; user reviewed and proposed this candidate.`;
}

function CandidateReviewDetails({ candidate, payload, kind, context, instrumentId }: { candidate: Dict; payload: Dict; kind: string; context: Dict; instrumentId: string }) {
  const rationale = text(candidate.proposed_by_rationale, "");
  const noteRevision = kind === "thesis_revision" && candidate.proposed_by === "user"
    ? rationale.match(/external_note_revision_[0-9a-f-]{36}/u)?.[0] : null;
  const proposedAt = historicalTime(candidate.proposed_at);
  const collectionEntries = Object.entries(payload).filter(([, value]) => Array.isArray(value) && value.length > 0) as Array<[string, unknown[]]>;
  const scalarItems = Object.entries(payload)
    .filter(([key, value]) => key !== "kind" && !CANDIDATE_NARRATIVE_FIELDS.includes(key) && !Array.isArray(value) && (value === null || typeof value !== "object"))
    .map(([key, value]) => ({ label: candidateFieldLabel(key), value: value === null || value === "" ? "—" : typeof value === "boolean" ? (value ? "Yes" : "No") : String(value) }));
  const narratives = CANDIDATE_NARRATIVE_FIELDS.map((key) => [key, payload[key]] as const).filter(([, value]) => typeof value === "string" && value.trim());
  const impactSource = payload.source && typeof payload.source === "object" ? asDict(payload.source) : null;
  const targetContext = listOf<Dict>(context, "targets").find((target) => target.assumption_id === payload.assumption_id && target.thesis_revision_id === payload.thesis_revision_id);
  const sourceContext = listOf<Dict>(context, "sources").find((item) => {
    const source = asDict(item.source);
    return impactSource && source.kind === impactSource.kind && source.source_id === impactSource.source_id && (source.monitor_id ?? null) === (impactSource.monitor_id ?? null) && (source.rule_code ?? null) === (impactSource.rule_code ?? null);
  });
  const questionContext = listOf<Dict>(context, "questions").find((question) => question.question_id === payload.question_id);
  const evidenceImpactFacts = kind === "evidence_impact" ? [
    { label: "Action", value: text(payload.action, "UNKNOWN").toUpperCase() },
    { label: "Target Statement", value: text(targetContext?.statement, "See pinned target identifiers") },
    { label: "Source Title", value: text(sourceContext?.title, "Source metadata unavailable in current page") },
    { label: "Impact ID", value: text(payload.impact_id, "New impact") },
    { label: "Expected Version", value: payload.expected_version == null ? "New" : `v${String(payload.expected_version)}` },
    { label: "Thesis Revision", value: text(payload.thesis_revision_id) },
    { label: "Assumption", value: text(payload.assumption_id) },
    { label: "Stance", value: text(payload.stance, "uncertain").toUpperCase() },
    ...(impactSource ? [
      { label: "Source Kind", value: text(impactSource.kind) },
      { label: "Source ID", value: text(impactSource.source_id) },
      ...(impactSource.monitor_id ? [{ label: "Monitor ID", value: text(impactSource.monitor_id) }] : []),
      ...(impactSource.rule_code ? [{ label: "Rule Code", value: text(impactSource.rule_code) }] : []),
    ] : []),
  ] : [];
  return <section className="research-candidate-review" aria-label="Candidate Review Details">
    <DescriptionList columns={4} items={[
      { label: "Candidate ID", value: text(candidate.candidate_id) },
      { label: "Proposal Type", value: candidateFieldLabel(kind) },
      { label: "Proposed", value: formatDate(candidate.proposed_at) },
      { label: "Expires", value: formatDate(candidate.expires_at) },
      { label: "Proposed By", value: text(candidate.proposed_by, "unknown") },
      { label: "Confirmation Mode", value: text(candidate.confirmation_mode, "UNKNOWN").toUpperCase() },
      { label: "Subject", value: shortId(candidate.subject_id) },
      { label: "Thesis", value: shortId(candidate.thesis_id) },
    ]} />
    {kind === "open_question" && <p>{text(payload.text, text(questionContext?.text, "See exact question identifier"))}</p>}
    {evidenceImpactFacts.length > 0 && <DescriptionList columns={4} className="research-candidate-payload-facts" items={evidenceImpactFacts} />}
    {kind === "evidence_impact" && impactSource && payload.action !== "retract" && <SavedEvidenceLocation subjectId={text(candidate.subject_id, "")} source={{ kind: text(impactSource.kind, ""), source_id: text(impactSource.source_id, ""), monitor_id: typeof impactSource.monitor_id === "string" ? impactSource.monitor_id : null, rule_code: typeof impactSource.rule_code === "string" ? impactSource.rule_code : null }} locator={payload.source_locator} asOf={payload.source_reviewed_as_of} />}
    {rationale && <div className="research-candidate-rationale"><span>Why This Change Was Proposed</span><p>{rationale}</p></div>}
    {noteRevision && rationale === noteThesisProvenance(noteRevision) && instrumentId && proposedAt !== null &&
      <OriginalNoteDisclosure revision={noteRevision} scope={{ instrumentId, proposedAt }} />}
    {kind !== "evidence_impact" && scalarItems.length > 0 && <DescriptionList columns={4} className="research-candidate-payload-facts" items={scalarItems} />}
    {narratives.length > 0 && <div className="research-candidate-narratives">{narratives.map(([key, value]) => <section key={key}><span>{candidateFieldLabel(key)}</span><p>{String(value)}</p></section>)}</div>}
    {collectionEntries.map(([name, items]) => <CandidateCollection key={name} name={name} items={items} />)}
    <Disclosure className="research-candidate-raw" variant="code" title="Complete Proposal Payload"><pre>{displayJson(payload)}</pre></Disclosure>
  </section>;
}

export function PendingCandidate({ candidate, subjectStatus, onDecision, busy, checkingOutcome, context, instrumentId }: { candidate: Dict; context: Dict; subjectStatus: string; onDecision: (candidate: Dict, action: "confirm" | "reject" | "withdraw", reason?: string) => Promise<void>; busy: boolean; checkingOutcome: boolean; instrumentId: string }) {
  const [rejectionReason, setRejectionReason] = useState("");
  const [rejectionError, setRejectionError] = useState<string | null>(null);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const rejectionInputRef = useRef<HTMLInputElement>(null);
  const payload = candidate.payload && typeof candidate.payload === "object" ? candidate.payload as Dict : {};
  const kind = text(payload.kind, text(candidate.kind, "thesis_revision"));
  const isSubjectStatus = kind === "subject_status_change" || kind === "case_status_change";
  const isInstrumentCandidate = kind === "watchlist_item";
  const summary = isSubjectStatus
    ? `${subjectStatus.toUpperCase()} → ${text(payload.new_status, "UNKNOWN").toUpperCase()}`
    : isInstrumentCandidate
      ? payload.action === "create" ? `Add Instrument: ${text(payload.display_name)} · ${text(payload.instrument_id)}` : `Instrument Update: ${text(payload.new_status).toUpperCase()}${payload.selection_reason ? ` · ${text(payload.selection_reason)}` : ""}`
      : text(payload.statement, text(payload.title, candidateTitle(kind, payload)));
  async function submit(action: "confirm" | "reject" | "withdraw") {
    setDecisionError(null);
    if (action === "reject" && !rejectionReason.trim()) {
      setRejectionError("A rejection reason is required.");
      rejectionInputRef.current?.focus();
      return;
    }
    try {
      await onDecision(candidate, action, action === "reject" ? rejectionReason.trim() : undefined);
    } catch (cause) {
      setDecisionError(cause instanceof Error ? cause.message : "Candidate decision failed.");
    }
  }
  return <article id={`research-candidate-${text(candidate.candidate_id)}`} tabIndex={-1} className="research-candidate"><header><div><strong>{candidateTitle(kind, payload)}</strong><small>{text(candidate.candidate_id)} · proposed by {text(candidate.proposed_by, "unknown")}</small></div><Badge value={text(candidate.status, "PROPOSED").toUpperCase()} /></header><p>{summary}</p><CandidateReviewDetails candidate={candidate} payload={payload} kind={kind} context={context} instrumentId={instrumentId} /><ErrorNote role="alert">{decisionError}</ErrorNote><div className="research-candidate-decision"><section className="research-candidate-confirm"><div><strong>Approve This Exact Proposal</strong><small>{isInstrumentCandidate ? "Approval adds this Instrument directly to Instruments." : "Confirmation creates the next durable state or revision."}</small></div><ActionButton onClick={() => { void submit("confirm"); }} busy={busy} disabled={checkingOutcome}>{isInstrumentCandidate ? "Approve Instrument" : "Confirm Candidate"}</ActionButton></section><section className="research-candidate-decline"><label><span><b className="required-mark" aria-hidden="true">*</b>Reject with Rationale</span><Input ref={rejectionInputRef} required value={rejectionReason} onChange={(event) => { setRejectionReason(event.target.value); setRejectionError(null); }} placeholder="Explain why this proposal should not proceed" aria-label="Candidate Rejection Reason" /></label><ErrorNote role="alert">{rejectionError}</ErrorNote><div><ActionButton tone="warning" onClick={() => { void submit("reject"); }} busy={busy} disabled={checkingOutcome}>Reject Candidate</ActionButton><Button className="research-withdraw-button" type="button" disabled={busy || checkingOutcome} onClick={() => { void submit("withdraw"); }}>Withdraw Proposal</Button></div></section></div></article>;
}

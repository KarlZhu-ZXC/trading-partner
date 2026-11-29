"use client";

import { ASSOCIATION_REVIEW_EVENT, associationResultUrl, type AssociationIdentity } from "../lib/association-suggestions";
import { Tag } from "../components/ui/controls";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowDown, Plus, RefreshCw, Search } from "lucide-react";
import { ActionGroup,
  ActionButton,
  Badge,
  Card,
  ConfirmationDialog,
  DataBoundary,
  DescriptionList,
  Disclosure,
  ErrorNote,
  Empty,
  FormActions,
  FormField,
  HorizontalTabs,
  PageActionMenu,
  QuickLink,
  TextInputDialog,
  displayJson,
  formatDate,
  shortId,
  Button,
  Input,
  LinkButton,
  Select,
  SelectableRow,
  Textarea,
} from "../components/ui";
import { ConsoleShell } from "../components/console-shell";
import { envelopeData, getJson, listOf, postApi, useApi } from "../lib/api";
import { useAgentPageContext } from "../lib/agent-page-context";
import { notifyConsole } from "../lib/notifications";
import { observationResearchSeed, type ObservationResearchDraft, type ObservationResearchSeed } from "../lib/observation-research-draft";
import { clearNoteThesisDraft, rememberNoteThesisDraft, restoreNoteThesisDraft, type ThesisDraft } from "../lib/note-thesis-draft";
import { QuickReview } from "./quick-review";
import { ValuationLedger } from "./valuation-ledger";
import { JudgmentCalibration } from "./judgment-calibration";
import { chartResearchProvenance, readChartResearchContext, consumeChartResearchContext, type ChartResearchContext } from "../lib/chart-research-context";
import { ResearchContinuity } from "./research-continuity";
import { ResearchChanges } from "./research-changes";
import { ObservationResearchSource } from "./observation-research-source";
import { OriginalNoteDisclosure } from "../components/original-note-reader";
import { asObject as asDict, textDash as text } from "../lib/coerce";
import { EntityBrowser } from "../components/entity-browser";
import { EvidenceImpactPanel } from "./evidence-impact-panel";
import { SavedEvidenceLocation } from "./evidence-source-locations";
import { confirmResearchDraftDiscard, useResearchDraftGuard } from "../lib/research-draft-guard";
import { QuestionResearchPanel, type QuestionReference } from "./question-research-panel";
import { HistoricalThesisRevision } from "./historical-thesis-revision";
import { DecisionReplayPanel } from "./decision-replay-panel";
import { ProbabilityCalibration } from "./probability-calibration";
import { ResearchWriteRejected, useThesisProposal } from "./use-thesis-proposal";
import { historicalTime } from "../lib/historical-trade-plan";

type Dict = Record<string, unknown>;
type SubjectAggregate = { subject?: Dict; state?: Dict; summary?: { thesis_count: number | null; search_text: string; available: boolean } };

function isNoteDraftSubject(subject: Dict | undefined, instrumentId: string | null): boolean {
  return Boolean(instrumentId && subject?.primary_instrument_id === instrumentId
    && ["active", "draft"].includes(text(subject.status, "").toLowerCase()));
}
type MonitorAggregate = { monitor?: Dict; [key: string]: unknown };

const SUBJECT_STATUSES = ["draft", "active", "archived"];
const SUBJECT_TYPES = ["company", "theme", "macro", "catalyst", "portfolio_concern"];
const THESIS_ROLES = ["primary", "sub", "competitor", "bear"];
const THESIS_STATUSES = ["draft", "active", "strengthened", "weakened", "invalidated", "archived"];
const LIVE_THESIS_STATUSES = new Set(["active", "strengthened", "weakened"]);
const CONFIDENCE_BANDS = ["low", "medium", "high"];
const RATINGS = ["avoid", "watch", "speculative_buy", "buy", "sell", "hold"];

function optionLabel(value: string): string {
  return value.split("_").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
}
const INVALIDATION_SEVERITIES = ["soft", "hard"];
const ATTACHED_INSTRUMENT_STATUSES = new Set(["watching", "shortlisted", "selected"]);
const RESEARCH_MODULES = [
  { key: "overview", label: "Overview" },
  { key: "quick-review", label: "Quick Review" },
  { key: "instruments", label: "Instruments" },
  { key: "thesis", label: "Thesis" },
  { key: "evidence", label: "Evidence" },
  { key: "trade-plan", label: "Trade Plan" },
  { key: "valuation", label: "Valuation" },
  { key: "calibration", label: "Calibration" },
  { key: "history", label: "History" },
  { key: "monitors", label: "Monitors" },
] as const;
type ResearchModule = (typeof RESEARCH_MODULES)[number]["key"];
const RESEARCH_MODULE_KEYS = new Set<string>(RESEARCH_MODULES.map((module) => module.key));
const RESEARCH_PAGE_SIZE = {
  initial: 6,
  // The legacy observer measured the outer Research index. EntityBrowser sits
  // inside the 16px card padding and keeps the same effective breakpoints.
  getSize: (width: number) => { const outerWidth = width + 34; return outerWidth >= 900 ? 6 : outerWidth >= 720 ? 5 : outerWidth >= 560 ? 4 : outerWidth >= 420 ? 3 : outerWidth >= 300 ? 2 : 1; },
  target: "container" as const,
};

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function stateData(item: SubjectAggregate): Dict | null {
  return envelopeData<Dict>(item.state);
}

function stateError(state: Dict | undefined): string | null {
  if (!state || state.ok !== false) return null;
  const first = Array.isArray(state.errors) ? state.errors[0] as Dict | undefined : undefined;
  return first ? `${text(first.code, "RESEARCH_STATE_READ_FAILED")} · ${text(first.message, "Unable to read Thesis")}` : "Research state read failed; no error details returned.";
}

function latestRevisionByThesis(revisions: Dict[]): Map<string, Dict> {
  return new Map(revisions.map((revision) => [String(revision.thesis_id ?? ""), revision]));
}

function subjectSearchText(item: SubjectAggregate): string {
  if (item.summary) return item.summary.search_text.toLocaleLowerCase();
  const researchSubject = item.subject ?? {};
  const state = stateData(item) ?? {};
  const theses = listOf<Dict>(state, "theses");
  const revisions = listOf<Dict>(state, "latest_revisions");
  return [
    researchSubject.title,
    researchSubject.summary,
    researchSubject.primary_instrument_id,
    ...stringList(researchSubject.topic_tags),
    ...theses.flatMap((thesis) => [thesis.title, thesis.role, thesis.status]),
    ...revisions.flatMap((revision) => [revision.statement, revision.rating, revision.confidence_band]),
  ].map(String).join(" ").toLocaleLowerCase();
}

function idempotencyKey(prefix: string): string {
  return `console-${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function resultEnvelope(response: Dict): Dict {
  const result = response.result;
  return result && typeof result === "object" ? result as Dict : response;
}

function assertEnvelopeSuccess(response: Dict): Dict {
  const envelope = resultEnvelope(response);
  if (envelope.ok === false) {
    const first = Array.isArray(envelope.errors) ? envelope.errors[0] as Dict | undefined : undefined;
    const code = text(first?.code, "WRITE_FAILED");
    const message = `${code} · ${text(first?.message, "Local write failed")}`;
    if (["INPUT_VALIDATION_ERROR", "RESEARCH_STATE_CONFLICT", "INVESTMENT_CASE_NOT_FOUND", "THESIS_NOT_FOUND"].includes(code)) {
      throw new ResearchWriteRejected(message);
    }
    throw new Error(message);
  }
  return envelope;
}

type SubjectDraft = {
  subjectType: string;
  title: string;
  summary: string;
  instrument: string;
  tags: string;
  linkedSubjectIds: string;
};

const EMPTY_SUBJECT_DRAFT: SubjectDraft = {
  subjectType: "company",
  title: "",
  summary: "",
  instrument: "",
  tags: "",
  linkedSubjectIds: "",
};

function subjectDraftFrom(researchSubject: Dict): SubjectDraft {
  return {
    subjectType: text(researchSubject.subject_type, "company"),
    title: text(researchSubject.title, ""),
    summary: text(researchSubject.summary, ""),
    instrument: text(researchSubject.primary_instrument_id, ""),
    tags: stringList(researchSubject.topic_tags).join(", "),
    linkedSubjectIds: stringList(researchSubject.linked_subject_ids).join(", "),
  };
}

function splitList(value: string): string[] {
  return value.split(/[\n,，]/).map((item) => item.trim()).filter(Boolean);
}

function Field(props: { label: string; children: ReactNode; className?: string; required?: boolean }) {
  return <FormField {...props} className={`research-field ${props.className ?? ""}`} />;
}

type InstrumentSuggestion = { instrument_id: string; symbol: string; name: string; market: string; asset_type: string; exchange?: string };
const CANDIDATE_MARKETS = ["US", "A_SHARE", "KR", "CME", "OTC"];

function instrumentMarket(instrumentId: unknown): string {
  const market = String(instrumentId ?? "").split(":")[1];
  return CANDIDATE_MARKETS.includes(market) ? market : "US";
}

function instrumentSuggestions(envelope: Dict): InstrumentSuggestion[] {
  const data = envelope.data && typeof envelope.data === "object" ? envelope.data as Dict : null;
  const instrument = data?.instrument && typeof data.instrument === "object" ? data.instrument as Dict : null;
  const candidates = Array.isArray(data?.candidates) ? data.candidates : [];
  const firstError = Array.isArray(envelope.errors) ? envelope.errors[0] as Dict | undefined : undefined;
  const details = firstError?.details && typeof firstError.details === "object" ? firstError.details as Dict : null;
  const previews = Array.isArray(details?.candidates_preview) ? details.candidates_preview : [];
  const source = instrument ? [instrument, ...candidates, ...previews] : [...candidates, ...previews];
  const unique = new Map<string, InstrumentSuggestion>();
  source.forEach((item) => {
    if (!item || typeof item !== "object") return;
    const value = item as Dict;
    const instrumentId = text(value.instrument_id);
    if (!instrumentId) return;
    unique.set(instrumentId, { instrument_id: instrumentId, symbol: text(value.symbol), name: text(value.name, text(value.symbol, instrumentId)), market: text(value.market), asset_type: text(value.asset_type), exchange: text(value.exchange) });
  });
  return [...unique.values()].slice(0, 10);
}

function SubjectEditor({
  draft,
  editing,
  busy,
  error,
  onChange,
  onCancel,
  onSave,
}: {
  draft: SubjectDraft;
  editing: boolean;
  busy: boolean;
  error?: string | null;
  onChange: (next: SubjectDraft) => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  const primaryInstrumentRequired = draft.subjectType === "company" || draft.subjectType === "catalyst";
  return (
    <Card className="research-editor-card" kicker={editing ? "SUBJECT METADATA · AUDITED UPDATE" : "RESEARCH SUBJECT"} title={editing ? "Edit Research Subject Metadata" : "Create Research Subject"}>
      <p className="card-note">{editing ? "Title, summary, tags, and links are editable metadata. Research Subject Type and Primary Instrument define the durable identity and cannot change after creation." : "Create the durable research identity. Later metadata writes leave an auditable confirmation record and do not modify Thesis revisions or positions."}</p>
      <div className="research-form-grid">
        <Field label="Research Subject Type" required={!editing} className={editing ? "research-field-immutable" : ""}><Select value={draft.subjectType} required={!editing} disabled={editing} onChange={(event) => onChange({ ...draft, subjectType: event.target.value })}>{SUBJECT_TYPES.map((value) => <option key={value} value={value}>{optionLabel(value)}</option>)}</Select></Field>
        <Field label="Primary Instrument ID" required={!editing && primaryInstrumentRequired} className={editing ? "research-field-immutable" : ""}><Input value={draft.instrument} required={!editing && primaryInstrumentRequired} disabled={editing} onChange={(event) => onChange({ ...draft, instrument: event.target.value })} placeholder={draft.subjectType === "theme" ? "Leave blank" : "equity:US:NVDA"} /></Field>
        <Field label="Title" className="research-field-wide" required><Input value={draft.title} required onChange={(event) => onChange({ ...draft, title: event.target.value })} placeholder="e.g. NVDA AI infrastructure tracking" /></Field>
        <Field label="Summary" className="research-field-wide" required><Textarea value={draft.summary} required onChange={(event) => onChange({ ...draft, summary: event.target.value })} rows={5} placeholder="Record the long-term question, scope, and boundaries for this Research Subject." /></Field>
        <Field label="Topic Tags"><Input value={draft.tags} onChange={(event) => onChange({ ...draft, tags: event.target.value })} placeholder="ai, valuation, catalyst" /></Field>
        <Field label="Linked Research Subject IDs"><Textarea value={draft.linkedSubjectIds} onChange={(event) => onChange({ ...draft, linkedSubjectIds: event.target.value })} rows={2} placeholder="One case_<uuid7> per line" /></Field>
      </div>
      <ErrorNote role="alert">{error}</ErrorNote>
      <FormActions className="research-form-actions"><Button className="close-button" type="button" onClick={onCancel}>Cancel</Button>
<ActionButton onClick={onSave} busy={busy} primary>{editing ? "Save Research Subject" : "Create Research Subject"}</ActionButton></FormActions>
    </Card>
  );
}

const EMPTY_THESIS_DRAFT: ThesisDraft = {
  title: "",
  statement: "",
  rationale: "",
  confidenceBand: "medium",
  rating: "watch",
  invalidationCheckNote: "",
  thesisRole: "primary",
  thesisStatus: "draft",
  parentThesisId: "",
  rivalThesisIds: [],
  baseRevisionNo: null,
  assumptions: [],
  invalidations: [],
};

function thesisDraftFrom(thesis: Dict | undefined, revision: Dict | undefined, revisionAssumptions: Dict[] = [], revisionInvalidations: Dict[] = []): ThesisDraft {
  return {
    title: text(revision?.title, text(thesis?.title, "")),
    statement: text(revision?.statement, ""),
    rationale: text(revision?.rationale, ""),
    confidenceBand: text(revision?.confidence_band, "medium"),
    rating: text(revision?.rating, "watch"),
    invalidationCheckNote: text(revision?.invalidation_check_note, ""),
    thesisRole: text(revision?.thesis_role, text(thesis?.role, "primary")),
    thesisStatus: text(revision?.thesis_status, text(thesis?.status, "active")),
    parentThesisId: text(thesis?.parent_thesis_id, ""),
    rivalThesisIds: stringList(thesis?.rival_thesis_ids),
    baseRevisionNo: typeof revision?.revision_no === "number" ? revision.revision_no : null,
    assumptions: revisionAssumptions.map((item) => ({
      statement: text(item.statement, ""),
      basis: text(item.basis, ""),
      falsifiability: text(item.falsifiability, ""),
    })),
    invalidations: revisionInvalidations.map((item) => ({
      description: text(item.description, ""),
      observable: text(item.observable, ""),
      severity: text(item.severity, "soft"),
    })),
  };
}

function thesisDraftFromObservation(seed: ObservationResearchSeed): ThesisDraft {
  return {
    ...EMPTY_THESIS_DRAFT,
    title: seed.thesis.title,
    statement: seed.thesis.statement,
    rationale: seed.thesis.rationale,
    invalidationCheckNote: seed.thesis.invalidationCheckNote,
    thesisStatus: "draft",
  };
}

function ThesisEditor({
  draft,
  thesisId,
  sourceNote,
  availableTheses,
  statusExplicit,
  subjectStatus,
  showRoleNextToStatus,
  busy,
  saveDisabled,
  error,
  onChange,
  onStatusExplicitChange,
  onCancel,
  onSave,
}: {
  draft: ThesisDraft;
  thesisId: string | null;
  sourceNote: { revision: string; instrumentId: string } | null;
  availableTheses: Dict[];
  statusExplicit: boolean;
  subjectStatus: string;
  showRoleNextToStatus: boolean;
  busy: boolean;
  saveDisabled: boolean;
  error?: string | null;
  onChange: (next: ThesisDraft) => void;
  onStatusExplicitChange: (next: boolean) => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  const relationshipTargets = availableTheses.filter((item) => text(item.thesis_id) !== thesisId);
  const primaryTargets = relationshipTargets.filter((item) => text(item.role) === "primary");
  const roleFields = <>
    <Field label="Thesis Role" required><Select value={draft.thesisRole} required onChange={(event) => onChange({ ...draft, thesisRole: event.target.value, parentThesisId: event.target.value === "sub" ? draft.parentThesisId : "" })}>{THESIS_ROLES.map((value) => <option key={value} value={value}>{optionLabel(value)}</option>)}</Select></Field>
    {draft.thesisRole === "sub" && <Field label="Parent PRIMARY Thesis" required><Select value={draft.parentThesisId} required onChange={(event) => onChange({ ...draft, parentThesisId: event.target.value, rivalThesisIds: draft.rivalThesisIds.filter((id) => id !== event.target.value) })}><option value="">Select a Parent Thesis</option>{primaryTargets.map((item) => <option key={text(item.thesis_id)} value={text(item.thesis_id)}>{text(item.title, "Unnamed PRIMARY")} · {text(item.status)}</option>)}</Select></Field>}
  </>;
  function updateAssumption(index: number, key: keyof ThesisDraft["assumptions"][number], value: string) {
    const assumptions = draft.assumptions.map((item, itemIndex) => itemIndex === index ? { ...item, [key]: value } : item);
    onChange({ ...draft, assumptions });
  }
  function updateInvalidation(index: number, key: keyof ThesisDraft["invalidations"][number], value: string) {
    const invalidations = draft.invalidations.map((item, itemIndex) => itemIndex === index ? { ...item, [key]: value } : item);
    onChange({ ...draft, invalidations });
  }
  return (
    <section className="research-thesis-editor" aria-label={thesisId ? "Edit Thesis Revision" : "Create Thesis"}>
      <div className="research-thesis-editor-heading"><div><p className="card-kicker">{thesisId ? "THESIS REVISION · APPEND ONLY" : "THESIS · CANDIDATE"}</p><h3>{thesisId ? "Edit Thesis · Propose New Revision" : "Create New Thesis"}</h3></div><Badge value={draft.thesisStatus.toUpperCase()} /></div>
      <p className="card-note">Choose the intended status, then propose and confirm the exact Candidate.</p>
      {sourceNote && <OriginalNoteDisclosure key={sourceNote.revision} revision={sourceNote.revision} scope={sourceNote} />}
      {draft.baseRevisionNo !== null && <p className="card-note">Based on Thesis v{draft.baseRevisionNo}</p>}
      <fieldset className="research-thesis-fields" disabled={busy}>
      <div className="research-form-grid">
        <Field label="Title" className="research-field-wide" required><Input value={draft.title} required onChange={(event) => onChange({ ...draft, title: event.target.value })} /></Field>
        <Field label="Statement" className="research-field-wide" required><Textarea value={draft.statement} required onChange={(event) => onChange({ ...draft, statement: event.target.value })} rows={5} /></Field>
        <Field label="Rationale" className="research-field-wide" required><Textarea value={draft.rationale} required onChange={(event) => onChange({ ...draft, rationale: event.target.value })} rows={5} /></Field>
        <Field label="Invalidation Check Note" className="research-field-wide" required><Textarea value={draft.invalidationCheckNote} required onChange={(event) => onChange({ ...draft, invalidationCheckNote: event.target.value })} rows={4} /></Field>
        <div className="research-status-control">
          {thesisId && <label className="research-status-toggle"><Input type="checkbox" checked={statusExplicit} onChange={(event) => onStatusExplicitChange(event.target.checked)} />Also Update Status</label>}
          <Field label="Candidate Status" required={!thesisId || statusExplicit}>
            <Select value={draft.thesisStatus} required={!thesisId || statusExplicit} disabled={Boolean(thesisId) && !statusExplicit} onChange={(event) => onChange({ ...draft, thesisStatus: event.target.value })}>
              {THESIS_STATUSES.map((value) => <option key={value} value={value}>{optionLabel(value)}</option>)}
            </Select>
          </Field>
        </div>
        {showRoleNextToStatus && <>
          {draft.thesisRole === "primary" && <p className="research-state-warning research-field-wide" role="status">This Research Subject already has a live Primary Thesis. Choose another role to proceed.</p>}
          {roleFields}
        </>}
      </div>
      {subjectStatus === "draft" && ["active", "strengthened", "weakened"].includes(draft.thesisStatus) && (!thesisId || statusExplicit) && <div className="research-state-warning" role="status">A Draft Research Subject cannot confirm a live Thesis. Submit and confirm a Research Subject activation candidate first, or keep Thesis status at DRAFT.</div>}
      <Disclosure title="Thesis Relationships, Confidence and Rating" defaultOpen={Boolean(thesisId)}>
        <div className="research-form-grid">
        {!showRoleNextToStatus && roleFields}
        <Field label="Rival Theses" className="research-field-wide"><div className="research-thesis-relation-options">{relationshipTargets.length === 0 ? <span className="muted">No other Theses available.</span> : relationshipTargets.map((item) => { const id = text(item.thesis_id); const disabled = id === draft.parentThesisId; return <label key={id}><Input type="checkbox" checked={draft.rivalThesisIds.includes(id)} disabled={disabled} onChange={(event) => onChange({ ...draft, rivalThesisIds: event.target.checked ? [...draft.rivalThesisIds, id] : draft.rivalThesisIds.filter((value) => value !== id) })} /><span>{text(item.title, "Unnamed Thesis")} · {text(item.role).toUpperCase()} · {text(item.status)}</span></label>; })}</div><small>Use this to declare competing explanations or contrary judgments; a parent Thesis cannot also be marked as a rival.</small></Field>
        <Field label="Confidence" required><Select value={draft.confidenceBand} required onChange={(event) => onChange({ ...draft, confidenceBand: event.target.value })}>{CONFIDENCE_BANDS.map((value) => <option key={value} value={value}>{optionLabel(value)}</option>)}</Select></Field>
        <Field label="Rating" required><Select value={draft.rating} required onChange={(event) => onChange({ ...draft, rating: event.target.value })}>{RATINGS.map((value) => <option key={value} value={value}>{optionLabel(value)}</option>)}</Select></Field>
        </div>
      </Disclosure>
      <div className="research-array-editor">
        <div className="research-array-heading"><div><p className="card-kicker">THESIS PREMISES</p><h3>Assumptions</h3></div><Button className="close-button" type="button" onClick={() => onChange({ ...draft, assumptions: [...draft.assumptions, { statement: "", basis: "", falsifiability: "" }] })}>Add Assumption</Button></div>
        {draft.assumptions.length === 0 ? <p className="muted">No assumptions yet; add at least one if this judgment should be challenged over time.</p> : draft.assumptions.map((item, index) => <div className="research-array-row" key={`assumption-${index}`}><Field label="Statement"><Textarea rows={3} value={item.statement} onChange={(event) => updateAssumption(index, "statement", event.target.value)} /></Field><Field label="Basis"><Textarea rows={3} value={item.basis} onChange={(event) => updateAssumption(index, "basis", event.target.value)} /></Field><Field label="Falsifiability"><Textarea rows={3} value={item.falsifiability} onChange={(event) => updateAssumption(index, "falsifiability", event.target.value)} /></Field><Button className="close-button" type="button" onClick={() => onChange({ ...draft, assumptions: draft.assumptions.filter((_, itemIndex) => itemIndex !== index) })}>Remove</Button></div>)}
      </div>
      <div className="research-array-editor">
        <div className="research-array-heading"><div><p className="card-kicker">FALSIFIABILITY</p><h3>Invalidation Conditions</h3></div><Button className="close-button" type="button" onClick={() => onChange({ ...draft, invalidations: [...draft.invalidations, { description: "", observable: "", severity: "soft" }] })}>Add Condition</Button></div>
        {draft.invalidations.length === 0 ? <p className="muted">No invalidation conditions yet.</p> : draft.invalidations.map((item, index) => <div className="research-array-row" key={`invalidation-${index}`}><Field label="Description"><Textarea rows={3} value={item.description} onChange={(event) => updateInvalidation(index, "description", event.target.value)} /></Field><Field label="Observable"><Textarea rows={3} value={item.observable} onChange={(event) => updateInvalidation(index, "observable", event.target.value)} /></Field><Field label="Severity"><Select value={item.severity} onChange={(event) => updateInvalidation(index, "severity", event.target.value)}>{INVALIDATION_SEVERITIES.map((value) => <option key={value} value={value}>{value}</option>)}</Select></Field><Button className="close-button" type="button" onClick={() => onChange({ ...draft, invalidations: draft.invalidations.filter((_, itemIndex) => itemIndex !== index) })}>Remove</Button></div>)}
      </div>
      </fieldset>
      <ErrorNote role="alert">{error}</ErrorNote>
      <FormActions className="research-form-actions"><Button className="close-button" type="button" disabled={busy} onClick={onCancel}>Cancel</Button>
<ActionButton onClick={onSave} disabled={busy || saveDisabled} primary>Propose Candidate</ActionButton></FormActions>
    </section>
  );
}

function MonitorLinks({ monitorData, subjectId, loading }: { monitorData: Dict | null; subjectId: string; loading: boolean }) {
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
      <div className="research-thesis-facts"><div><span>Created</span><strong>{formatDate(thesis.created_at)}</strong></div><div><span>Status</span><strong>{text(thesis.status).toUpperCase()}</strong></div><div><span>Role</span><strong>{text(thesis.role).toUpperCase()}</strong></div><div><span>Rating</span><strong>{text(revision?.rating).toUpperCase()}</strong></div><div><span>Confidence</span><strong>{text(revision?.confidence_band).toUpperCase()}</strong></div><div><span>Current Revision</span><strong>v{text(thesis.current_revision_no)}</strong><small>latest v{text(revision?.revision_no)} · {formatDate(revision?.created_at)}</small></div></div>
      <section className="research-latest-revision"><header><div><span>LATEST REVISION</span><strong>Statement & Supporting Judgment</strong></div><Badge value={`V${text(revision?.revision_no, text(thesis.current_revision_no))}`} /></header><p className="research-latest-statement">{text(revision?.statement, "No latest revision statement.")}</p>{revision && <div className="research-thesis-detail-grid"><div><span>Rationale</span><p>{text(revision.rationale)}</p></div><div><span>Invalidation Check</span><p>{text(revision.invalidation_check_note)}</p></div></div>}</section>
      {(text(thesis.parent_thesis_id, "") || stringList(thesis.rival_thesis_ids).length > 0) && <div className="research-thesis-relations">{text(thesis.parent_thesis_id, "") && <span>Parent Thesis · <code>{shortId(thesis.parent_thesis_id)}</code></span>}{stringList(thesis.rival_thesis_ids).length > 0 && <span>Rivals · {stringList(thesis.rival_thesis_ids).map((id) => <code key={id}>{shortId(id)}</code>)}</span>}</div>}
      <div className="research-inline-columns"><div><span>Assumptions · {assumptions.length}</span>{assumptions.length === 0 ? <small className="muted">None</small> : <ul>{assumptions.map((item) => <li key={text(item.assumption_id)}>{text(item.statement)}</li>)}</ul>}</div><div><span>Invalidation Conditions · {invalidations.length}</span>{invalidations.length === 0 ? <small className="muted">None</small> : <ul>{invalidations.map((item) => <li key={text(item.invalidation_id)}>{text(item.description)}</li>)}</ul>}</div></div>
    </article>
  );
}

function ThesisRelationshipList({ theses, revisions, assumptions, invalidations, onEdit, onActivate, onReadRevision, canActivate, busy }: { theses: Dict[]; revisions: Map<string, Dict>; assumptions: Dict[]; invalidations: Dict[]; onEdit: (target?: Dict, createNew?: boolean) => void; onActivate: (target: Dict) => void; onReadRevision: (id: string) => void; canActivate: boolean; busy: boolean }) {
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
    return <div className={`research-thesis-node depth-${depth}`} key={thesisId}><ThesisSummary thesis={thesis} revision={revision} assumptions={assumptions.filter((item) => String(item.thesis_id) === thesisId)} invalidations={invalidations.filter((item) => String(item.thesis_id) === thesisId)} action={<ActionGroup className="research-thesis-actions" align="end">{revisionId && <Button onClick={() => onReadRevision(revisionId)}>Read Confirmed Revision</Button>}<Button className="close-button" type="button" onClick={() => onEdit(thesis)}>Edit Thesis · New Revision</Button>{text(thesis.status).toLowerCase() === "draft" && <Button variant="primary" disabled={!canActivate || busy} onClick={() => onActivate(thesis)}>Activate Thesis</Button>}</ActionGroup>} />{(childrenByParent.get(thesisId) ?? []).map((child) => renderThesis(child, depth + 1))}</div>;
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

function noteThesisProvenance(revision: string) {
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

function PendingCandidate({ candidate, subjectStatus, onDecision, busy, checkingOutcome, context, instrumentId }: { candidate: Dict; context: Dict; subjectStatus: string; onDecision: (candidate: Dict, action: "confirm" | "reject" | "withdraw", reason?: string) => Promise<void>; busy: boolean; checkingOutcome: boolean; instrumentId: string }) {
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

function ResearchSubjectDetail({
  item,
  monitorData,
  monitorLoading,
  onSelectSubject,
  onRefresh,
  onWrite,
  busy,
  observationSeed,
  autoOpenSeedThesis,
  onSeedThesisOpened,
  onNoteThesisEditingChange,
  subjectReadError,
  noteReadBlocked,
}: {
  item: SubjectAggregate;
  monitorData: Dict | null;
  monitorLoading: boolean;
  onSelectSubject: (subjectId: string) => void;
  onRefresh: () => void;
  onWrite: (toolName: string, request: Dict, confirmation?: string) => Promise<Dict>;
  busy: boolean;
  observationSeed: ObservationResearchSeed | null;
  autoOpenSeedThesis: boolean;
  onSeedThesisOpened: () => void;
  onNoteThesisEditingChange: (subjectId: string | null) => void;
  subjectReadError: string | null;
  noteReadBlocked: boolean;
}) {
  const researchSubject = item.subject ?? {};
  const state = stateData(item) ?? {};
  const failure = stateError(item.state);
  const theses = listOf<Dict>(state, "theses");
  const revisions = latestRevisionByThesis(listOf<Dict>(state, "latest_revisions"));
  const assumptions = listOf<Dict>(state, "assumptions");
  const invalidations = listOf<Dict>(state, "invalidations");
  const openQuestions = listOf<Dict>(state, "open_questions");
  const unresolvedQuestionCount = openQuestions.filter((q) => text(q.status).toUpperCase() === "OPEN").length;
  const instrumentCandidates = listOf<Dict>(state, "watchlist_items").filter((candidate) => ATTACHED_INSTRUMENT_STATUSES.has(text(candidate.status, "")));
  const primaryInstrumentId = text(researchSubject.primary_instrument_id, "");
  const sourceMatches = Boolean(observationSeed?.source.instrument_id && primaryInstrumentId === observationSeed.source.instrument_id);
  const canDraftFromNote = sourceMatches && (observationSeed?.ready || observationSeed?.source.coverage === "FULL");
  const additionalInstrumentCandidates = instrumentCandidates.filter((candidate) => text(candidate.instrument_id, "") !== primaryInstrumentId);
  const instrumentInventory = [
    ...(primaryInstrumentId ? [{ instrumentId: primaryInstrumentId, displayName: shortId(primaryInstrumentId), status: "PRIMARY" }] : []),
    ...additionalInstrumentCandidates
      .map((candidate) => ({ instrumentId: text(candidate.instrument_id, `${text(candidate.market)}:${text(candidate.symbol)}`), displayName: text(candidate.display_name, shortId(candidate.instrument_id)), status: "INSTRUMENT" })),
  ];
  const pendingCandidates = listOf<Dict>(state, "pending_candidates").filter((candidate) => (
    candidate._truncated !== true
    && typeof candidate.candidate_id === "string"
    && candidate.candidate_id.length > 0
  ));
  const liveTheses = theses.filter((thesis) => ["active", "strengthened", "weakened"].includes(text(thesis.status, "").toLowerCase()));
  const continuitySignals = [
    ...(String(researchSubject.status).toLowerCase() === "draft"
      ? [{ key: "draft-lifecycle", severity: "ACTION", title: "Research is not tracking yet", detail: "Start Tracking before making a Thesis or Trade Plan live. Draft research and Decisions remain available." }]
      : []),
    ...(String(researchSubject.status).toLowerCase() === "active" && liveTheses.length === 0
      ? [{ key: "live-thesis", severity: "ACTION", title: "No live Thesis", detail: "Tracking is active, but no current falsifiable judgment is live." }]
      : []),
    ...(liveTheses.length > 0 && assumptions.length === 0
      ? [{ key: "assumptions", severity: "GAP", title: "Assumptions are not explicit", detail: "Record the premises that must remain true for the live Thesis." }]
      : []),
    ...(liveTheses.length > 0 && invalidations.length === 0
      ? [{ key: "invalidations", severity: "GAP", title: "Invalidation is not explicit", detail: "Add a falsifiable condition that would retire or weaken the judgment." }]
      : []),
    ...(unresolvedQuestionCount > 0
      ? [{ key: "questions", severity: "OPEN", title: `${unresolvedQuestionCount} open question${unresolvedQuestionCount === 1 ? "" : "s"}`, detail: "Resolve these with new evidence before increasing conviction." }]
      : []),
    ...(pendingCandidates.length > 0
      ? [{ key: "candidates", severity: "REVIEW", title: `${pendingCandidates.length} candidate${pendingCandidates.length === 1 ? "" : "s"} awaiting review`, detail: "Confirm, reject, or withdraw each exact proposal." }]
      : []),
  ];
  const [subjectEditor, setSubjectEditor] = useState(false);
  const [subjectDraft, setSubjectDraft] = useState(() => subjectDraftFrom(researchSubject));
  const [thesisEditor, setThesisEditor] = useState(false);
  const [thesisId, setThesisId] = useState<string | null>(null);
  const [thesisDraft, setThesisDraft] = useState<ThesisDraft>(EMPTY_THESIS_DRAFT);
  const [thesisBaseline, setThesisBaseline] = useState<{ draft: ThesisDraft; statusExplicit: boolean } | null>(null);
  const [thesisStorageFailed, setThesisStorageFailed] = useState(false);
  const [discardThesisOpen, setDiscardThesisOpen] = useState(false);
  const latestThesisRevision = thesisId ? revisions.get(thesisId)?.revision_no : null;
  const thesisBaseError = !thesisId ? null
    : thesisDraft.baseRevisionNo === null || typeof latestThesisRevision !== "number"
      ? "The saved base revision is unavailable. Reopen the Thesis after it loads."
      : thesisDraft.baseRevisionNo !== latestThesisRevision
        ? `Thesis v${latestThesisRevision} is now current. Review it before starting another revision. Your draft is still here.`
        : null;
  const [thesisStatusExplicit, setThesisStatusExplicit] = useState(false);
  const thesisDirty = thesisEditor && (
    !thesisBaseline
    || thesisBaseline.statusExplicit !== thesisStatusExplicit
    || JSON.stringify(thesisBaseline.draft) !== JSON.stringify(thesisDraft)
  );
  const reviewAfterSubmit = useRef<string | undefined>(undefined);
  const proposal = useThesisProposal(text(researchSubject.subject_id),
    (request) => onWrite("research_judgment_propose", request, "research_judgment_propose"),
    (candidateId) => { reviewAfterSubmit.current = candidateId; closeThesisEditor(); onRefresh(); },
  );
  const savedCandidateId = proposal.saved?.status === "proposed" && pendingCandidates.some(
    candidate => candidate.candidate_id === proposal.saved?.candidate_id,
  ) ? proposal.saved.candidate_id : null;
  const savedRevisionId = proposal.saved?.revision_id;
  useEffect(() => {
    if (!savedCandidateId || reviewAfterSubmit.current !== savedCandidateId) return;
    reviewAfterSubmit.current = undefined;
    goToSection(`research-candidate-${savedCandidateId}`);
  }, [savedCandidateId]);
  useResearchDraftGuard(thesisDirty || (thesisEditor && proposal.pending), proposal.pending
    ? "The Thesis proposal outcome is unconfirmed. Check the original proposal receipt when you return. Leave?"
    : "Leave and discard your unsaved Thesis changes?");
  const [candidateMarket, setCandidateMarket] = useState(() => instrumentMarket(researchSubject.primary_instrument_id));
  const [candidateInstrumentQuery, setCandidateInstrumentQuery] = useState("");
  const [candidateInstrumentId, setCandidateInstrumentId] = useState("");
  const [candidateDisplayName, setCandidateDisplayName] = useState("");
  const [candidateThesisHint, setCandidateThesisHint] = useState("");
  const [candidateSuggestions, setCandidateSuggestions] = useState<InstrumentSuggestion[]>([]);
  const [candidateSuggestionsOpen, setCandidateSuggestionsOpen] = useState(false);
  const [candidateResolving, setCandidateResolving] = useState(false);
  const [candidateResolveMessage, setCandidateResolveMessage] = useState<string | null>(null);
  const [candidateProposalError, setCandidateProposalError] = useState<string | null>(null);
  const [candidateProposalSuccess, setCandidateProposalSuccess] = useState<string | null>(null);
  const [quickAdjustment, setQuickAdjustment] = useState(false);
  const [quickDraftError, setQuickDraftError] = useState<string | null>(null);
  const [activeModule, setActiveModule] = useState<ResearchModule>("overview");
  const needsEvidenceLinks = activeModule === "evidence" || activeModule === "thesis"
    || (activeModule === "overview" && pendingCandidates.some(candidate => candidate.kind === "evidence_impact"));
  const [evidenceLinksRequested, setEvidenceLinksRequested] = useState(false);
  useEffect(() => {
    if (needsEvidenceLinks) setEvidenceLinksRequested(true);
  }, [needsEvidenceLinks]);
  const evidenceLinksRequest = useApi<Dict>(
    `/api/research/${encodeURIComponent(text(researchSubject.subject_id))}/evidence-links`,
    { enabled: needsEvidenceLinks || evidenceLinksRequested },
  );
  const linksScopeMatches = evidenceLinksRequest.data != null
    && asDict(evidenceLinksRequest.data.data).subject_id === researchSubject.subject_id;
  const evidenceLinksRead = {
    ...evidenceLinksRequest,
    data: linksScopeMatches ? evidenceLinksRequest.data : null,
    error: evidenceLinksRequest.error ?? (evidenceLinksRequest.data && !linksScopeMatches && !evidenceLinksRequest.loading ? "Source choices do not match the selected Research Subject." : null),
  };
  const [reviewLink, setReviewLink] = useState<{
    question?: QuestionReference; decisionId?: string; revisionId?: string;
  }>({});
  const [retainCalibration, setRetainCalibration] = useState(false);
  useEffect(() => {
    const receive = (event: Event) => {
      const identity = (event as CustomEvent<AssociationIdentity>).detail;
      if (!identity || identity.subjectId !== researchSubject.subject_id) return;
      try { associationResultUrl(identity); } catch { return; }
      setActiveModule("evidence");
    };
    window.addEventListener(ASSOCIATION_REVIEW_EVENT, receive);
    return () => window.removeEventListener(ASSOCIATION_REVIEW_EVENT, receive);
  }, [researchSubject.subject_id]);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [archiveConfirmation, setArchiveConfirmation] = useState(false);
  const [restoreConfirmation, setRestoreConfirmation] = useState(false);
  const [archiveReasonOpen, setArchiveReasonOpen] = useState(false);
  const [archiveReason, setArchiveReason] = useState("Research scope ended or judgment invalidated");
  const [archiveReasonError, setArchiveReasonError] = useState<string | null>(null);
  const [thesisSourceRevisionId, setThesisSourceRevisionId] = useState<string | null>(null);
  const [thesisSourceInstrumentId, setThesisSourceInstrumentId] = useState<string | null>(null);
  useEffect(() => {
    onNoteThesisEditingChange(thesisEditor && thesisSourceInstrumentId ? text(researchSubject.subject_id) : null);
    return () => onNoteThesisEditingChange(null);
  }, [thesisEditor, thesisSourceInstrumentId, researchSubject.subject_id, onNoteThesisEditingChange]);
  const thesisSourceNote = thesisSourceRevisionId && primaryInstrumentId && (
    !thesisSourceInstrumentId || (observationSeed?.source.coverage === "FULL"
      && observationSeed.source.note_revision_id === thesisSourceRevisionId)
  ) ? { revision: thesisSourceRevisionId, instrumentId: primaryInstrumentId } : null;
  const [planReviewRequest, setPlanReviewRequest] = useState(0);
  const [planEditorOpen, setPlanEditorOpen] = useState(false);
  const [chartSeed, setChartSeed] = useState<ChartResearchContext | null>(null);
  const [chartSeedError, setChartSeedError] = useState<string | null>(null);
  const [acceptedChartSeed, setAcceptedChartSeed] = useState<ChartResearchContext | null>(null);
  const [chartReviewRequest, setChartReviewRequest] = useState(0);
  useEffect(() => {
    setAcceptedChartSeed(null); setChartReviewRequest(0);
    const id = new URLSearchParams(window.location.search).get("chart_context");
    if (!id) { setChartSeed(null); setChartSeedError(null); return; }
    const seed = readChartResearchContext(window.sessionStorage, id, primaryInstrumentId, text(researchSubject.subject_id, ""));
    setChartSeed(seed);
    setChartSeedError(seed ? null : "Chart context expired, is unavailable, or does not match this exact Subject and Instrument. Reopen the chart to stage it again.");
  }, [researchSubject.subject_id, primaryInstrumentId]);
  function acceptChartContext() {
    if (!chartSeed || busy || (chartSeed.target === "thesis" ? thesisEditor || !proposal.ready || proposal.pending : planEditorOpen)) return;
    const accepted = consumeChartResearchContext(window.sessionStorage, chartSeed.id, primaryInstrumentId, text(researchSubject.subject_id, ""));
    if (!accepted) { setChartSeedError("Chart context expired or changed. Reopen the chart."); return; }
    if (accepted.target === "thesis") {
      setThesisBaseline(null);
      setThesisId(null); setThesisSourceRevisionId(null);
      setThesisDraft({ ...EMPTY_THESIS_DRAFT, title: `${shortId(primaryInstrumentId)} Chart Review`, statement: accepted.note, rationale: chartResearchProvenance(accepted), thesisStatus: "draft" });
      setThesisStatusExplicit(true); setThesisEditor(true); setActiveModule("thesis");
    } else {
      setAcceptedChartSeed(accepted); setChartReviewRequest((value) => value + 1); setActiveModule("trade-plan");
    }
    setChartSeed(null); setChartSeedError(null);
    const url = new URL(window.location.href); url.searchParams.delete("chart_context"); window.history.replaceState({}, "", url);
  }


  const syncModuleFromUrl = useCallback(() => {
    const query = new URLSearchParams(window.location.search);
    const requested = query.get("section");
    let module = RESEARCH_MODULE_KEYS.has(requested ?? "") ? requested as ResearchModule : "overview";
    const sameSubject = query.get("subject_id") === researchSubject.subject_id;
    const decisionId = sameSubject && ["evidence", "quick-review"].includes(module) ? query.get("decision_id") : null;
    const revisionId = sameSubject && ["thesis", "quick-review"].includes(module) ? query.get("revision_id") : null;
    const questionId = sameSubject && ["thesis", "quick-review"].includes(module) ? query.get("question_id") : null;
    const version = Number(query.get("question_version"));
    if (decisionId) module = "evidence";
    else if (revisionId || questionId) module = "thesis";
    setActiveModule(module);
    setReviewLink({
      decisionId: decisionId ?? undefined,
      revisionId: revisionId ?? undefined,
      question: questionId ? { questionId, version: Number.isSafeInteger(version) && version > 0 ? version : null } : undefined,
    });
  }, [researchSubject.subject_id]);
  useEffect(() => {
    syncModuleFromUrl();
    window.addEventListener("popstate", syncModuleFromUrl);
    return () => window.removeEventListener("popstate", syncModuleFromUrl);
  }, [syncModuleFromUrl]);

  useEffect(() => {
    setQuickAdjustment(false); setQuickDraftError(null);
    setSubjectDraft(subjectDraftFrom(researchSubject));
    setSubjectEditor(false);
    setThesisEditor(false);
    setDiscardThesisOpen(false);
    setThesisId(null);
    setThesisSourceRevisionId(null);
    setThesisSourceInstrumentId(null);
    setPlanReviewRequest(0);
    setPlanEditorOpen(false);
    setThesisStatusExplicit(false);
    setCandidateMarket(instrumentMarket(researchSubject.primary_instrument_id));
    setCandidateInstrumentQuery("");
    setCandidateInstrumentId("");
    setCandidateDisplayName("");
    setCandidateThesisHint("");
    setCandidateSuggestions([]);
    setCandidateSuggestionsOpen(false);
    setCandidateResolving(false);
    setCandidateResolveMessage(null);
    setCandidateProposalError(null);
    setCandidateProposalSuccess(null);
    setDetailError(null);
    setArchiveConfirmation(false);
    setRestoreConfirmation(false);
    setArchiveReasonOpen(false);
  }, [researchSubject.subject_id]);

  useEffect(() => {
    const query = candidateInstrumentQuery.trim();
    if (!query || (candidateInstrumentId && query === candidateInstrumentId)) {
      setCandidateResolving(false);
      setCandidateResolveMessage(null);
      if (!query) setCandidateSuggestions([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setCandidateResolving(true);
      setCandidateResolveMessage(null);
      try {
        const response = await postApi<Dict>("/api/tools/invoke", { tool_name: "instrument_resolve", arguments: { market: candidateMarket, query }, preserve_full_result: true });
        if (cancelled) return;
        const suggestions = instrumentSuggestions(resultEnvelope(response));
        setCandidateSuggestions(suggestions);
        setCandidateSuggestionsOpen(true);
        setCandidateResolveMessage(suggestions.length === 0 ? "No selectable Instrument matched this market and query." : null);
      } catch (cause) {
        if (cancelled) return;
        setCandidateSuggestions([]);
        setCandidateSuggestionsOpen(true);
        setCandidateResolveMessage(cause instanceof Error ? cause.message : "Instrument lookup failed.");
      } finally {
        if (!cancelled) setCandidateResolving(false);
      }
    }, 300);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [candidateInstrumentId, candidateInstrumentQuery, candidateMarket]);

  function goToSection(sectionId: string) {
    const section = document.getElementById(sectionId);
    if (!section) return;
    const top = window.scrollY + section.getBoundingClientRect().top - (document.querySelector(".global-header")?.getBoundingClientRect().height ?? 60) - 16;
    window.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
    window.setTimeout(() => section.focus({ preventScroll: true }), 350);
  }

  function selectModule(module: ResearchModule) {
    setActiveModule(module);
    setReviewLink({});
    setRetainCalibration(false);
    const url = new URL(window.location.href);
    url.searchParams.set("section", module);
    for (const key of ["decision_id", "revision_id", "question_id", "question_version"]) url.searchParams.delete(key);
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    const tabBar = document.querySelector(".research-section-nav");
    const top = tabBar ? window.scrollY + tabBar.getBoundingClientRect().top - (document.querySelector(".global-header")?.getBoundingClientRect().height ?? 60) - 16 : window.scrollY;
    window.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  }

  function openConfirmedRevision(revisionId: string) {
    const url = new URL(window.location.href);
    url.searchParams.set("subject_id", text(researchSubject.subject_id));
    url.searchParams.set("section", "thesis");
    url.searchParams.set("revision_id", revisionId);
    url.searchParams.delete("question_id");
    url.searchParams.delete("question_version");
    window.history.pushState(window.history.state, "", url);
    syncModuleFromUrl();
  }

  function openQuestionFromCalibration(href: string) {
    setRetainCalibration(true);
    window.history.pushState(window.history.state, "", href);
    syncModuleFromUrl();
    if (!new URL(window.location.href).searchParams.has("question_id")) {
      requestAnimationFrame(() => goToSection("research-section-questions"));
    }
  }


  async function saveSubject() {
    setDetailError(null);
    const title = subjectDraft.title.trim();
    const summary = subjectDraft.summary.trim();
    if (!title || !summary) { setDetailError("Title and summary are required."); return; }
    try {
      await onWrite("investment_case_manage", {
        operation: "update",
        case_id: text(researchSubject.subject_id),
        title,
        summary,
        topic_tags: splitList(subjectDraft.tags),
        linked_case_ids: splitList(subjectDraft.linkedSubjectIds),
        reviewed_by: "user",
        idempotency_key: idempotencyKey("subject-update"),
      }, "investment_case_manage");
      setSubjectEditor(false);
      onRefresh();
    } catch { /* onWrite keeps the local error visible */ }
  }

  function archiveSubject() {
    setArchiveConfirmation(true);
  }

  function confirmArchiveSubject() {
    setArchiveConfirmation(false);
    setArchiveReason(archiveReason || "Research scope ended or judgment invalidated");
    setArchiveReasonError(null);
    setArchiveReasonOpen(true);
  }

  async function submitArchiveSubject(reason: string) {
    const normalizedReason = reason.trim();
    if (!normalizedReason) {
      setArchiveReasonError("Archive Reason is required.");
      return;
    }
    setArchiveReasonOpen(false);
    try {
      await onWrite("investment_case_manage", { operation: "archive", case_id: text(researchSubject.subject_id), archived_reason: normalizedReason, reviewed_by: "user", idempotency_key: idempotencyKey("subject-archive") }, "investment_case_manage");
      onRefresh();
    } catch { /* onWrite keeps the local error visible */ }
  }

  async function executeRestoreSubject() {
    try {
      const proposed = await onWrite("research_judgment_propose", {
        operation: "research_state",
        case_id: text(researchSubject.subject_id),
        payload: { kind: "case_status_change", action: "update", new_status: "draft" },
        confirmation_mode: "strict_review",
        proposed_by: "user",
        proposed_by_rationale: "User requested restoring the archived Research Subject to Draft from the local Research workspace",
        idempotency_key: idempotencyKey("subject-restore-propose"),
      }, "research_judgment_propose");
      const candidate = envelopeData<Dict>(proposed);
      const candidateId = candidate?.candidate_id;
      if (typeof candidateId !== "string" || !candidateId) throw new Error("Restore candidate did not return candidate_id.");
      await onWrite("research_judgment_confirm", {
        operation: "candidate",
        candidate_id: candidateId,
        action: "confirm",
        reviewed_by: "user",
        submitted_via: "direct",
        review_note: "User withdrew the archive and restored the Research Subject to Draft from the local Research workspace",
      }, "research_judgment_confirm");
      onRefresh();
    } catch { /* onWrite keeps the local error visible */ }
  }

  function restoreSubject() {
    setRestoreConfirmation(true);
  }

  async function activateSubject() {
    try {
      await onWrite("research_judgment_propose", {
        operation: "research_state",
        case_id: text(researchSubject.subject_id),
        payload: { kind: "case_status_change", action: "update", new_status: "active" },
        confirmation_mode: "strict_review",
        proposed_by: "user",
        proposed_by_rationale: "User requested moving the Draft Research Subject to Active tracking from the local Research workspace",
        idempotency_key: idempotencyKey("subject-activate-propose"),
      }, "research_judgment_propose");
      onRefresh();
    } catch { /* onWrite keeps the local error visible */ }
  }

  function startThesisEditor(target?: Dict, createNew = false, seedOverride?: ObservationResearchSeed | null) {
    if (!proposal.ready || proposal.pending) return;
    reviewAfterSubmit.current = undefined;
    setDetailError(null);
    const thesis = createNew ? undefined : target ?? theses[0];
    const revision = thesis ? revisions.get(String(thesis.thesis_id)) : undefined;
    setThesisId(thesis ? String(thesis.thesis_id) : null);
    const thesisKey = thesis ? String(thesis.thesis_id) : null;
    const revisionNo = revision?.revision_no == null ? null : String(revision.revision_no);
    const revisionAssumptions = assumptions.filter((item) => String(item.thesis_id) === thesisKey && (revisionNo === null || String(item.revision_no) === revisionNo));
    const revisionInvalidations = invalidations.filter((item) => String(item.thesis_id) === thesisKey && (revisionNo === null || String(item.revision_no) === revisionNo));
    const noteSeed = createNew && canDraftFromNote ? seedOverride : null;
    const draft = noteSeed
      ? noteSeed.ready ? thesisDraftFromObservation(noteSeed) : { ...EMPTY_THESIS_DRAFT, title: noteSeed.thesis.title }
      : thesisDraftFrom(thesis, revision, revisionAssumptions, revisionInvalidations);
    if (!thesis && !noteSeed) draft.thesisStatus = String(researchSubject.status).toLowerCase() === "draft" ? "draft" : "active";
    if (!thesis && !noteSeed?.ready && theses.some((item) => text(item.role) === "primary" && LIVE_THESIS_STATUSES.has(text(item.status)))) {
      draft.thesisRole = "competitor";
    }
    setThesisBaseline({ draft, statusExplicit: !thesis });
    setThesisStorageFailed(false);
    setThesisDraft(noteSeed?.source.coverage === "FULL"
      ? restoreNoteThesisDraft(text(researchSubject.subject_id), noteSeed.source.note_revision_id, draft)
      : draft);
    setThesisStatusExplicit(!thesis);
    setThesisSourceRevisionId(noteSeed?.source.note_revision_id ?? null);
    setThesisSourceInstrumentId(noteSeed?.source.instrument_id ?? null);
    setThesisEditor(true);
    if (noteSeed?.source.coverage === "FULL") {
      const url = new URL(window.location.href);
      url.searchParams.set("draft_subject", text(researchSubject.subject_id));
      window.history.replaceState(null, "", url);
    }
    selectModule("thesis");
  }

  useEffect(() => {
    if (!autoOpenSeedThesis || !observationSeed || !canDraftFromNote || thesisEditor || !proposal.ready || proposal.pending) return;
    startThesisEditor(undefined, true, observationSeed);
    onSeedThesisOpened();
  }, [autoOpenSeedThesis, observationSeed?.source.note_revision_id, canDraftFromNote, thesisEditor, proposal.ready, proposal.pending]);

  function closeThesisEditor() {
    const url = new URL(window.location.href);
    if (url.searchParams.get("draft_subject") === researchSubject.subject_id) {
      const revisionId = url.searchParams.get("note_revision_id");
      if (revisionId) clearNoteThesisDraft(text(researchSubject.subject_id), revisionId);
      url.searchParams.delete("draft_subject");
      window.history.replaceState(null, "", url);
    }
    setDiscardThesisOpen(false);
    setThesisEditor(false);
    setThesisSourceRevisionId(null);
    setThesisSourceInstrumentId(null);
  }

  function changeThesisDraft(next: ThesisDraft) {
    setThesisDraft(next);
    if (thesisBaseline && thesisSourceRevisionId
      && new URL(window.location.href).searchParams.get("draft_subject") === researchSubject.subject_id) {
      setThesisStorageFailed(!rememberNoteThesisDraft(
        text(researchSubject.subject_id), thesisSourceRevisionId, thesisBaseline.draft, next,
      ));
    }
  }

  const thesisSourceError = thesisSourceInstrumentId
    ? subjectReadError
      ? "The Research Subject could not be verified. Your edits are still here. Retry Research Detail before proposing."
      : !isNoteDraftSubject(researchSubject, thesisSourceInstrumentId)
        ? "This Research Subject no longer matches the note or is no longer active or draft. Your edits are still here."
        : noteReadBlocked || !canDraftFromNote || observationSeed?.source.note_revision_id !== thesisSourceRevisionId
          ? "The original note could not be verified. Your edits are still here. Retry Original Note before proposing."
          : null
    : null;
  const proposedThesisStatus = thesisStatusExplicit || !thesisId
    ? thesisDraft.thesisStatus
    : text(theses.find((item) => text(item.thesis_id) === thesisId)?.status);
  const showRoleNextToStatus = LIVE_THESIS_STATUSES.has(proposedThesisStatus) && theses.some(
    (item) => text(item.thesis_id) !== thesisId && text(item.role) === "primary" && LIVE_THESIS_STATUSES.has(text(item.status)),
  );
  const thesisRoleConflict = showRoleNextToStatus && thesisDraft.thesisRole === "primary";

  async function saveThesis() {
    setDetailError(null);
    if (thesisBaseError || thesisSourceError) return;
    const invalidAssumption = thesisDraft.assumptions.find((item) => item.statement.trim() && (!item.basis.trim() || !item.falsifiability.trim()));
    const invalidInvalidation = thesisDraft.invalidations.find((item) => item.description.trim() && !item.observable.trim());
    if (invalidAssumption) { setDetailError("Every assumption needs Basis and Falsifiability."); return; }
    if (invalidInvalidation) { setDetailError("Every invalidation condition needs an Observable."); return; }
    const subjectStatus = String(researchSubject.status).toLowerCase();
    const changesToLiveStatus = ["active", "strengthened", "weakened"].includes(thesisDraft.thesisStatus) && (!thesisId || thesisStatusExplicit);
    if (subjectStatus === "draft" && changesToLiveStatus) { setDetailError("A Draft Research Subject cannot confirm a live Thesis. Activate the Research Subject first, or choose DRAFT status."); return; }
    if (thesisDraft.thesisRole === "sub" && !thesisDraft.parentThesisId) { setDetailError("A SUB Thesis must select a parent PRIMARY Thesis."); return; }
    if (thesisRoleConflict) return;
    const payload: Dict = {
      kind: "thesis_revision",
      title: thesisDraft.title.trim(),
      statement: thesisDraft.statement.trim(),
      rationale: thesisDraft.rationale.trim(),
      confidence_band: thesisDraft.confidenceBand,
      rating: thesisDraft.rating,
      invalidation_check_note: thesisDraft.invalidationCheckNote.trim(),
      assumptions: thesisDraft.assumptions.filter((item) => item.statement.trim()).map((item) => ({ statement: item.statement.trim(), basis: item.basis.trim(), falsifiability: item.falsifiability.trim() })),
      invalidations: thesisDraft.invalidations.filter((item) => item.description.trim()).map((item) => ({ description: item.description.trim(), observable: item.observable.trim(), severity: item.severity })),
      thesis_role: thesisDraft.thesisRole,
      parent_thesis_id: thesisDraft.thesisRole === "sub" ? thesisDraft.parentThesisId : null,
      rival_thesis_ids: thesisDraft.rivalThesisIds,
      replaces_revision_no: thesisDraft.baseRevisionNo,
    };
    if (!thesisId || thesisStatusExplicit) payload.thesis_status = thesisDraft.thesisStatus;
    if (!payload.title || !payload.statement || !payload.rationale || !payload.invalidation_check_note) { setDetailError("Thesis title, statement, rationale, and invalidation check note are required."); return; }
    const proposedByRationale = thesisSourceRevisionId
      ? noteThesisProvenance(thesisSourceRevisionId)
      : "Thesis revision proposed from the local Research workspace";
    await proposal.send({ operation: "thesis_revision", case_id: text(researchSubject.subject_id), thesis_id: thesisId, payload, proposed_by: "user", proposed_by_rationale: proposedByRationale });
  }

  async function decideCandidate(candidate: Dict, action: "confirm" | "reject" | "withdraw", reason?: string) {
    if (proposal.isPending(candidate.idempotency_key)) return;
    const request: Dict = { operation: "candidate", candidate_id: text(candidate.candidate_id), action, reviewed_by: "user", submitted_via: "direct" };
    if (action === "reject") request.rejection_reason = reason;
    else request.review_note = action === "withdraw" ? "User withdrew the candidate from the local Research workspace" : "Confirmed from the local Research workspace";
    const finishConfirmation = action === "confirm" && candidate.kind === "thesis_revision"
      ? proposal.watchConfirmation(candidate.idempotency_key) : undefined;
    const result = await onWrite("research_judgment_confirm", request, "research_judgment_confirm");
    const receipt = asDict(result.data);
    const resolved = asDict(receipt.candidate);
    if (action === "confirm" && receipt.affected_entity_type === "thesis_revision"
      && resolved.candidate_id === request.candidate_id && resolved.subject_id === researchSubject.subject_id
      && text(resolved.status).toLowerCase() === "confirmed"
      && typeof receipt.affected_entity_id === "string" && receipt.affected_entity_id.startsWith("rev_")) {
      finishConfirmation?.();
      openConfirmedRevision(receipt.affected_entity_id);
    }
    proposal.dismissReceipt(request.candidate_id);
    if (needsEvidenceLinks || evidenceLinksRequested) evidenceLinksRead.refresh();
    onRefresh();
  }

  async function proposeInstrumentCandidate() {
    setCandidateProposalError(null);
    setCandidateProposalSuccess(null);
    if (!candidateInstrumentId.trim() || !candidateDisplayName.trim()) {
      setCandidateProposalError("Choose an Instrument from the suggestions before creating a proposal.");
      return;
    }
    try {
      await onWrite("research_judgment_propose", {
        operation: "research_state",
        case_id: text(researchSubject.subject_id),
        payload: {
          kind: "watchlist_item",
          action: "create",
          instrument_id: candidateInstrumentId.trim(),
          display_name: candidateDisplayName.trim(),
          ...(candidateThesisHint.trim() ? { thesis_hint: candidateThesisHint.trim() } : {}),
          triggers: [],
        },
        confirmation_mode: "strict_review",
        proposed_by: "user",
        proposed_by_rationale: "Instrument attachment proposed from the local Research workspace",
        idempotency_key: idempotencyKey("instrument-candidate-create"),
      }, "research_judgment_propose");
      setCandidateInstrumentQuery("");
      setCandidateInstrumentId("");
      setCandidateDisplayName("");
      setCandidateThesisHint("");
      setCandidateSuggestions([]);
      setCandidateSuggestionsOpen(false);
      setCandidateProposalSuccess("Instrument proposal created. Approve it in Pending Candidates to add it directly to Instruments.");
      onRefresh();
    } catch (cause) {
      setCandidateProposalError(cause instanceof Error ? cause.message : "Candidate proposal failed.");
    }
  }

  const tags = stringList(researchSubject.topic_tags);
  return (
    <div className="research-detail-stack">
      <ObservationResearchSource
        seed={observationSeed}
        subjectInstrumentId={primaryInstrumentId}
        actionsDisabled={Boolean(subjectReadError)}
        thesisEditorOpen={thesisEditor || proposal.pending}
        planEditorOpen={planEditorOpen}
        noteInEditor={activeModule === "thesis" && thesisEditor && thesisSourceNote !== null}
        onUseThesis={() => {
          if (observationSeed && canDraftFromNote && !thesisEditor) {
            selectModule("thesis");
            startThesisEditor(undefined, true, observationSeed);
          }
        }}
        onUsePlan={() => {
          if (observationSeed?.ready && sourceMatches && !planEditorOpen) {
            selectModule("trade-plan");
            setPlanReviewRequest((current) => current + 1);
          }
        }}
      />
      <ErrorNote>{chartSeedError}</ErrorNote>
      {chartSeed && <Card kicker="SOURCE PREVIEW" title="Review Chart Context"><p>Destination: {chartSeed.target === "thesis" ? "New DRAFT Thesis" : "Trade Plan notes"}. Accepting prefills an editor only. Review and confirmation remain separate.</p><pre>{chartResearchProvenance(chartSeed)}</pre><p>Your interpretation: {chartSeed.note || "No interpretation supplied; complete it in the editor."}</p><Button disabled={busy || (chartSeed.target === "thesis" ? thesisEditor || proposal.pending : planEditorOpen)} onClick={acceptChartContext}>Accept Context into Draft</Button>{(chartSeed.target === "thesis" ? thesisEditor || proposal.pending : planEditorOpen) && <p>Finish or close the open editor first; your draft will not be overwritten.</p>}</Card>}
      <HorizontalTabs className="research-section-nav" items={RESEARCH_MODULES.map((module) => ({ id: module.key, label: module.label, attention: module.key === "overview" && pendingCandidates.length > 0, suffix: module.key === "overview" && pendingCandidates.length > 0 ? <span className="horizontal-tab-count" aria-label={`${pendingCandidates.length} Pending Candidates`}>{pendingCandidates.length}</span> : undefined }))} value={activeModule} onChange={selectModule} ariaLabel="Research Subject Modules" idPrefix="research-tab" panelIdPrefix="research-panel" />
      {quickAdjustment && activeModule !== "quick-review" && <Button onClick={() => selectModule("quick-review")}>Return to Quick Review</Button>}
      <section id="research-panel-quick-review" role="tabpanel" aria-labelledby="research-tab-quick-review" hidden={activeModule !== "quick-review"}>
        <ErrorNote>{quickDraftError}</ErrorNote>
        <QuickReview key={text(researchSubject.subject_id)} subjectId={text(researchSubject.subject_id)} enabled={activeModule === "quick-review"} onAdjustThesis={(seed) => {
          setQuickDraftError(null);
          if (proposal.pending) { setQuickDraftError("Check the original Thesis proposal before opening another draft."); return; }
          if (seed && seed.sourceInstrumentId !== primaryInstrumentId) { setQuickDraftError("The Research Subject Instrument differs from this preview. Refresh Research and Quick Review before applying it."); return; }
          const primaryThesis = liveTheses.find((item) => text(item.role).toLowerCase() === "primary");
          if (seed && (thesisEditor || (primaryThesis ? text(primaryThesis.thesis_id) : null) !== seed.expectedThesisId || (primaryThesis ? text(revisions.get(text(primaryThesis.thesis_id))?.revision_id, "") : null) !== seed.expectedRevisionId)) {
            setQuickDraftError(thesisEditor ? "Your formal Thesis editor is already open. Finish or close it before applying this proposed draft; existing edits were kept." : "The current PRIMARY Thesis differs from this preview. Refresh Research and Quick Review before applying it."); return;
          }
          setQuickAdjustment(true);
          if (!thesisEditor) {
            const currentThesis = seed ? primaryThesis : primaryThesis ?? liveTheses[0];
            startThesisEditor(currentThesis, !currentThesis);
            if (!currentThesis) setThesisDraft((current) => ({ ...current, thesisStatus: "draft" }));
            if (seed) { setThesisDraft((current) => ({ ...current, statement: seed.statement, rationale: [current.rationale, seed.rationale].filter(Boolean).join("\n\n") })); setThesisSourceRevisionId(seed.sourceRevisionId); }
          }
          selectModule("thesis");
        }} onAdjustPlan={() => { setQuickAdjustment(true); if (!planEditorOpen) setPlanReviewRequest((value) => value + 1); selectModule("trade-plan"); }} />
      </section>
      {(proposal.pending || proposal.saved) && <Card kicker="THESIS PROPOSAL" title={proposal.pending ? "Check Proposal Status" : "Saved Proposal"}>
        {proposal.saved && <p role="status">Candidate {proposal.saved.candidate_id} · {proposal.saved.status.toUpperCase()}.{proposal.saved.status === "proposed" && !savedCandidateId && " Refresh Research to check whether it is still pending."}</p>}
        {savedCandidateId && <Button onClick={() => goToSection(`research-candidate-${savedCandidateId}`)}>Review Saved Proposal</Button>}
        {savedRevisionId && <Button onClick={() => openConfirmedRevision(savedRevisionId)}>Read Confirmed Revision</Button>}
        {proposal.pending && <>
          <p>Check the original request before creating another proposal. Checking only reads saved Research.</p>
          <ErrorNote role="alert">{proposal.error}</ErrorNote>
          {proposal.storageWarning && <p>Browser recovery storage is unavailable. Keep this tab open to check the original request.</p>}
          {proposal.notFound && <p role="status">No receipt was found yet. The original request may still finish after you clear this marker.{!proposal.canRetry && " Draft text is kept only until the tab reloads."}</p>}
          <ActionGroup>
            <Button variant="primary" disabled={busy || proposal.working} onClick={() => { void proposal.check(); }}>Check Saved Proposal</Button>
            {proposal.canRetry && <Button disabled={busy || proposal.working} onClick={() => { void proposal.send(); }}>Retry Original Proposal</Button>}
            {proposal.notFound && <Button disabled={busy || proposal.working} onClick={proposal.clear}>Clear Recovery Marker</Button>}
          </ActionGroup>
        </>}
      </Card>}
      {pendingCandidates.length > 0 && <Card id="research-section-review" className="research-candidates-card" kicker="DECISION REQUIRED" title="Pending Candidates" description="Review the complete proposed change, then confirm, reject, or withdraw that exact Candidate." action={<Badge value={`${pendingCandidates.length} PROPOSED`} />}>{pendingCandidates.map((candidate) => <PendingCandidate key={text(candidate.candidate_id)} candidate={candidate} context={{ ...asDict(evidenceLinksRead.data?.data), questions: openQuestions }} subjectStatus={String(researchSubject.status).toLowerCase()} instrumentId={primaryInstrumentId} busy={busy} checkingOutcome={proposal.isPending(candidate.idempotency_key)} onDecision={decideCandidate} />)}</Card>}
      <section id="research-panel-overview" className="research-module-panel" role="tabpanel" aria-labelledby="research-tab-overview" hidden={activeModule !== "overview"}>
      <Card id="research-section-overview" className="research-subject-detail" kicker={text(researchSubject.subject_type, "RESEARCH SUBJECT").replaceAll("_", " ").toUpperCase()} title={text(researchSubject.title, "Unnamed Research Subject")} action={<ActionGroup align="end"><Button type="button" onClick={() => { setDetailError(null); setSubjectEditor((value) => !value); }}>{subjectEditor ? "Close Editor" : "Edit Research Subject"}</Button>{String(researchSubject.status).toLowerCase() === "draft" && <Button variant="primary" disabled={busy} onClick={() => { void activateSubject(); }}>Start Tracking</Button>}<PageActionMenu ariaLabel="Research Subject Actions" items={String(researchSubject.status).toLowerCase() === "archived" ? [{ id: "restore", label: "Restore to Draft", disabled: busy, onSelect: () => { void restoreSubject(); } }] : [{ id: "archive", label: "Archive", disabled: busy, onSelect: archiveSubject }]} /></ActionGroup>}>
        <Badge value={text(researchSubject.status, "UNKNOWN").toUpperCase()} />
        <DescriptionList columns={3} items={[{ label: "Instruments", value: instrumentInventory.length === 0 ? "—" : <span className="research-overview-instruments">{instrumentInventory.map((instrument) => <span key={`${instrument.status}-${instrument.instrumentId}`}><strong>{instrument.displayName}</strong><small>{instrument.status}</small></span>)}</span> }, { label: "Created", value: formatDate(researchSubject.created_at) }, { label: "Updated", value: formatDate(researchSubject.updated_at) }]} />
        <p className="research-summary">{text(researchSubject.summary, "No Research Subject summary.")}</p>
        <div className="research-tags" aria-label="Research Subject Tags">{tags.length === 0 ? <span className="muted">No Tags</span> : tags.map((tag) => <Tag key={tag}>{tag}</Tag>)}</div>
        {stringList(researchSubject.linked_subject_ids).length > 0 && <div className="research-linked-subjects"><span>Linked Research Subjects</span>{stringList(researchSubject.linked_subject_ids).map((subjectId) => <Button type="button" key={subjectId} onClick={() => onSelectSubject(subjectId)}>{shortId(subjectId)}</Button>)}</div>}
        {failure && <div className="research-state-error" role="status"><strong>Partial Read Failed</strong><span>{failure}</span><small>Research Subject metadata remains editable; fix state loading before editing Thesis.</small></div>}
      <ActionGroup>{primaryInstrumentId && <LinkButton href={`/charts?instrument_id=${encodeURIComponent(primaryInstrumentId)}&subject_id=${encodeURIComponent(text(researchSubject.subject_id))}`}>Inspect Chart</LinkButton>}<LinkButton href={`/decision-workbench?subject_id=${encodeURIComponent(text(researchSubject.subject_id))}&capture=decision`}>Record Decision</LinkButton></ActionGroup>
      </Card>
      {subjectEditor && <SubjectEditor draft={subjectDraft} editing busy={busy} error={detailError} onChange={setSubjectDraft} onCancel={() => setSubjectEditor(false)} onSave={() => { void saveSubject(); }} />}
      <ResearchChanges subjectId={text(researchSubject.subject_id)} />
      <Card id="research-section-continuity" className="research-continuity-check" kicker="RESEARCH HEALTH" title="Health Check" action={continuitySignals.length > 0 ? <Badge value={`${continuitySignals.length} OPEN`} /> : undefined}>
        {continuitySignals.length === 0 ? <div className="attention-clear"><span aria-hidden="true">✓</span><div><strong>Core Judgment Controls Are Present</strong><small>Continue checking current facts and Catalyst outcomes separately.</small></div></div> : <div className="continuity-checklist">{continuitySignals.map((signal) => signal.key === "candidates" ? <Button className="continuity-checklist-action" type="button" key={signal.key} onClick={() => goToSection("research-section-review")}><Badge value={signal.severity} /><div><strong>{signal.title}</strong><span>{signal.detail}</span></div><span className="continuity-action-copy">Open Queue <ArrowDown aria-hidden="true" /></span></Button> : <article key={signal.key}><Badge value={signal.severity} /><div><strong>{signal.title}</strong><span>{signal.detail}</span></div></article>)}</div>}
      </Card>

      <Disclosure className="research-raw" variant="code" title={<>View This Research Subject&apos;s Durable State</>}><pre>{displayJson(state)}</pre></Disclosure>
      </section>
      <section id="research-panel-instruments" className="research-module-panel" role="tabpanel" aria-labelledby="research-tab-instruments" hidden={activeModule !== "instruments"}>
      <Card id="research-section-selection" className="research-selection-card" kicker="INSTRUMENT SELECTION" title="Instruments" action={<Badge value={`${instrumentInventory.length} INSTRUMENTS`} />}>
        <div className="research-selection-subhead"><strong>Propose Instrument</strong></div>
        <div className="research-selection-create">
          <Field label="Market" required><Select value={candidateMarket} required onChange={(event) => { setCandidateMarket(event.target.value); setCandidateInstrumentQuery(""); setCandidateInstrumentId(""); setCandidateDisplayName(""); setCandidateSuggestions([]); setCandidateResolveMessage(null); }}>{CANDIDATE_MARKETS.map((market) => <option key={market}>{market}</option>)}</Select></Field>
          <div className="research-field research-instrument-combobox">
            <label htmlFor="candidate-instrument-query"><span><b className="required-mark" aria-hidden="true">*</b>Instrument ID</span></label>
            <div className={`research-combobox-control${candidateInstrumentId ? " selected" : ""}`}><Search aria-hidden="true" /><Input appearance="embedded" id="candidate-instrument-query" role="combobox" aria-autocomplete="list" aria-expanded={candidateSuggestionsOpen} aria-controls="candidate-instrument-suggestions" required autoComplete="off" value={candidateInstrumentQuery} onFocus={() => { if (candidateSuggestions.length > 0 || candidateResolveMessage) setCandidateSuggestionsOpen(true); }} onBlur={() => window.setTimeout(() => setCandidateSuggestionsOpen(false), 120)} onChange={(event) => { setCandidateInstrumentQuery(event.target.value); setCandidateInstrumentId(""); setCandidateDisplayName(""); setCandidateSuggestionsOpen(true); setCandidateProposalError(null); }} placeholder="Search symbol or name, e.g. UCO" />{candidateResolving && <span className="research-combobox-loading">Searching…</span>}</div>
            {candidateSuggestionsOpen && (candidateSuggestions.length > 0 || candidateResolveMessage) && <div className="research-combobox-options" id="candidate-instrument-suggestions" role="listbox">{candidateSuggestions.map((suggestion) => <SelectableRow type="button" role="option" selected={candidateInstrumentId === suggestion.instrument_id} aria-selected={candidateInstrumentId === suggestion.instrument_id} key={suggestion.instrument_id} onMouseDown={(event) => event.preventDefault()} onClick={() => { setCandidateInstrumentId(suggestion.instrument_id); setCandidateInstrumentQuery(suggestion.instrument_id); setCandidateDisplayName(suggestion.name); setCandidateSuggestionsOpen(false); setCandidateResolveMessage(null); setCandidateProposalError(null); }}><strong>{suggestion.symbol} · {suggestion.name}</strong><small>{suggestion.instrument_id}{suggestion.exchange ? ` · ${suggestion.exchange}` : ""}</small></SelectableRow>)}{candidateSuggestions.length === 0 && candidateResolveMessage && <p role="status">{candidateResolveMessage}</p>}</div>}
          </div>
          <Field label="Display Name" required><Input value={candidateDisplayName} required readOnly placeholder="Filled after Instrument selection" /></Field>
          <Field label="Reason"><Input value={candidateThesisHint} onChange={(event) => setCandidateThesisHint(event.target.value)} placeholder="Optional" /></Field>
          <ActionButton onClick={() => { void proposeInstrumentCandidate(); }} busy={busy || candidateResolving} disabled={!candidateInstrumentId || !candidateDisplayName}>Propose Instrument</ActionButton>
        </div>
        {candidateProposalError && <div className="inline-error research-selection-feedback" role="alert">{candidateProposalError}</div>}
        {candidateProposalSuccess && <div className="inline-success research-selection-feedback" role="status">{candidateProposalSuccess}</div>}
        <div className="research-selection-subhead"><strong>Current Instruments</strong></div>
        {instrumentInventory.length === 0 ? <Empty>No Instruments are attached to this Research Subject.</Empty> : <div className="research-selection-list">{primaryInstrumentId && <article className="research-selection-item status-primary"><div><strong>{shortId(primaryInstrumentId)}</strong><small>{primaryInstrumentId}</small></div><ActionGroup className="research-selection-actions" align="end"><Badge value="PRIMARY" /></ActionGroup></article>}{additionalInstrumentCandidates.map((candidate) => <article className="research-selection-item" key={text(candidate.item_id)}><div><strong>{text(candidate.display_name)}</strong><small>{text(candidate.instrument_id, `${text(candidate.market)}:${text(candidate.symbol)}`)}</small>{text(candidate.thesis_hint, "") ? <p>{text(candidate.thesis_hint)}</p> : null}</div><ActionGroup className="research-selection-actions" align="end"><Badge value="INSTRUMENT" /></ActionGroup></article>)}</div>}
      </Card>
      </section>
      <section id="research-panel-evidence" className="research-module-panel" role="tabpanel" aria-labelledby="research-tab-evidence" hidden={activeModule !== "evidence"}>
        <EvidenceImpactPanel subjectId={text(researchSubject.subject_id)} onWrite={onWrite} onRefresh={onRefresh} busy={busy} linksRead={evidenceLinksRead} />
        <DecisionReplayPanel key={reviewLink.decisionId ?? ""} subjectId={text(researchSubject.subject_id)} linksRead={evidenceLinksRead} linkedDecisionId={reviewLink.decisionId} />
      </section>
      <section id="research-panel-thesis" className="research-module-panel" role="tabpanel" aria-labelledby="research-tab-thesis" hidden={activeModule !== "thesis"}>
      {activeModule === "thesis" && reviewLink.revisionId && <HistoricalThesisRevision
        key={reviewLink.revisionId} subjectId={text(researchSubject.subject_id)} revisionId={reviewLink.revisionId} onReadRevision={openConfirmedRevision} />}
      {String(researchSubject.status).toLowerCase() === "draft" && <div className="research-state-warning">
        <p>Activate this Research Subject before activating its Thesis.</p>
        <ActionButton busy={busy} onClick={() => { void activateSubject(); }}>Activate Research Subject</ActionButton>
      </div>}
      <Card id="research-section-thesis" className="research-theses-card" kicker="CURRENT JUDGMENT" title="Thesis" description="Versioned, falsifiable research judgments." action={!thesisEditor ? <ActionButton disabled={!proposal.ready || proposal.pending} onClick={() => startThesisEditor(undefined, true)}>Create Thesis</ActionButton> : <Badge value="EDITING" />}>
        {thesisEditor && thesisBaseError && <>
          <ErrorNote role="alert">{thesisBaseError}</ErrorNote>
          <LinkButton href={`/research?subject_id=${encodeURIComponent(text(researchSubject.subject_id))}&section=thesis`} target="_blank" rel="noopener noreferrer">View Current Thesis in New Tab</LinkButton>
        </>}
        {thesisEditor && thesisStorageFailed && <ErrorNote>Your edits are in this page. The browser could not keep them for refresh.</ErrorNote>}
        {thesisEditor ? <ThesisEditor draft={thesisDraft} thesisId={thesisId} sourceNote={thesisSourceNote} availableTheses={theses} statusExplicit={thesisStatusExplicit} subjectStatus={String(researchSubject.status).toLowerCase()} showRoleNextToStatus={showRoleNextToStatus} busy={busy || proposal.pending} saveDisabled={Boolean(thesisBaseError || thesisSourceError || thesisRoleConflict)} error={thesisSourceError ?? detailError ?? (proposal.pending ? null : proposal.error)} onChange={changeThesisDraft} onStatusExplicitChange={setThesisStatusExplicit} onCancel={() => { if (thesisDirty) setDiscardThesisOpen(true); else closeThesisEditor(); }} onSave={() => { void saveThesis(); }} /> : theses.length === 0 ? <div className="research-no-thesis"><p>No Thesis yet. Use Create Thesis above to write your judgment.</p></div> : <ThesisRelationshipList theses={theses} revisions={revisions} assumptions={assumptions} invalidations={invalidations} onEdit={startThesisEditor} onReadRevision={openConfirmedRevision} busy={busy || proposal.pending} canActivate={String(researchSubject.status).toLowerCase() === "active"} onActivate={target => {
            startThesisEditor(target);
            setThesisDraft(current => ({ ...current, thesisStatus: "active" }));
            setThesisStatusExplicit(true);
          }} />}
      </Card>
      <QuestionResearchPanel subjectId={text(researchSubject.subject_id)} questions={openQuestions} onWrite={onWrite} onRefresh={onRefresh} busy={busy} linksRead={evidenceLinksRead} reference={activeModule === "thesis" ? reviewLink.question : null} />
      </section>
      <ResearchContinuity key={text(researchSubject.subject_id)} chartSeed={acceptedChartSeed} chartReviewRequest={chartReviewRequest} activeModule={activeModule} subject={researchSubject} state={state} onWrite={onWrite} onRefresh={onRefresh} busy={busy} observationSeed={observationSeed} planReviewRequest={planReviewRequest} onPlanEditingChange={setPlanEditorOpen} />
      {activeModule === "valuation" && <section id="research-panel-valuation" role="tabpanel" aria-labelledby="research-tab-valuation"><ValuationLedger subjectId={text(researchSubject.subject_id)} instrumentId={primaryInstrumentId} /></section>}
      {(activeModule === "calibration" || (retainCalibration && activeModule === "thesis")) && <section id="research-panel-calibration" role="tabpanel" aria-labelledby="research-tab-calibration" hidden={activeModule !== "calibration"}>
        <ProbabilityCalibration subjectId={text(researchSubject.subject_id)} onOpenQuestion={openQuestionFromCalibration} />
        {activeModule === "calibration" && <JudgmentCalibration subjectId={text(researchSubject.subject_id)} />}
      </section>}
      <section id="research-panel-monitors" className="research-module-panel" role="tabpanel" aria-labelledby="research-tab-monitors" hidden={activeModule !== "monitors"}>
      <MonitorLinks monitorData={monitorData} loading={monitorLoading} subjectId={text(researchSubject.subject_id)} />
      </section>
      <ConfirmationDialog
        open={discardThesisOpen}
        title="Discard Thesis Changes?"
        description="Your edits are still in this tab. Closing the editor discards them."
        confirmLabel="Discard Changes"
        cancelLabel="Keep Editing"
        tone="warning"
        onCancel={() => setDiscardThesisOpen(false)}
        onConfirm={closeThesisEditor}
      />
      <ConfirmationDialog
        open={archiveConfirmation}
        title="Archive Research Subject"
        description="Archive this Research Subject? Archiving does not delete historical Theses, evidence, or Monitors. An archive reason is required and the lifecycle gate remains explicit."
        confirmLabel="Continue to Archive Reason"
        tone="warning"
        onCancel={() => setArchiveConfirmation(false)}
        onConfirm={confirmArchiveSubject}
      />
      <TextInputDialog
        open={archiveReasonOpen}
        title="Archive Research Subject"
        description="Record why this Research Subject is no longer in scope. This note becomes part of the durable archive audit record."
        label="Archive Reason"
        value={archiveReason}
        onChange={(value) => { setArchiveReason(value); setArchiveReasonError(null); }}
        onSubmit={(value) => { void submitArchiveSubject(value); }}
        onCancel={() => setArchiveReasonOpen(false)}
        required
        multiline
        helperText="Required. Historical Theses, evidence, Monitors, and audit records are preserved."
        error={archiveReasonError}
        confirmLabel="Archive Research Subject"
        tone="warning"
        busy={busy}
      />
      <ConfirmationDialog
        open={restoreConfirmation}
        title="Restore Research Subject"
        description="Restore this archived Research Subject to Draft? Historical Theses, Trade Plans, and audit records will be preserved. A new candidate will be proposed and explicitly confirmed."
        confirmLabel="Restore to Draft"
        onCancel={() => setRestoreConfirmation(false)}
        onConfirm={() => { setRestoreConfirmation(false); void executeRestoreSubject(); }}
        busy={busy}
      />
      <div id={`research-detail-${text(researchSubject.subject_id)}`} className="sr-only">{text(researchSubject.subject_id)}</div>
    </div>
  );
}

export default function ResearchPage() {
  const result = useApi<Dict>("/api/research?scope=library");
  const monitorResult = useApi<Dict>("/api/monitors?run_limit=1&event_limit=1");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("ACTIVE");
  const [selectedSubjectId, setSelectedSubjectId] = useState<string | null>(null);
  const [subjectEditor, setSubjectEditor] = useState(false);
  const [subjectDraft, setSubjectDraft] = useState<SubjectDraft>(EMPTY_SUBJECT_DRAFT);
  const subjectEditorTouchedRef = useRef(false);
  const [subjectEditorError, setSubjectEditorError] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [observationRevisionId, setObservationRevisionId] = useState<string | null>(null);
  const [creationKey, setCreationKey] = useState<string | null>(null);
  const [creationMissing, setCreationMissing] = useState(false);
  const [checkingCreation, setCheckingCreation] = useState(false);
  const creationLock = useRef(false);
  const creationRequest = useRef<Dict | null>(null);
  function creationSlot() {
    const revision = new URL(window.location.href).searchParams.get("note_revision_id");
    return `trading-partner:subject-create:${revision ?? "library"}`;
  }
  const observationRoute = `/api/observations/${encodeURIComponent(observationRevisionId ?? "")}/research-draft`;
  const observationRead = useApi<Dict>(observationRoute, { enabled: observationRevisionId !== null });
  const observation = observationRead.dataRoute === observationRoute ? observationRead.data : null;
  const { seed: observationSeed, error: observationError } = useMemo(() => {
    if (!observation) return { seed: null, error: null };
    const draft = asDict(observation.data ?? observation) as ObservationResearchDraft;
    if (asDict(draft.source).note_revision_id !== observationRevisionId) {
      return { seed: null, error: "Research source revision did not match the requested Observation revision." };
    }
    try { return { seed: observationResearchSeed(draft), error: null }; }
    catch { return { seed: null, error: "The saved Observation revision could not be read." }; }
  }, [observation, observationRevisionId]);
  const observationSeedError = observationRead.error ?? observationError;
  const noteReadBlocked = Boolean(observationRevisionId && (observationRead.loading || observationSeedError));
  const [autoOpenSeedSubjectId, setAutoOpenSeedSubjectId] = useState<string | null>(null);
  const [editingNoteSubjectId, setEditingNoteSubjectId] = useState<string | null>(null);
  const [noteThesisRequested, setNoteThesisRequested] = useState(false);
  const [noteThesisResumeId, setNoteThesisResumeId] = useState<string | null>(null);
  useEffect(() => {
    try {
      const key = sessionStorage.getItem(creationSlot());
      if (key && /^console-subject-create-[0-9a-f]{32}$/u.test(key)) setCreationKey(key);
    } catch { /* A same-page recovery remains available. */ }
    const url = new URL(window.location.href);
    const revisionId = url.searchParams.get("note_revision_id")?.trim() ?? "";
    if (revisionId) {
      setObservationRevisionId(revisionId);
      const resumeId = url.searchParams.get("draft_subject");
      setNoteThesisResumeId(resumeId);
      setNoteThesisRequested(url.searchParams.get("draft") === "thesis" || Boolean(resumeId));
      return;
    }
    if (url.searchParams.get("create") !== "observation") return;
    const instrumentId = url.searchParams.get("instrument_id")?.trim() ?? "";
    if (!instrumentId) return;
    const sourceTitle = url.searchParams.get("title")?.trim() || shortId(instrumentId);
    const symbol = shortId(instrumentId);
    setSubjectDraft({
      subjectType: instrumentId.startsWith("equity:") ? "company" : "theme",
      title: `${sourceTitle} Research`,
      summary: `Research ${symbol} fundamentals, catalysts, valuation, market structure, and evolving external observations.`,
      instrument: instrumentId,
      tags: `${symbol.toLowerCase()}, observation_source`,
      linkedSubjectIds: "",
    });
    subjectEditorTouchedRef.current = false;
    setSubjectEditorError(null);
    setSubjectEditor(true);
    url.searchParams.delete("create");
    url.searchParams.delete("instrument_id");
    url.searchParams.delete("title");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  }, []);

  useEffect(() => {
    if (!observationSeed || subjectEditorTouchedRef.current
      || new URL(window.location.href).searchParams.get("create") !== "observation") return;
    setSubjectDraft(observationSeed.subject);
    setSubjectEditorError(null);
    setSubjectEditor(true);
  }, [observationSeed]);
  useAgentPageContext({ surface: "research", selected_subject_id: selectedSubjectId });
  const items = useMemo(() => listOf<SubjectAggregate>(result.data, "subjects"), [result.data]);
  const noteInstrument = observationSeed?.source.coverage === "FULL" ? observationSeed.source.instrument_id : null;
  const noteSubjects = useMemo(() => noteThesisRequested && noteInstrument ? items.flatMap(({ subject }) =>
    typeof subject?.subject_id === "string" && isNoteDraftSubject(subject, noteInstrument)
      ? [subject] : [],
  ) : [], [items, noteThesisRequested, noteInstrument]);
  const resumeSubject = noteThesisResumeId
    ? noteSubjects.find(subject => subject.subject_id === noteThesisResumeId) : null;
  const resumeUnavailable = Boolean(noteThesisRequested && noteThesisResumeId && noteInstrument
    && Array.isArray(result.data?.subjects) && !result.loading && !result.error && !resumeSubject);
  const openNoteThesisFor = useCallback((subjectId: string) => {
    const url = new URL(window.location.href);
    url.searchParams.delete("draft");
    url.searchParams.set("draft_subject", subjectId);
    if (url.searchParams.has("subject_id")) url.searchParams.set("subject_id", subjectId);
    for (const key of ["decision_id", "revision_id", "question_id", "question_version",
      "plan_id", "compare_plan_version", "changes_baseline", "change_id", "changes_offset"]) url.searchParams.delete(key);
    url.hash = `subject-${subjectId}`;
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    setSelectedSubjectId(subjectId);
    setStatus("ALL");
    setAutoOpenSeedSubjectId(subjectId);
    setNoteThesisRequested(false);
  }, []);
  useEffect(() => {
    if (creationKey || !noteThesisRequested || noteReadBlocked || !noteInstrument || !observationSeed
      || !Array.isArray(result.data?.subjects) || result.loading || result.error) return;
    if (resumeSubject) {
      openNoteThesisFor(text(resumeSubject.subject_id));
    } else if (noteThesisResumeId) {
      return;
    } else if (noteSubjects.length === 1) {
      openNoteThesisFor(text(noteSubjects[0].subject_id));
    } else if (noteSubjects.length === 0) {
      setSubjectDraft(observationSeed.subject);
      setSubjectEditor(true);
      setNoteThesisRequested(false);
    }
  }, [creationKey, noteThesisRequested, noteThesisResumeId, resumeSubject, noteInstrument, noteReadBlocked, observationSeed, result.data, result.loading, result.error, noteSubjects, openNoteThesisFor]);
  function stopNoteThesisRequest() {
    const url = new URL(window.location.href);
    if (noteThesisResumeId && observationRevisionId) clearNoteThesisDraft(noteThesisResumeId, observationRevisionId);
    url.searchParams.delete("draft");
    url.searchParams.delete("draft_subject");
    window.history.replaceState(null, "", url);
    setNoteThesisResumeId(null);
    setNoteThesisRequested(false);
    setAutoOpenSeedSubjectId(null);
  }
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const filtered = useMemo(() => items.filter((item) => { const researchSubject = item.subject ?? {}; const matchesStatus = status === "ALL" || text(researchSubject.status).toUpperCase() === status; return matchesStatus && (!normalizedQuery || subjectSearchText(item).includes(normalizedQuery)); }), [items, normalizedQuery, status]);
  const selected = items.find((item) => String(item.subject?.subject_id) === selectedSubjectId) ?? null;
  const detailRoute = `/api/research?scope=subject&subject_id=${encodeURIComponent(selectedSubjectId ?? "")}`;
  const detailResult = useApi<Dict>(detailRoute, {
    enabled: !noteThesisRequested && (selected !== null || editingNoteSubjectId !== null),
  });
  const detailData = detailResult.dataRoute === detailRoute ? detailResult.data : null;
  const detail = listOf<SubjectAggregate>(detailData, "subjects")
    .find((item) => item.subject?.subject_id === selectedSubjectId);
  const detailState = detail ? stateData(detail) : null;
  const rawDetailSubject = detailState?.subject;
  const detailSubject = rawDetailSubject === undefined ? undefined : asDict(rawDetailSubject);
  const mismatchedDetail = detailSubject !== undefined && detailSubject.subject_id !== selectedSubjectId;
  const [lastVerifiedDetail, setLastVerifiedDetail] = useState<SubjectAggregate | null>(null);
  useEffect(() => {
    if (detail?.state && detailSubject?.subject_id === selectedSubjectId && selectedSubjectId !== null) {
      setLastVerifiedDetail({ ...detail, subject: detailSubject });
    }
  }, [detail, rawDetailSubject, selectedSubjectId]);
  const selectedDetail = selected && detail?.state && !mismatchedDetail
    ? { ...selected, subject: detailSubject ?? selected.subject, state: detail.state } : null;
  const openingNoteDraft = autoOpenSeedSubjectId === selectedSubjectId && selectedSubjectId !== null;
  const noteDraftScopeChanged = openingNoteDraft && !noteReadBlocked && detailSubject !== undefined
    && !isNoteDraftSubject(detailSubject, noteInstrument);
  const noteDraftReadError = observationSeed && detail && detailSubject === undefined
    ? stateError(detail.state) ?? "The selected Research Subject could not be verified."
    : null;
  const detailError = detailResult.error ?? noteDraftReadError ?? (
    selected && detailData && (!detail || mismatchedDetail) && !detailResult.loading
      ? "Research state does not match the selected Subject. Refresh to retry." : null
  );
  const retainedDetail = !openingNoteDraft && ((observationSeed && selected) || editingNoteSubjectId === selectedSubjectId)
    && lastVerifiedDetail?.subject?.subject_id === selectedSubjectId ? lastVerifiedDetail : null;
  const subjectMissingFromLibrary = Boolean(!selected && retainedDetail);
  const visibleDetail = (!selected || detailSubject === undefined || mismatchedDetail) && retainedDetail
    ? retainedDetail : selectedDetail;
  const subjectReadError = detailError ?? (subjectMissingFromLibrary
    ? "The selected Research Subject is missing from the latest Library results. Refresh Research to verify it."
    : detailResult.loading ? "Checking Research Detail." : null);
  const refreshResearch = useCallback(() => {
    result.refresh();
    detailResult.refresh();
  }, [result.refresh, detailResult.refresh]);

  function selectSubject(subjectId: string) {
    if (selectedSubjectId !== subjectId && !confirmResearchDraftDiscard()) return false;
    if (noteThesisRequested) {
      if (!noteSubjects.some(subject => subject.subject_id === subjectId)) return false;
      openNoteThesisFor(subjectId);
      return;
    }
    const url = new URL(window.location.href);
    // Initial hash restoration retains the exact review context. A real switch
    // clears it before children mount or EntityBrowser writes the new hash.
    if (selectedSubjectId !== null && selectedSubjectId !== subjectId) {
      if (url.searchParams.get("draft_subject") === selectedSubjectId) {
        if (observationRevisionId) clearNoteThesisDraft(selectedSubjectId, observationRevisionId);
        url.searchParams.delete("draft_subject");
        setAutoOpenSeedSubjectId(null);
      }
      url.searchParams.delete("changes_baseline");
      url.searchParams.delete("change_id");
      url.searchParams.delete("changes_offset");
      for (const key of ["decision_id", "revision_id", "question_id", "question_version", "plan_id", "compare_plan_version"]) url.searchParams.delete(key);
    }
    setSelectedSubjectId(subjectId);
    if (url.searchParams.has("subject_id")) url.searchParams.set("subject_id", subjectId);
    url.hash = `subject-${subjectId}`;
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  }

  function clearSubjectFilters() {
    setQuery("");
    setStatus("ALL");
  }

  async function write(toolName: string, request: Dict, confirmation?: string): Promise<Dict> {
    setWriting(true);
    setWriteError(null);
    try {
      const response = await postApi<Dict>("/api/tools/invoke", { tool_name: toolName, arguments: { request }, confirmation });
      const envelope = assertEnvelopeSuccess(response);
      if (request.operation !== "thesis_revision") notifyConsole({ title: "Research Updated", message: "Refreshing durable Research state.", tone: "success" });
      return envelope;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Local write failed";
      if (request.operation !== "thesis_revision") setWriteError(message);
      throw cause;
    } finally {
      setWriting(false);
    }
  }

  function finishSubjectCreation(receipt: Dict, instrument: unknown) {
    const createdId = receipt.case_id;
    if (typeof createdId !== "string" || !createdId.startsWith("case_")) {
      throw new Error("Research Subject receipt could not be verified.");
    }
    try { sessionStorage.removeItem(creationSlot()); } catch { /* Storage can be unavailable. */ }
    setCreationKey(null);
    setCreationMissing(false);
    creationRequest.current = null;
    setQuery("");
    const url = new URL(window.location.href);
    url.hash = `subject-${createdId}`;
    for (const key of ["create", "draft", "instrument_id", "title"]) url.searchParams.delete(key);
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    if ((observationSeed?.ready || observationSeed?.source.coverage === "FULL")
      && observationSeed.source.instrument_id === instrument) {
      openNoteThesisFor(createdId);
    } else {
      setStatus("DRAFT");
      setSelectedSubjectId(createdId);
    }
    setSubjectEditor(false);
    subjectEditorTouchedRef.current = false;
    setSubjectEditorError(null);
    setWriteError(null);
    setSubjectDraft(EMPTY_SUBJECT_DRAFT);
    refreshResearch();
  }

  async function checkSubjectCreation() {
    if (!creationKey || creationLock.current) return;
    creationLock.current = true;
    setCheckingCreation(true);
    setCreationMissing(false);
    setSubjectEditorError(null);
    try {
      const result = asDict(await getJson(`/api/research/subject-creation-receipt?key=${encodeURIComponent(creationKey)}`));
      if (result.key !== creationKey) throw new Error("Receipt scope changed.");
      if (result.receipt === null) {
        setCreationMissing(true);
        if (!creationRequest.current && !subjectEditor) {
          if (observationSeed) setSubjectDraft(observationSeed.subject);
          setSubjectEditor(true);
        }
      }
      else {
        const receipt = asDict(result.receipt);
        finishSubjectCreation(receipt, receipt.primary_instrument_id);
      }
    } catch { setSubjectEditorError("Could not check the saved Research Subject. Try checking again."); }
    finally { creationLock.current = false; setCheckingCreation(false); }
  }

  async function createSubject() {
    if (creationLock.current || (creationKey && !creationMissing)) return;
    setSubjectEditorError(null);
    let request = creationRequest.current;
    if (!request) {
      const title = subjectDraft.title.trim();
      const summary = subjectDraft.summary.trim();
      const instrument = subjectDraft.instrument.trim();
      if (!title || !summary) { setSubjectEditorError("Title and summary are required."); return; }
      if ((subjectDraft.subjectType === "company" || subjectDraft.subjectType === "catalyst") && !instrument) { setSubjectEditorError("Primary Instrument ID is required for this Research Subject Type."); return; }
      if (!confirmResearchDraftDiscard()) return;
      const random = crypto.getRandomValues(new Uint8Array(16));
      const key = creationKey ?? `console-subject-create-${Array.from(random, byte => byte.toString(16).padStart(2, "0")).join("")}`;
      request = { operation: "create", case_type: subjectDraft.subjectType, title, summary, primary_instrument_id: instrument || null, topic_tags: splitList(subjectDraft.tags), linked_case_ids: splitList(subjectDraft.linkedSubjectIds), confirmed_by: "user", idempotency_key: key };
      creationRequest.current = request;
    }
    const key = String(request.idempotency_key);
    creationLock.current = true;
    setCreationKey(key);
    setCreationMissing(false);
    try { sessionStorage.setItem(creationSlot(), key); } catch { /* The request remains available in memory. */ }
    try {
      const response = await write("investment_case_manage", request, "investment_case_manage");
      finishSubjectCreation(asDict(response.data), request.primary_instrument_id);
    } catch (cause) {
      if (!creationKey && cause instanceof ResearchWriteRejected) {
        try { sessionStorage.removeItem(creationSlot()); } catch { /* Storage can be unavailable. */ }
        setCreationKey(null);
        creationRequest.current = null;
        setSubjectEditorError(cause.message);
      } else setSubjectEditorError("Save outcome is unconfirmed. Check the original Research Subject request.");
    } finally { creationLock.current = false; }
  }

  return (
    <ConsoleShell active="research" pageActions={<PageActionMenu ariaLabel="Research Page Actions" items={[
      { id: "create", primary: true, label: subjectEditor ? "Close Create" : "Create Research Subject", description: "Open the Research Subject editor", icon: <Plus aria-hidden="true" />, disabled: creationKey !== null, onSelect: () => { if (noteThesisRequested) stopNoteThesisRequest(); subjectEditorTouchedRef.current = true; setSubjectDraft(EMPTY_SUBJECT_DRAFT); setSubjectEditorError(null); setSubjectEditor((value) => !value); } },
      { id: "refresh", label: result.loading || detailResult.loading ? "Refreshing…" : "Refresh", description: "Reload durable Research data", icon: <RefreshCw aria-hidden="true" className={result.loading || detailResult.loading ? "spin" : undefined} />, disabled: result.loading || detailResult.loading, onSelect: () => { refreshResearch(); if (editingNoteSubjectId !== null) observationRead.refresh(); } },
    ]} />}>
      <DataBoundary loading={result.loading && result.data === null} error={result.data ? null : result.error}>
        {result.data && result.error ? <ErrorNote role="alert">Refresh failed; the last loaded view and your draft are preserved. {result.error}</ErrorNote> : null}
        <div className="research-page">
          <div className="research-master-detail">
            <aside className="research-index" aria-label="Research Library">
              <Card className="research-index-card">
                {writeError && <div className="inline-error research-library-feedback" role="alert">{writeError}</div>}
                {items.some((item) => item.summary?.available === false) ? <ErrorNote>Some Thesis summaries are unavailable. Open a Subject to inspect its current state.</ErrorNote> : null}
                <EntityBrowser
                  items={items}
                  filteredItems={filtered}
                  selectedId={selectedSubjectId}
                  getId={(item) => String(item.subject?.subject_id ?? "")}
                  onSelect={selectSubject}
                  autoSelect={!creationKey && !noteThesisRequested && !openingNoteDraft && !subjectMissingFromLibrary}
                  onClearSelection={() => { if (confirmResearchDraftDiscard()) setSelectedSubjectId(null); }}
                  hashToId={(hash) => hash.match(/^#subject-(case_.+)$/)?.[1] ?? hash.match(/^#case-(case_.+)$/)?.[1] ?? new URLSearchParams(window.location.search).get("subject_id")}
                  search={{ value: query, onChange: setQuery, label: "Text Filter", placeholder: "Title, instrument, tags, Thesis", ariaLabel: "Filter Research Subjects" }}
                  status={{ value: status, onChange: setStatus, label: "Status", ariaLabel: "Filter by Research Subject Status", options: [{ value: "ALL", label: "All (Including Archived)" }, ...SUBJECT_STATUSES.map((value) => ({ value: value.toUpperCase(), label: optionLabel(value) }))] }}
                  onClearFilters={clearSubjectFilters}
                  clearDisabled={!query && status === "ALL"}
                  filteredNotice={<div className="entity-filter-notice" role="status"><span>The current Research Subject is outside this filter.</span><Button type="button" onClick={clearSubjectFilters}>Show Current</Button></div>}
                  resultLabel={(count) => <><strong>{count}</strong> {count === 1 ? "Subject" : "Subjects"}</>}
                  emptyMessage={<Empty>No durable Research Subjects.</Empty>}
                  noMatchesMessage={<Empty>No Research Subjects match the current filters.</Empty>}
                  listAriaLabel="Filtered Research Subjects"
                  previousAriaLabel="Show Previous Research Subjects"
                  nextAriaLabel="Show Next Research Subjects"
                  rangeAriaLabel={(start, end, total) => `Showing Research Subjects ${start} through ${end} of ${total}`}
                  responsivePageSize={RESEARCH_PAGE_SIZE}
                  showRange={false}
                  hashKey="subject"
                  renderItem={(item, isSelected, select) => {
                    const researchSubject = item.subject ?? {};
                    const subjectId = String(researchSubject.subject_id ?? "");
                    const state = stateData(item) ?? {};
                    const thesisCount = item.summary ? item.summary.thesis_count ?? "—" : listOf<Dict>(state, "theses").length;
                    return <SelectableRow type="button" role="option" selected={isSelected} aria-selected={isSelected} disabled={noteThesisRequested && !noteSubjects.some(subject => subject.subject_id === subjectId)} id={`research-subject-${subjectId}`} className={`research-index-item ${isSelected ? "selected" : ""}`} onClick={() => select(subjectId)} key={subjectId}><span className="research-index-status"><Badge value={text(researchSubject.status, "UNKNOWN")} /></span><strong>{text(researchSubject.title, "Unnamed Research Subject")}</strong><small>{shortId(researchSubject.primary_instrument_id)} · {thesisCount} Thesis</small><time>{formatDate(researchSubject.updated_at)}</time></SelectableRow>;
                  }}
                />
              </Card>
            </aside>
            {creationKey && (!creationMissing || creationRequest.current) ? <Card title="Research Subject Save">
              <ErrorNote role="alert">{subjectEditorError}</ErrorNote>
              {creationMissing && <p>No saved Research Subject was found for this request.</p>}
              <ActionGroup>
                <ActionButton busy={checkingCreation} disabled={writing || noteReadBlocked} onClick={() => { void checkSubjectCreation(); }}>Check Saved Research Subject</ActionButton>
                {creationMissing && <Button onClick={() => { void createSubject(); }}>Retry Original Request</Button>}
              </ActionGroup>
            </Card> : subjectEditor && <SubjectEditor draft={subjectDraft} editing={false} busy={writing} error={subjectEditorError} onChange={(next) => { subjectEditorTouchedRef.current = true; setSubjectDraft(next); }} onCancel={() => { setSubjectEditor(false); if (creationKey) setCreationMissing(false); }} onSave={() => { void createSubject(); }} />}
            {subjectEditor && observationSeed ? <ObservationResearchSource seed={observationSeed} subjectInstrumentId={subjectDraft.instrument} thesisEditorOpen={false} planEditorOpen={false} actionsDisabled onUseThesis={() => undefined} onUsePlan={() => undefined} /> : null}
            <main className="research-detail" aria-live="polite">
              {observationRevisionId && observationRead.loading ? <Card className="research-observation-source-loading" kicker="REVIEW SOURCE" title="Loading Observation Review"><p className="card-note">Loading the exact Observation revision…</p></Card> : null}
              {!observationRead.loading && observationSeedError ? <ErrorNote role="alert">{observationSeedError} <Button onClick={observationRead.refresh}>Retry Original Note</Button></ErrorNote> : null}
              {noteThesisRequested ? <>
                {observationSeed && !noteInstrument && <ErrorNote role="alert">Drafting from a note requires a full revision and an exact Instrument.</ErrorNote>}
                {result.error && <ErrorNote role="alert">Research Subjects could not be read. <Button onClick={result.refresh}>Retry Research Library</Button></ErrorNote>}
                {resumeUnavailable &&
                  <ErrorNote role="alert">The previous draft’s Research Subject is no longer available for this note. <Button onClick={stopNoteThesisRequest}>Return to Research Library</Button></ErrorNote>}
                {(!noteThesisResumeId ? noteSubjects.length > 1 : resumeUnavailable && noteSubjects.length > 0) && <Card title="Choose a Research Subject">
                  {!noteThesisResumeId && <p>More than one Research Subject uses this note’s Instrument.</p>}
                  <ActionGroup>{noteSubjects.map(subject => <Button key={text(subject.subject_id)}
                    onClick={() => openNoteThesisFor(text(subject.subject_id))}>
                    {text(subject.title)} · {optionLabel(text(subject.status, "").toLowerCase())}
                  </Button>)}</ActionGroup>
                </Card>}
              </> : selected || retainedDetail ? <>
                {subjectMissingFromLibrary ? <ErrorNote role="alert">{subjectReadError} <Button type="button" onClick={refreshResearch}>Retry Research Library</Button></ErrorNote>
                  : detailError ? <ErrorNote role="alert">{detailError} <Button type="button" onClick={detailResult.refresh}>Retry Research Detail</Button></ErrorNote> : null}
                {openingNoteDraft && (detailError || noteDraftScopeChanged) && <ObservationResearchSource
                  seed={observationSeed} subjectInstrumentId={noteInstrument ?? ""} thesisEditorOpen={false}
                  planEditorOpen={false} actionsDisabled onUseThesis={() => undefined} onUsePlan={() => undefined}
                />}
                <DataBoundary loading={!visibleDetail && detailResult.loading} error={null}>
                  {noteDraftScopeChanged ? <ErrorNote role="alert">
                    The selected Research Subject has changed and is no longer eligible for this note.
                    <Button onClick={refreshResearch}>Retry Research Detail</Button>
                    <Button onClick={stopNoteThesisRequest}>Return to Research Library</Button>
                  </ErrorNote> : visibleDetail && !(openingNoteDraft && (subjectReadError || noteReadBlocked)) ? <ResearchSubjectDetail key={selectedSubjectId} item={visibleDetail} monitorData={monitorResult.data} monitorLoading={monitorResult.loading} onSelectSubject={selectSubject} onRefresh={refreshResearch} onWrite={write} busy={writing} observationSeed={subjectEditor ? null : observationSeed} autoOpenSeedThesis={openingNoteDraft} onSeedThesisOpened={() => setAutoOpenSeedSubjectId(null)} onNoteThesisEditingChange={setEditingNoteSubjectId} subjectReadError={subjectReadError} noteReadBlocked={noteReadBlocked} /> : null}
                </DataBoundary>
              </> : <Empty>Select a Research Subject above.</Empty>}
            </main>
          </div>
          {monitorResult.error && <div className="inline-error">Failed to read linked Monitors: {monitorResult.error}. The Research Subject remains available for viewing and editing.</div>}
        </div>
      </DataBoundary>
    </ConsoleShell>
  );
}

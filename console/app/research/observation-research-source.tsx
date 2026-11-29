"use client";

import { textTrimmed as text } from "../lib/coerce";
import type { ObservationResearchSeed } from "../lib/observation-research-draft";
import { ActionGroup, Badge, Card, Disclosure, ErrorNote, formatDate, shortId } from "../components/ui";
import { Button } from "../components/ui/controls";
import { OriginalNoteDisclosure } from "../components/original-note-reader";

type ObservationResearchSourceProps = {
  seed: ObservationResearchSeed | null;
  subjectInstrumentId: string;
  thesisEditorOpen: boolean;
  planEditorOpen: boolean;
  noteInEditor?: boolean;
  actionsDisabled?: boolean;
  onUseThesis: () => void;
  onUsePlan: () => void;
};

export function ObservationResearchSource({
  seed,
  subjectInstrumentId,
  thesisEditorOpen,
  planEditorOpen,
  noteInEditor = false,
  actionsDisabled = false,
  onUseThesis,
  onUsePlan,
}: ObservationResearchSourceProps) {
  if (!seed) return null;
  const sourceInstrumentId = text(seed.source.instrument_id, "");
  const instrumentMatches = Boolean(sourceInstrumentId && subjectInstrumentId && sourceInstrumentId === subjectInstrumentId);
  const canImport = Boolean(seed.ready && instrumentMatches && !actionsDisabled);
  const full = seed.source.coverage === "FULL";
  const canDraft = (full || seed.ready) && instrumentMatches && !actionsDisabled;
  const fullReviewText = "fullReviewText" in seed && typeof seed.fullReviewText === "string" ? seed.fullReviewText : "";
  return (
    <Card className="research-observation-source" kicker="REVIEW SOURCE" title="Create Thesis from Note">
      <div className="research-observation-source-meta">
        <div><span>Source Note</span><strong>{text(seed.source.title, "Untitled Note")}</strong><small>{shortId(seed.source.note_revision_id)} · v{seed.source.note_version} · {formatDate(seed.source.observed_at)}</small></div>
        <div><span>Analysis</span><strong>{text(seed.source.analysis_kind, "Unavailable")}</strong><small>{text(seed.source.model, "Model unavailable")} · {text(seed.source.provider, "Provider unavailable")}</small></div>
        <Badge value={instrumentMatches ? "INSTRUMENT MATCH" : "INSTRUMENT CHECK REQUIRED"} tone={instrumentMatches ? "good" : "warn"} />
      </div>
      {!instrumentMatches ? <ErrorNote>Imported fields are disabled until the Research Subject primary Instrument exactly matches {sourceInstrumentId || "the source Instrument"}.</ErrorNote> : null}
      {!seed.ready && <p>{full
        ? "Review the original note and write your judgment in the Thesis editor."
        : "A complete note is required to start a Thesis from this source."}</p>}
      {full && !noteInEditor && <OriginalNoteDisclosure key={seed.source.note_revision_id} revision={seed.source.note_revision_id} />}
      {seed.ready ? <>
        <section className="research-observation-source-section">
          <header><strong>USER Thesis Preview</strong><small>Editable seed; no candidate is submitted automatically.</small></header>
          <p>{text(seed.thesis.statement, "No USER Thesis statement was parsed.")}</p>
        </section>
        {seed.keyLevels.length > 0 ? <section className="research-observation-source-section"><header><strong>Key Level References</strong><small>Verify speaker, date, and role before use.</small></header><ul>{seed.keyLevels.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul></section> : null}
        {seed.otherViewpoints.length > 0 ? <section className="research-observation-source-section"><header><strong>Other Speaker References</strong><small>Context only; never copied into the USER Thesis statement.</small></header>{seed.otherViewpoints.map((item, index) => <p key={`${item.speaker}-${index}`}><strong>{item.speaker}</strong> · {item.summary}</p>)}</section> : null}
        {fullReviewText ? <Disclosure className="research-observation-source-details" title="Parsed Review Details" variant="compact"><pre>{fullReviewText}</pre></Disclosure> : null}
      </> : null}
      {seed.warnings.length > 0 ? <div className="research-observation-source-warnings"><strong>Source Warnings</strong>{seed.warnings.map((warning, index) => <p key={`${warning}-${index}`}>{warning}</p>)}</div> : null}
      <ActionGroup className="research-observation-source-actions">
        <Button type="button" disabled={!canDraft || thesisEditorOpen} onClick={onUseThesis}>
          {thesisEditorOpen ? "Thesis Editor Open" : seed.ready ? "Use Review in Thesis" : "Draft Thesis from Note"}
        </Button>
        <Disclosure title="Optional Trade Plan" variant="compact">
          <p>Use this when you want to specify position size, budget and execution conditions.</p>
          <Button type="button" disabled={!canImport || planEditorOpen} onClick={onUsePlan}>{planEditorOpen ? "Plan Editor Open" : "Use Review in Plan Draft"}</Button>
        </Disclosure>
      </ActionGroup>
    </Card>
  );
}

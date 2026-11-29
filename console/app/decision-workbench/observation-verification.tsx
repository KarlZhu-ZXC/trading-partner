"use client";

import { useEffect, useRef, useState } from "react";
import { Badge, Button, Disclosure, ErrorNote, formatDate } from "../components/ui";
import { NoteAccountContext, useNoteAccountContext } from "../components/note-account-context";
import { listOf, useApi } from "../lib/api";
import { asObject, textStringified as text } from "../lib/coerce";
import { comparisonResearchState, exactThesisRevision, sourceComparisons } from "../lib/observation-verification";
import styles from "../styles/observation-verification.module.css";

type Dict = Record<string, unknown>;
const GAP = {
  NO_CITATIONS: "This draft has no source references. Check the full note before relying on it.",
  SOURCE_UNAVAILABLE: "A referenced passage is missing or ambiguous in this revision.",
  AUTHOR_MISMATCH: "A referenced passage has a different author. It is withheld from this comparison.",
};

function CurrentTheses({ subjectId, instrumentId }: { subjectId: string; instrumentId: string }) {
  const request = useApi<Dict>(`/api/research?scope=subject&subject_id=${encodeURIComponent(subjectId)}`);
  const state = !request.loading && !request.error ? comparisonResearchState(request.data, subjectId, instrumentId) : null;
  const theses = listOf<Dict>(state, "theses").filter(thesis => text(thesis.status).toUpperCase() !== "ARCHIVED");
  return <section aria-label="Current Thesis Comparison" className={styles.thesis}>
    <header className={styles.columnHeading}><h4>Current Thesis</h4><span>Confirmed judgment</span></header>
    <p className={styles.context}>Saved judgment for this Research Subject. It does not establish the reason for an earlier trade.</p>
    {request.loading ? <p role="status">Loading current Thesis…</p> : !state ? <ErrorNote>Current judgment could not be verified for this note and Research Subject.</ErrorNote> : <>
      {theses.length === 0 && <p>No current Thesis is recorded. A note or trade does not require one.</p>}
      {theses.map((thesis, index) => {
        const revision = exactThesisRevision(thesis, state);
        return <article className={styles.thesisEntry} key={text(thesis.thesis_id, String(index))}>
          <h5>{text(thesis.title)}</h5>
          <p><Badge value={text(thesis.status).toUpperCase()} /> · {text(thesis.role).toUpperCase()} · v{text(thesis.current_revision_no)}</p>
          {revision ? <>
            <p className={styles.passage}>{text(revision.statement)}</p>
            <Disclosure title="Thesis Rationale and Invalidation" variant="compact">
              <p className={styles.passage}>{text(revision.rationale)}</p>
              <p className={styles.passage}>{text(revision.invalidation_check_note)}</p>
              <p>Confirmed {formatDate(revision.confirmed_at)}</p>
            </Disclosure>
          </> : <ErrorNote>The exact Thesis revision is unavailable. No other revision is substituted.</ErrorNote>}
        </article>;
      })}
    </>}
    <Button disabled={request.loading} onClick={request.refresh}>Reload Current Thesis</Button>
  </section>;
}

function ComparisonAccounts({ revisionId, instrumentId }: { revisionId: string; instrumentId: string }) {
  const { reload, ...accounts } = useNoteAccountContext(revisionId, instrumentId);
  return <>
    <NoteAccountContext {...accounts} />
    <Button disabled={accounts.loading} onClick={reload}>Reload Saved Trades and Holdings</Button>
  </>;
}

export function ObservationVerification({ revision, interpretation, instrumentId, subjectId }: {
  revision: Dict; interpretation: Dict; instrumentId: string; subjectId: string | null;
}) {
  const [open, setOpen] = useState(false);
  const comparisonRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) comparisonRef.current?.scrollIntoView({ block: "start" });
  }, [open]);
  const comparisons = sourceComparisons(revision, interpretation);
  const payload = comparisons !== null ? asObject(interpretation.payload) : {};
  const revisionId = text(revision.note_revision_id, "");
  if (revision.coverage !== "FULL" || !revisionId) return null;
  return <div ref={comparisonRef} className={styles.anchor}><Disclosure title="Check Interpretation, Thesis and Trades" onToggle={setOpen}>
    {open && <section aria-label="Note Verification" className={styles.root}>
      <p className={styles.context}>Note v{text(revision.version)} · observed {formatDate(revision.observed_at)}. Compare source passages, the draft and current saved judgment. Formal review remains a separate action.</p>
      <div className={styles.comparison}>
        <section aria-label="Draft and Cited Sources" className={styles.sourcesAndDrafts}>
          <div className={styles.headings}><header className={styles.columnHeading}><h4>Original Passages</h4><span>Exact note revision</span></header><header className={styles.columnHeading}><h4>Interpretation</h4><span>Draft · awaiting your review</span></header></div>
          {comparisons === null || comparisons.length === 0 ? <p className={styles.empty}>No source-linked interpretation is available for this exact revision. The full source remains readable below.</p> : comparisons.map(({ viewpoint, sources, gaps }, index) => <article className={styles.viewpoint} key={index} aria-label={`Viewpoint ${index + 1}`}>
            <div className={styles.source}>
              <span className={styles.mobileLabel}>Original passage</span>
              {gaps.map(gap => <ErrorNote key={gap}>{GAP[gap]}</ErrorNote>)}
              {sources.map(source => <blockquote key={String(source.ordinal)}>
                <p className={styles.attribution}>{text(source.section_date, "Date not recorded")} · {text(source.speaker_label)}</p>
                <div className={styles.passage}>{text(source.body)}</div>
              </blockquote>)}
            </div>
            <div className={styles.draft}>
              <span className={styles.mobileLabel}>Interpretation draft</span>
              <Badge value={viewpoint.speaker_kind === "USER" ? "OWNER DRAFT" : "QUOTED VIEWPOINT"} />
              <h5>{text(viewpoint.speaker_label)} · {text(viewpoint.holding_horizon, "Horizon unavailable")}</h5>
              <p className={styles.passage}>{text(viewpoint.summary)}</p>
              <p className={styles.passage}>{text(viewpoint.structure, "")}</p>
            </div>
          </article>)}
          <p className={styles.context}>A citation locates text; it does not establish that the draft is correct.</p>
          {([['contradictions', 'Conflicting Points'], ['missing_evidence', 'Missing Evidence']] as const).map(([key, label]) => listOf<string>(payload, key).length > 0 && <section className={styles.gaps} key={key}><h5>{label}</h5><ul>{listOf<string>(payload, key).map((value, index) => <li key={index}>{value}</li>)}</ul></section>)}
        </section>
        {subjectId && instrumentId ? <CurrentTheses key={subjectId} subjectId={subjectId} instrumentId={instrumentId} /> : <section aria-label="Current Thesis Comparison" className={styles.thesis}><header className={styles.columnHeading}><h4>Current Thesis</h4><span>Confirmed judgment</span></header><p className={styles.context}>Choose the exact Research Subject when several match. If none exists, you can still compare the note with saved trades and holdings.</p></section>}
      </div>
      {instrumentId ? <ComparisonAccounts key={revisionId} revisionId={revisionId} instrumentId={instrumentId} /> : <p>No exact Instrument mapping is available; account matches are not inferred from the title.</p>}
    </section>}
  </Disclosure></div>;
}

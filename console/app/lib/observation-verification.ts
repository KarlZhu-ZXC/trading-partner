type Dict = Record<string, unknown>;
const record = (value: unknown): Dict => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Dict : {};
const rows = (value: unknown): Dict[] => Array.isArray(value) ? value.map(record) : [];
const nonempty = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

export type SourceComparison = {
  viewpoint: Dict;
  sources: Dict[];
  gaps: ("NO_CITATIONS" | "SOURCE_UNAVAILABLE" | "AUTHOR_MISMATCH")[];
};

/** Locate citations only inside the exact interpreted revision; this does not grade meaning. */
export function sourceComparisons(revision: Dict, interpretation: Dict): SourceComparison[] | null {
  if (revision.coverage !== "FULL" || !nonempty(revision.note_revision_id)
    || interpretation.note_revision_id !== revision.note_revision_id || interpretation.status !== "SUCCEEDED") return null;
  const blocks = rows(revision.blocks);
  return rows(record(interpretation.payload).viewpoints).map(viewpoint => {
    const sources: Dict[] = [];
    const gaps = new Set<SourceComparison["gaps"][number]>();
    const ordinals = Array.isArray(viewpoint.source_block_ordinals) ? viewpoint.source_block_ordinals : [];
    if (ordinals.length === 0) gaps.add("NO_CITATIONS");
    for (const ordinal of new Set(ordinals)) {
      const matches = blocks.filter(block => block.ordinal === ordinal);
      if (!Number.isSafeInteger(ordinal) || (ordinal as number) < 0 || matches.length !== 1 || !nonempty(matches[0].body)) {
        gaps.add("SOURCE_UNAVAILABLE"); continue;
      }
      const block = matches[0];
      if (!nonempty(viewpoint.speaker_label) || !["USER", "NAMED_PERSON"].includes(String(viewpoint.speaker_kind))
        || block.speaker_label !== viewpoint.speaker_label || block.speaker_kind !== viewpoint.speaker_kind) {
        gaps.add("AUTHOR_MISMATCH"); continue;
      }
      sources.push(block);
    }
    return { viewpoint, sources, gaps: [...gaps] };
  });
}

/** Reject a stale or unrelated response before displaying any judgment beside a note. */
export function comparisonResearchState(response: unknown, subjectId: string, instrumentId: string): Dict | null {
  const item = rows(record(response).subjects).find(row => record(row.subject).subject_id === subjectId);
  const envelope = record(item?.state);
  const state = record(envelope.data);
  const subject = record(state.subject ?? state.case);
  return envelope.ok === true && nonempty(subjectId) && nonempty(instrumentId)
    && subject.subject_id === subjectId && subject.primary_instrument_id === instrumentId ? state : null;
}

export function exactThesisRevision(thesis: Dict, state: Dict): Dict | null {
  const subject = record(state.subject ?? state.case);
  const matches = rows(state.latest_revisions).filter(revision =>
    nonempty(thesis.thesis_id) && nonempty(thesis.latest_revision_id)
    && revision.thesis_id === thesis.thesis_id && revision.revision_id === thesis.latest_revision_id
    && revision.subject_id === subject.subject_id && thesis.subject_id === subject.subject_id
    && revision.revision_no === thesis.current_revision_no);
  return matches.length === 1 ? matches[0] : null;
}

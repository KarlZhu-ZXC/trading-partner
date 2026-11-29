import { asObject } from "./coerce";

type AssumptionDraft = { statement: string; basis: string; falsifiability: string };
type InvalidationDraft = { description: string; observable: string; severity: string };
export type ThesisDraft = {
  title: string;
  statement: string;
  rationale: string;
  confidenceBand: string;
  rating: string;
  invalidationCheckNote: string;
  thesisRole: string;
  thesisStatus: string;
  parentThesisId: string;
  rivalThesisIds: string[];
  baseRevisionNo: number | null;
  assumptions: AssumptionDraft[];
  invalidations: InvalidationDraft[];
};

const slot = "trading-partner:note-thesis-draft:v1";
const textFields = ["title", "statement", "rationale", "confidenceBand", "rating", "invalidationCheckNote",
  "thesisRole", "thesisStatus", "parentThesisId"] as const;
const editableFields = [...textFields, "rivalThesisIds", "assumptions", "invalidations"] as const;
type DraftChanges = Partial<Pick<ThesisDraft, (typeof editableFields)[number]>>;
const isText = (value: unknown): value is string => typeof value === "string";
const validRows = (value: unknown, fields: string[]) =>
  Array.isArray(value) && value.every(row => fields.every(field => isText(asObject(row)[field])));

function readSlot(subjectId: string, revisionId: string) {
  const record = asObject(JSON.parse(sessionStorage.getItem(slot) ?? "null"));
  return record.subjectId === subjectId && record.revisionId === revisionId ? record : null;
}

export function restoreNoteThesisDraft(subjectId: string, revisionId: string, baseline: ThesisDraft): ThesisDraft {
  try {
    const record = readSlot(subjectId, revisionId);
    if (!record) return baseline;
    if (typeof record.savedAt !== "number" || Date.now() - record.savedAt > 86_400_000) {
      sessionStorage.removeItem(slot);
      return baseline;
    }
    const changes = asObject(record.changes);
    const draft = { ...baseline };
    for (const field of textFields) {
      const value = changes[field];
      if (isText(value)) draft[field] = value;
    }
    if (Array.isArray(changes.rivalThesisIds) && changes.rivalThesisIds.every(isText)) {
      draft.rivalThesisIds = changes.rivalThesisIds;
    }
    if (validRows(changes.assumptions, ["statement", "basis", "falsifiability"])) {
      draft.assumptions = changes.assumptions as AssumptionDraft[];
    }
    if (validRows(changes.invalidations, ["description", "observable", "severity"])) {
      draft.invalidations = changes.invalidations as InvalidationDraft[];
    }
    return draft;
  } catch { return baseline; }
}

export function clearNoteThesisDraft(subjectId: string, revisionId: string) {
  try {
    if (readSlot(subjectId, revisionId)) sessionStorage.removeItem(slot);
    return true;
  } catch { return false; }
}

export function rememberNoteThesisDraft(subjectId: string, revisionId: string, baseline: ThesisDraft, draft: ThesisDraft) {
  // Keep the user's changed form fields in this tab; the original note is read again by revision.
  const changes: DraftChanges = Object.fromEntries(editableFields.flatMap(field =>
    JSON.stringify(draft[field]) === JSON.stringify(baseline[field]) ? [] : [[field, draft[field]]]));
  if (Object.keys(changes).length === 0) return clearNoteThesisDraft(subjectId, revisionId);
  try {
    sessionStorage.setItem(slot, JSON.stringify({ subjectId, revisionId, savedAt: Date.now(), changes }));
    return true;
  } catch { return false; }
}

"use client";

import { useState } from "react";
import { ActionGroup, Button, Disclosure, Empty, ErrorNote, FormField, Select, formatDate } from "../components/ui";
import { listOf, useApi } from "../lib/api";
import { asObject, textDash as text } from "../lib/coerce";
import { matchesExecutionDecision } from "../lib/execution-review";

type Row = Record<string, unknown>;
export type PriorDecisionReference = { id: string; subjectId: string; title?: string; firstSeenAt?: string; fromReminder?: boolean };

export function PriorDecisionPicker({ subjectId, prior, locked, onChange }: {
  subjectId: string; prior: PriorDecisionReference | null; locked: boolean;
  onChange: (value: PriorDecisionReference | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState("");
  const subjectPath = `/api/research/${encodeURIComponent(subjectId)}`;
  const choices = useApi<{ data: Row }>(`${subjectPath}/evidence-links`, { enabled: open });
  const list = choices.data?.data;
  const scopeReady = list?.subject_id === subjectId && Array.isArray(list.decisions);
  const rows = scopeReady ? listOf<Row>(list, "decisions").filter(row =>
    typeof row?.decision_id === "string" && row.decision_id.startsWith("decision_")) : [];
  const candidate = rows.find(row => row.decision_id === selected);
  const replay = useApi<{ data: Row }>(`${subjectPath}/decisions/${encodeURIComponent(selected)}/replay`, {
    enabled: open && Boolean(candidate) && selected !== prior?.id,
  });
  const original = replay.data?.data;
  const verified = candidate && original && !replay.loading && !replay.error
    && matchesExecutionDecision(original, subjectId, selected);
  return <Disclosure title="Link an Earlier Decision" className="journal-capture-wide" variant="compact"
    meta={prior?.title} onToggle={setOpen}>
    {open && <>
      {choices.loading ? <p role="status">Reading saved Decisions for this Research Subject…</p>
        : choices.error || !scopeReady ? <><ErrorNote>Earlier Decisions could not be loaded.</ErrorNote><Button onClick={choices.refresh}>Retry Earlier Decisions</Button></>
        : rows.length === 0 ? <Empty>No earlier Decision is available in this scope.</Empty>
        : <FormField label="Earlier Decision"><Select disabled={locked} value={selected} onChange={event => setSelected(event.target.value)}>
          <option value="">Choose an earlier Decision to review</option>
          {rows.map(row => <option key={text(row.decision_id)} value={text(row.decision_id)}>{text(row.title)} · {formatDate(row.decided_at)}</option>)}
        </Select></FormField>}
      {scopeReady && asObject(list.coverage).decisions === "PARTIAL" && <p>Only part of this Subject's Decision history is available here.</p>}
      {candidate && selected !== prior?.id && (replay.loading ? <p role="status">Reading the selected Decision…</p>
        : !verified ? <><ErrorNote>The selected Decision could not be verified.</ErrorNote><Button onClick={replay.refresh}>Retry Selected Decision</Button></>
        : <><p><strong>{text(original.title)}</strong> · {formatDate(original.cutoff)}</p><p>{text(original.rationale)}</p>
          <Button disabled={locked} onClick={() => onChange({ id: selected, subjectId, title: text(original.title, text(candidate.title)) })}>Use as Earlier Decision</Button></>)}
      {prior && <ActionGroup><span>Linked in this draft · {prior.title}</span><Button disabled={locked} onClick={() => { setSelected(""); onChange(null); }}>Remove Earlier Decision</Button></ActionGroup>}
    </>}
  </Disclosure>;
}

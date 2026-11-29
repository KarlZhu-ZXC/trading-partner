"use client";

import { useEffect, useRef, useState } from "react";
import { getJson } from "../lib/api";
import { asObject } from "../lib/coerce";
import { Button, Disclosure, ErrorNote } from "../components/ui";

export function NoteDecisionConclusion({ revision, journalId, disabled, occupied, onUse }: {
  revision: string; journalId: string; disabled: boolean; occupied: boolean; onUse: (text: string) => void;
}) {
  const [body, setBody] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  async function read() {
    if (busy) return;
    setBusy(true); setError(null); setBody(null);
    try {
      let offset = 0;
      let complete = "";
      // Conclusions are bounded at 20,000 characters; never import a partial page.
      for (let page = 0; page < 20; page++) {
        const response = asObject(await getJson(`/api/note-desk/${encodeURIComponent(revision)}?include_content=true&include_portfolio=false&journal_id=${encodeURIComponent(journalId)}&text_offset=${offset}`));
        if (!alive.current) return;
        const data = asObject(response.data), content = asObject(data.discussion_content);
        if (data.note_revision_id !== revision || content.note_revision_id !== revision || content.journal_id !== journalId
          || content.text_offset !== offset || content.authored_by !== "user" || typeof content.text !== "string") throw new Error();
        complete += content.text;
        if (Array.from(complete).length > 20000) throw new Error();
        if (content.next_text_offset === null) { setBody(complete); return; }
        if (!Number.isInteger(content.next_text_offset) || Number(content.next_text_offset) !== offset + Array.from(content.text).length || !content.text.length) throw new Error();
        offset = Number(content.next_text_offset);
      }
      throw new Error();
    } catch { if (alive.current) setError("The complete saved conclusion could not be verified for this exact note version. Your reason has not changed."); }
    finally { if (alive.current) setBusy(false); }
  }
  return <section aria-label="Saved Conclusion Handoff" className="journal-capture-wide">
    <p>Your saved conclusion can become the starting point for this Decision. Read it, then choose whether to use it.</p>
    <Button disabled={disabled || busy} onClick={() => { void read(); }}>{busy ? "Reading Saved Conclusion…" : "Read Conclusion for Decision"}</Button>
    <ErrorNote>{error}</ErrorNote>
    {body !== null && <>
      <Disclosure title="Saved Conclusion Preview"><p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{body}</p></Disclosure>
      <Button disabled={disabled || occupied || !body.trim()} onClick={() => onUse(`${body}\n\nSource conclusion: ${journalId}\nSource note revision: ${revision}`)}>Use as Decision Reason</Button>
      {occupied && <p>Your current reason is retained. Clear it explicitly before importing this conclusion.</p>}
    </>}
  </section>;
}

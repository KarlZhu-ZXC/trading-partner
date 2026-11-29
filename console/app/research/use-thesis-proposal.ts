import { useEffect, useRef, useState } from "react";
import { getJson } from "../lib/api";
import { asObject } from "../lib/coerce";

type Fields = Record<string, unknown>;
type Receipt = { candidate_id: string; status: string; revision_id?: string };
type Attempt = { key: string; request: Fields };
const proposalKey = /^console-thesis-propose-(?:[0-9a-f]{32}|[0-9]{13}-[a-z0-9]{8})$/u;

export class ResearchWriteRejected extends Error {}

function receipt(value: unknown): Receipt {
  const { candidate_id, status, revision_id } = asObject(value);
  if (typeof candidate_id !== "string" || !candidate_id.startsWith("run_")
    || typeof status !== "string" || !["proposed", "confirmed", "rejected", "withdrawn", "expired"].includes(status)) {
    throw new Error("The saved candidate could not be verified.");
  }
  if (revision_id !== undefined && (status !== "confirmed" || typeof revision_id !== "string" || !revision_id.startsWith("rev_"))) {
    throw new Error("The confirmed revision could not be verified.");
  }
  return { candidate_id, status, ...(revision_id ? { revision_id } : {}) };
}

export function useThesisProposal(
  subjectId: string,
  propose: (request: Fields) => Promise<Fields>,
  onSaved: (reviewCandidateId?: string) => void,
) {
  const slot = `trading-partner:thesis-proposal:${subjectId}`;
  const [key, setKey] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [working, setWorking] = useState(false);
  const [saved, setSaved] = useState<Receipt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [storageWarning, setStorageWarning] = useState(false);
  const attempt = useRef<Attempt | null>(null);
  const locked = useRef(false);

  useEffect(() => {
    try {
      const marker = sessionStorage.getItem(slot);
      if (marker && proposalKey.test(marker)) setKey(marker);
    }
    catch { setStorageWarning(true); }
    setReady(true);
  }, [slot]);

  function release(id: string) {
    try { if (sessionStorage.getItem(slot) === id) sessionStorage.removeItem(slot); }
    catch { setStorageWarning(true); }
    setKey(null);
    attempt.current = null;
    setNotFound(false);
  }

  function finish(id: string, result: Receipt, submitted: boolean) {
    if (result.status === "confirmed" && !result.revision_id) {
      setError("The proposal is confirmed. Its exact Thesis revision is unavailable. Check the saved proposal again.");
      return;
    }
    release(id);
    setSaved(result);
    onSaved(submitted && result.status === "proposed" ? result.candidate_id : undefined);
  }

  function watchConfirmation(id: unknown) {
    if (typeof id !== "string" || !proposalKey.test(id) || (key && key !== id)) return;
    setKey(id);
    setSaved(null);
    setNotFound(false);
    try { sessionStorage.setItem(slot, id); } catch { setStorageWarning(true); }
    return () => release(id);
  }

  async function send(fields?: Fields) {
    if (!ready || locked.current || (fields && key)) return;
    let current = attempt.current;
    if (fields) {
      const random = crypto.getRandomValues(new Uint8Array(16));
      const id = `console-thesis-propose-${Array.from(random, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
      current = { key: id, request: { ...fields, idempotency_key: id } };
      attempt.current = current;
      setKey(id);
      try { sessionStorage.setItem(slot, id); } catch { setStorageWarning(true); }
    }
    if (!current) return;
    locked.current = true;
    setWorking(true); setError(null); setSaved(null); setNotFound(false);
    try {
      const envelope = await propose(current.request);
      const data = asObject(envelope.data);
      if (envelope.ok !== true || data.idempotency_key !== current.key || data.subject_id !== subjectId
        || data.kind !== "thesis_revision" || data.thesis_id !== current.request.thesis_id) {
        throw new Error("Unexpected candidate receipt.");
      }
      finish(current.key, receipt(data), true);
    } catch (cause) {
      if (fields && cause instanceof ResearchWriteRejected) {
        release(current.key);
        setError(cause.message);
      } else setError("Save outcome is unconfirmed. Check the original proposal before submitting again.");
    } finally { locked.current = false; setWorking(false); }
  }

  async function check() {
    if (!key || locked.current) return;
    locked.current = true;
    setWorking(true); setError(null); setNotFound(false);
    try {
      const result = asObject(await getJson(`/api/research/${encodeURIComponent(subjectId)}/thesis-proposal-receipt?key=${encodeURIComponent(key)}`));
      if (result.subject_id !== subjectId || result.key !== key) throw new Error("Receipt scope mismatch.");
      if (result.receipt === null) setNotFound(true);
      else finish(key, receipt(result.receipt), false);
    } catch { setError("Unable to verify the saved proposal. Check again when Research is available."); }
    finally { locked.current = false; setWorking(false); }
  }

  return {
    ready, working, pending: key !== null, saved, error, notFound, storageWarning,
    isPending: (id: unknown) => key !== null && id === key,
    canRetry: attempt.current !== null && notFound,
    send, check, watchConfirmation,
    dismissReceipt: (candidateId: unknown) => setSaved((current) => current?.candidate_id === candidateId ? null : current),
    clear: () => { if (key && notFound && !locked.current) release(key); },
  };
}

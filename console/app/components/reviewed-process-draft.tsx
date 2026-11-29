"use client";

import { useEffect, useRef, useState } from "react";
import { offerReviewedDraft } from "../lib/technical-explanation";
import { Button, Textarea } from "./ui";

export function ReviewedProcessDraft({ prompt }: { prompt: string }) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), [prompt]);

  async function offer() {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    const result = await offerReviewedDraft(prompt, controller.signal, "process");
    if (controller.signal.aborted) return;
    setBusy(false);
    const responses = {
      accepted: "Draft ready in Copilot. Review the text and model, then choose Send.",
      occupied: "Copilot has existing work. The reviewed material remains here for copying or retry.",
      unavailable: "Copilot is unavailable. The material remains here for manual review or an external conversation.",
    };
    setMessage(responses[result]);
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt);
      setMessage("Selected material copied.");
    } catch {
      setMessage("Select and copy the preview text.");
    }
  }

  return <>
    <Textarea readOnly aria-label="Selected Review Materials" rows={9} value={prompt} />
    <Button disabled={busy} onClick={() => { void offer(); }}>Prefill Copilot Draft</Button>{" "}
    <Button onClick={() => { void copy(); }}>Copy for External Discussion</Button>
    {message && <p role="status">{message}</p>}
  </>;
}

"use client";

import { useState } from "react";
import { prospectiveQuestion } from "../lib/research-question-templates";
import { Button, Disclosure, FormField, Input, Textarea } from "../components/ui";

export function ProspectiveQuestion({ busy, replacing, apply }: {
  busy: boolean; replacing: boolean;
  apply: (fields: { text: string; evidenceRequirements: string; dueAt: string }) => void;
}) {
  const [event, setEvent] = useState(""), [probability, setProbability] = useState("");
  const [deadline, setDeadline] = useState(""), [rule, setRule] = useState("");
  const fields = prospectiveQuestion(event, probability, deadline, rule, Date.now());
  return <Disclosure title="Prepare a Probability Question" variant="compact">
    <div className="research-form-grid">
      <FormField label="Event to Observe" required><Textarea required disabled={busy} maxLength={900} value={event} onChange={e => setEvent(e.target.value)} /></FormField>
      <FormField label="Prior Probability (%)" required><Input required disabled={busy} inputMode="decimal" value={probability} onChange={e => setProbability(e.target.value)} /></FormField>
      <FormField label="Observation Deadline (UTC)" required><Input required disabled={busy} type="date" value={deadline} onChange={e => setDeadline(e.target.value)} /></FormField>
      <FormField label="Rule for Resolving the Event" required><Textarea required disabled={busy} maxLength={900} value={rule} onChange={e => setRule(e.target.value)} /></FormField>
    </div>
    <p>Enter 0–100% and a future deadline. The confirmed question keeps the original terms. Use dated sources to review the outcome.</p>
    <Button disabled={busy || !fields} onClick={() => {
      const current = prospectiveQuestion(event, probability, deadline, rule, Date.now());
      if (current) apply(current);
    }}>{replacing ? "Replace Draft Question, Evidence Requirements and Deadline" : "Use Forecast in Question Draft"}</Button>
  </Disclosure>;
}

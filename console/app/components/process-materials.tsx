"use client";

import { useState } from "react";
import type { ReplayWindow } from "../lib/decision-archive";
import type { ProcessDecision, ProcessRow } from "../lib/investment-process";
import { processMaterials, processPrompt, type ProcessQuestion } from "../lib/process-materials";
import { originalPeriodReviewHref } from "./original-period-review";
import { ReviewedProcessDraft } from "./reviewed-process-draft";
import { Disclosure, FormField, Input, Select, TextLink } from "./ui";

export function ProcessMaterials({ decision, replay, reviews, window, readAt }: {
  decision: ProcessDecision; replay: ProcessRow; reviews: ProcessRow[]; window: ReplayWindow; readAt: string;
}) {
  const [question, setQuestion] = useState<ProcessQuestion>("chronology");
  const [selection, setSelection] = useState<{ keys: string[]; changed: boolean }>({ keys: [], changed: false });
  const options = processMaterials(decision, replay, reviews, window, readAt)
    .map(item => ({ ...item, key: JSON.stringify([item.id, item.lines]) }));
  const availableKeys = new Set(options.map(item => item.key));
  const validKeys = selection.keys.filter(key => availableKeys.has(key));
  const selected = options.filter(item => selection.keys.includes(item.key));
  if (validKeys.length !== selection.keys.length) {
    setSelection({ keys: validKeys, changed: true });
  }
  const prompt = processPrompt(question, selected, window, decision, readAt);
  if (!options.length) return null;
  return <Disclosure title="Prepare Review Materials" variant="compact">
    <FormField label="Discussion Task"><Select value={question} onChange={e => setQuestion(e.target.value as ProcessQuestion)}>
      <option value="chronology">Reconstruct the chronology</option><option value="differences">Examine execution differences</option><option value="review">Draft my review</option>
    </Select></FormField>
    {selection.changed && <p role="status">Some selected references changed. Review the updated sources before selecting them again.</p>}
    {options.map(item => <div key={item.id}>
      <label><Input type="checkbox" checked={selection.keys.includes(item.key)}
        onChange={e => setSelection({
          keys: e.target.checked ? [...selection.keys, item.key] : selection.keys.filter(key => key !== item.key),
          changed: false,
        })} /> {item.label}</label>
      {item.review && selection.keys.includes(item.key) && <>{" · "}<TextLink
        href={originalPeriodReviewHref({ ...item.review, cutoff: readAt })} target="_blank" rel="noopener">
        Read Period Review v{item.review.version} in New Tab
      </TextLink></>}
    </div>)}
    {prompt && <>
      <p>The preview contains selected record references and times. Copilot starts this review in an empty conversation when you send it.</p>
      <ReviewedProcessDraft key={prompt} prompt={prompt} />
    </>}
  </Disclosure>;
}

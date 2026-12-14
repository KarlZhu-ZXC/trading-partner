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
  return <Disclosure title="准备复核材料" variant="compact">
    <FormField label="讨论任务"><Select value={question} onChange={e => setQuestion(e.target.value as ProcessQuestion)}>
      <option value="chronology">重建时间线</option><option value="differences">检查执行差异</option><option value="review">草拟我的复核</option>
    </Select></FormField>
    {selection.changed && <p role="status">部分选定的参考文献已变更。在再次选择之前，请先复核更新后的来源。</p>}
    {options.map(item => <div key={item.id}>
      <label><Input type="checkbox" checked={selection.keys.includes(item.key)}
        onChange={e => setSelection({
          keys: e.target.checked ? [...selection.keys, item.key] : selection.keys.filter(key => key !== item.key),
          changed: false,
        })} /> {item.label}</label>
      {item.review && selection.keys.includes(item.key) && <>{" · "}<TextLink
        href={originalPeriodReviewHref({ ...item.review, cutoff: readAt })} target="_blank" rel="noopener">
        阅读周期复核 v{item.review.version} 在新标签页
      </TextLink></>}
    </div>)}
    {prompt && <>
      <p>预览包含选定的记录引用和时间。当您发送它时，Copilot 将在空对话中启动此复核。</p>
      <ReviewedProcessDraft key={prompt} prompt={prompt} />
    </>}
  </Disclosure>;
}

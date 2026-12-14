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
  return <Disclosure title="准备一个概率问题" variant="compact">
    <div className="research-form-grid">
      <FormField label="需观察事件" required><Textarea required disabled={busy} maxLength={900} value={event} onChange={e => setEvent(e.target.value)} /></FormField>
      <FormField label="先验概率（%）" required><Input required disabled={busy} inputMode="decimal" value={probability} onChange={e => setProbability(e.target.value)} /></FormField>
      <FormField label="观察截止时间（UTC）" required><Input required disabled={busy} type="date" value={deadline} onChange={e => setDeadline(e.target.value)} /></FormField>
      <FormField label="事件处理规则" required><Textarea required disabled={busy} maxLength={900} value={rule} onChange={e => setRule(e.target.value)} /></FormField>
    </div>
    <p>输入 0–100% 及一个未来截止日期。确认的问题保持原有条款。使用有日期的来源来复核结果。</p>
    <Button disabled={busy || !fields} onClick={() => {
      const current = prospectiveQuestion(event, probability, deadline, rule, Date.now());
      if (current) apply(current);
    }}>{replacing ? "替换草稿问题、证据要求及截止日期" : "在问题草稿中使用预测"}</Button>
  </Disclosure>;
}

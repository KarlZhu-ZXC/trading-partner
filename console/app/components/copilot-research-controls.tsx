"use client";

import { Disclosure, FormField, Input, Select } from "./ui";
import type { CopilotResearchConfig } from "../lib/agent-api";

export function CopilotResearchControls({ config, disabled, onChange }: {
  config: CopilotResearchConfig; disabled: boolean; onChange: (config: CopilotResearchConfig) => void;
}) {
  return <>
              <FormField label="Copilot 模式"><Select aria-label="Copilot 模式" value={config.research_mode} disabled={disabled} onChange={(event) => onChange({ ...config, research_mode: event.target.value as CopilotResearchConfig["research_mode"] })}><option value="standard">聊天</option><option value="research">研究</option><option value="challenge">反向复核</option></Select></FormField>
              {config.research_mode !== "standard" && <Disclosure title="研究预算" variant="compact"><p>只读研究在达到首个预算时停止。反向复核使用该预算内选定的模型。</p><FormField label="最大秒数" required><Input aria-label="最大秒数" disabled={disabled} type="number" min={30} max={600} required value={config.research_max_seconds} onChange={(event) => onChange({ ...config, research_max_seconds: Number(event.target.value) })} /></FormField><FormField label="最大模型调用次数" required><Input aria-label="最大模型调用次数" disabled={disabled} type="number" min={1} max={16} required value={config.research_max_model_calls} onChange={(event) => onChange({ ...config, research_max_model_calls: Number(event.target.value) })} /></FormField><FormField label="最大工具调用次数" required><Input aria-label="最大工具调用次数" disabled={disabled} type="number" min={1} max={48} required value={config.research_max_tool_calls} onChange={(event) => onChange({ ...config, research_max_tool_calls: Number(event.target.value) })} /></FormField></Disclosure>}
  </>;
}

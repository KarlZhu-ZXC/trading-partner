"use client";

import { useEffect, useRef, useState } from "react";
import { offerTechnicalDraft, technicalExplanationPrompt, type TechnicalExcerpt } from "../lib/technical-explanation";
import { Button, Disclosure, Input, Textarea } from "./ui";

export function TechnicalExplanation({ technical, relative }: { technical: string; relative: string }) {
  const [selected, setSelected] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const available: TechnicalExcerpt[] = [
    { id: "technical", label: "B1 日线与周线技术摘要", text: technical },
    { id: "relative", label: "B2 区间调整价格表现比较", text: relative },
  ];
  const prompt = technicalExplanationPrompt(available.filter(item => item.text && selected.includes(item.id)));
  useEffect(() => { controller.current?.abort(); setMessage(""); setBusy(false); return () => controller.current?.abort(); }, [prompt]);
  async function offer() {
    const abort = new AbortController(); controller.current?.abort(); controller.current = abort;
    setBusy(true); setMessage("");
    const outcome = await offerTechnicalDraft(prompt, abort.signal);
    if (abort.signal.aborted) return;
    setBusy(false);
    setMessage(outcome === "accepted" ? "已放入 Copilot 草稿。请核对内容和模型，另点 Send 才会调用模型；结果仍需你审阅。"
      : outcome === "occupied" ? "Copilot 已有草稿、附件或正在进行的操作，内容已保留。处理完成后可重试，也可手动复制下方文本。"
        : "Copilot 尚未就绪、未启用或未配置。可查看面板状态后重试，也可手动复制下方文本；尚未发送。");
  }
  return <Disclosure title="让 Copilot 解释技术结果" variant="compact">
    <p>选择要解释的技术结果，核对文字，再预填 Copilot 草稿。预填内容只含所选技术结果，不带入笔记正文、判断依据、仓位或账户资料。发送到已有会话时仍会沿用该会话的历史上下文。</p>
    {available.map(item => <label key={item.id}><Input type="checkbox" disabled={!item.text || busy} checked={selected.includes(item.id)} onChange={event => setSelected(old => event.target.checked ? [...old, item.id] : old.filter(id => id !== item.id))} />{item.label}{!item.text ? "（先读取有效结果）" : ""}</label>)}
    {prompt ? <Textarea aria-label="将预填给 Copilot 的技术上下文" readOnly value={prompt} rows={10} /> : <p>请选择至少一份有效技术结果。过长的摘要不会截断发送，请减少选择。</p>}
    <Button disabled={!prompt || busy} onClick={() => { void offer(); }}>{busy ? "正在打开 Copilot…" : "预填 Copilot 草稿"}</Button>
    {message && <p>{message}</p>}
  </Disclosure>;
}

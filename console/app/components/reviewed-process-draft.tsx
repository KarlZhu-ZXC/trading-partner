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
      accepted: "草稿已准备就绪，Copilot。复核文本和模型，然后选择发送。",
      occupied: "Copilot 已有待处理工作。已复核的材料仍保留在此处，可供复制或重试。",
      unavailable: "Copilot 不可用。该材料仍保留在此处，供手动复核或外部沟通使用。",
    };
    setMessage(responses[result]);
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt);
      setMessage("已复制选定内容。");
    } catch {
      setMessage("选择并复制预览文本。");
    }
  }

  return <>
    <Textarea readOnly aria-label="已选复核材料" rows={9} value={prompt} />
    <Button disabled={busy} onClick={() => { void offer(); }}>预填 Copilot 草稿</Button>{" "}
    <Button onClick={() => { void copy(); }}>复制用于外部讨论</Button>
    {message && <p role="status">{message}</p>}
  </>;
}

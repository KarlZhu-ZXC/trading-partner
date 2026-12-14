"use client";

import { useEffect, useState } from "react";
import { LinkButton, Select } from "./ui/controls";
import previewStyles from "./ui/preview.module.css";

export function DesignPreviewNotice() {
  const [state, setState] = useState("normal");
  useEffect(() => { setState(new URLSearchParams(window.location.search).get("preview_state") ?? "normal"); }, []);
  if (process.env.NEXT_PUBLIC_CONSOLE_DESIGN_PREVIEW !== "1") return null;
  return <aside className={previewStyles.notice} aria-label="设计预览">
    <div><strong>设计预览</strong><span>合成数据 · 操作写入已禁用</span></div>
    <label>示例状态<Select value={state} onChange={(event) => { const url = new URL(window.location.href); url.searchParams.set("preview_state", event.target.value); window.location.assign(url); }}><option value="normal">已填充</option><option value="empty">空</option><option value="error">读取错误</option></Select></label>
    <LinkButton href="/decision-workbench">日志</LinkButton><LinkButton href="/design-system">组件库</LinkButton>
  </aside>;
}

"use client";

import { displayCode } from "../lib/display-code";
import { useEffect, useState } from "react";
import { getJson, postApi } from "../lib/api";
import { ActionButton, Badge, Card, DescriptionList, ErrorNote, LinkButton } from "./ui";

const STORAGE_KEY = "tp.observation-refresh";
const CHANGE_EVENT = "tp-observation-refresh";
type Run = { started_at?: string; completed_at?: string; status: string; attempt: number; result_code: string | null; error_code: string | null };
type Refresh = { progress?: { total: number; remaining: number }; request_id: string; run: Run; stages: Record<string, Run | null> };
type Response = { data: Refresh };

export async function startObservationRefresh(requestId = crypto.randomUUID()): Promise<void> {
  window.localStorage.setItem(STORAGE_KEY, requestId);
  window.dispatchEvent(new Event(CHANGE_EVENT));
  const response = await postApi<Response>("/api/observation-refresh", { request_id: requestId });
  window.localStorage.setItem(STORAGE_KEY, response.data.request_id);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function ObservationRefreshStatus() {
  const [requestId, setRequestId] = useState<string | null>(null);
  const [value, setValue] = useState<Refresh | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const restore = () => setRequestId(window.localStorage.getItem(STORAGE_KEY));
    restore();
    window.addEventListener(CHANGE_EVENT, restore);
    window.addEventListener("storage", restore);
    return () => {
      window.removeEventListener(CHANGE_EVENT, restore);
      window.removeEventListener("storage", restore);
    };
  }, []);
  useEffect(() => {
    if (!requestId) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const response = await getJson(`/api/observation-refresh/${encodeURIComponent(requestId)}`) as Response;
        if (disposed) return;
        setValue(response.data);
        setError(null);
        if (response.data.run.status === "RUNNING") {
          const capture = response.data.stages.capture;
          if (capture?.status === "SUCCEEDED" && sessionStorage.getItem(STORAGE_KEY + ".readable") !== requestId) {
            sessionStorage.setItem(STORAGE_KEY + ".readable", requestId);
            window.dispatchEvent(new Event("tp-observation-data-changed"));
          }
          timer = setTimeout(poll, 2000);
        }
        else {
          const completion = `${requestId}/${response.data.run.attempt}/${response.data.run.status}/${response.data.run.result_code}`;
          if (window.sessionStorage.getItem(`${STORAGE_KEY}.notified`) !== completion) {
            window.sessionStorage.setItem(`${STORAGE_KEY}.notified`, completion);
            window.dispatchEvent(new Event("tp-observation-data-changed"));
          }
        }
      } catch (cause) {
        if (disposed) return;
        setError(cause instanceof Error ? cause.message : "进度不可用");
        timer = setTimeout(poll, 5000);
      }
    };
    void poll();
    return () => { disposed = true; clearTimeout(timer); };
  }, [requestId, busy]);
  if (!requestId) return null;
  const degraded = value?.run.result_code === "OBSERVATION_REFRESH_DEGRADED";
  const retryable = value && ["FAILED", "INTERRUPTED"].includes(value.run.status);
  async function resume() {
    setBusy(true);
    try { await startObservationRefresh(requestId ?? undefined); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "恢复失败"); }
    finally { setBusy(false); }
  }
  return <Card title="观察刷新" kicker="运行进度" action={<LinkButton href="/operations">打开系统页</LinkButton>}>
    <p role="status"><Badge value={degraded ? "DEGRADED" : value?.run.status ?? "LOADING"} />{value ? ` · 尝试 ${value.run.attempt}` : ""}</p>
    <p>捕获并保存 → 解读 → 复核。成功草稿在中断后仍会被保留。</p>
    {value?.progress && <p role="status">本批待解读 {value.progress.remaining} / {value.progress.total} 篇（最近 200 篇内，每批最多处理 100 篇）</p>}
    {value ? <DescriptionList columns={3} items={Object.entries(value.stages).map(([stage, run]) => ({ label: stage === "REVIEW" ? "复核" : displayCode(stage), value: displayCode(run?.status, "未开始"), detail: run?.error_code ? displayCode(run.error_code) :
      run?.result_code === "OBSERVATION_STAGE_DEGRADED" ? "部分功能受限" :
      run?.started_at && run.completed_at ? ((Date.parse(run.completed_at) - Date.parse(run.started_at)) / 1000).toFixed(1) + " 秒" : undefined }))} /> : null}
    {retryable ? <ActionButton busy={busy} onClick={() => void resume()}>继续失败阶段</ActionButton> : null}
    {degraded ? <p>部分数据或草稿需要关注。请求刷新前，请先查看笔记收件箱。</p> : null}
    <ErrorNote>{error}</ErrorNote>
  </Card>;
}

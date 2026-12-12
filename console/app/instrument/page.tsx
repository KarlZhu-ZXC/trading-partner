"use client";

import { Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { SavedWorkspace } from "../components/saved-workspace";
import { ConsoleShell } from "../components/console-shell";
import { ErrorNote } from "../components/ui";

function InstrumentView() {
  const router = useRouter();
  const id = useSearchParams().get("instrument_id") ?? "";
  if (id && (id.length > 128 || !/^[a-z_]+:[A-Za-z0-9_-]+:[A-Za-z0-9._/-]+$/.test(id))) {
    return <ErrorNote role="alert">无法核对证券标识，请从全局搜索重新选择。</ErrorNote>;
  }
  return <SavedWorkspace key={id} initial={id} navigate={ref => router.push("/instrument?instrument_id=" + encodeURIComponent(ref))} />;
}

export default function InstrumentPage() {
  return <ConsoleShell active="instrument">
    <Suspense fallback={<p role="status">正在打开标的工作区…</p>}><InstrumentView /></Suspense>
  </ConsoleShell>;
}

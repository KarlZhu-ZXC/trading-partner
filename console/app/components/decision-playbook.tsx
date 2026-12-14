"use client";

import { useState } from "react";
import { useApi } from "../lib/api";
import { withinCutoff } from "../lib/decision-archive";
import type { ProcessDecision } from "../lib/investment-process";
import type { PlaybookVersion } from "../lib/playbook";
import { Button, Disclosure, ErrorNote } from "./ui";
import { PlaybookVersionDetails } from "./playbook-version-details";

export function DecisionPlaybook({ decision }: { decision: ProcessDecision }) {
  const [requested, setRequested] = useState(false);
  const route = `/api/playbook/versions/${encodeURIComponent(decision.strategy_version ?? "")}?cutoff=${encodeURIComponent(decision.decided_at)}`;
  const read = useApi<{ data: PlaybookVersion }>(route, { enabled: requested && Boolean(decision.strategy_version) });
  const version = read.data?.data;
  const valid = version && read.dataRoute === route && version.version_id === decision.strategy_version
    && version.snapshot.method_code === decision.strategy_code && withinCutoff(version.created_at, decision.decided_at);
  if (!decision.strategy_code?.startsWith("playbook:")) return null;
  return <Disclosure title="原始经验手册版本" variant="compact" onToggle={open => { if (open) setRequested(true); }}>
    <p>{decision.strategy_version ?? "指定版本不可用。"}</p>
    {requested && decision.strategy_version && (read.loading || !read.data && !read.error ? <p role="status">正在读取原始方法版本…</p>
        : read.error || !valid ? <><ErrorNote>无法读取确切的历史方法。</ErrorNote><Button onClick={read.refresh}>重试 原始经验手册阅读</Button></>
          : <PlaybookVersionDetails version={version} />)}
  </Disclosure>;
}

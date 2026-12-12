"use client";

import { useEffect, useState } from "react";
import { onReceiptChange, pendingReceipts, rememberReceipt } from "../lib/activity-receipt";
import { useApi } from "../lib/api";
import { ActionGroup, Button, Disclosure, ErrorNote, formatDate } from "./ui";
import { SavedSentence } from "./activity-feedback";

type Receipt = { digest: string; version_id: string; recorded_at: string; has_sentence: boolean };

function Check({ digest }: { digest: string }) {
  const route = "/api/activity-review/receipts/" + digest;
  const request = useApi<Receipt>(route);
  const data = request.dataRoute === route && !request.error && request.data?.digest === digest &&
    request.data.version_id?.startsWith("journal_") && Number.isFinite(Date.parse(request.data.recorded_at)) ? request.data : null;
  return <div>
    {request.loading ? <p role="status">正在核对原请求…</p> : data ? <>
      <p role="status">已找到原请求的保存回执 · {formatDate(data.recorded_at)} · {data.version_id}</p>
      {data.has_sentence && <SavedSentence version={data.version_id} />}
    </> : <ErrorNote role="alert">暂时无法核实保存结果。请核对原成交的历史记录，避免重复提交。</ErrorNote>}
    <ActionGroup>
      {!data && <Button disabled={request.loading} onClick={request.refresh}>再次查询回执</Button>}
      <Button disabled={request.loading} onClick={() => rememberReceipt(digest, false)}>移除核对提示</Button>
    </ActionGroup>
  </div>;
}

export function ActivityRecovery() {
  const [ids, setIds] = useState<string[]>([]);
  useEffect(() => {
    const load = () => setIds(pendingReceipts());
    load();
    return onReceiptChange(load);
  }, []);
  return ids.length > 0 && <Disclosure title="成交原因保存回执" variant="compact" defaultOpen>
    <p>只查询原请求，不会重新保存。回执对应提交时的版本，此后可能已有修订。</p>
    {ids.map(id => <Check key={id} digest={id} />)}
  </Disclosure>;
}

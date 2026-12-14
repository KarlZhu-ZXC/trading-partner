"use client";

import { useEffect, useRef, useState } from "react";
import { Button, FormField, Select } from "./ui";
import styles from "../styles/activity-review.module.css";

const reasons = { irrelevant: "与这笔无关", attribution: "归属有误", answered: "已经回答", later: "稍后再看" };
type Reason = keyof typeof reasons;
const source: Record<string, string> = {
  REENTRY: "退出后重新参与", REVISIT_NOTE: "同标的笔记线索", PRIOR_REASON: "上次同向记录",
  OPPOSING_PRODUCTS: "相反方向的产品", SCALE_PATH: "多次调整", REPEATED_OPEN: "多次开仓",
};
type Prompt = { review_key?: string; question: string; scope: string; code?: string; evidence_version?: string };
type Props = { prompt: Prompt; children: React.ReactNode };
type Choice = { at: number; reason: Reason | "" };

function choice(input: unknown): input is Choice {
  return !!input && typeof input === "object" && "at" in input && typeof input.at === "number"
    && Number.isSafeInteger(input.at) && "reason" in input && typeof input.reason === "string"
    && (!input.reason || Object.hasOwn(reasons, input.reason));
}

export function ActivityQuestion(props: Props) {
  const q = props.prompt;
  const identity = JSON.stringify([q.review_key, q.code, q.question, q.evidence_version]);
  return <Question key={identity} identity={identity} {...props} />;
}

function Question({ prompt, children, identity }: Props & { identity: string }) {
  const [reason, setReason] = useState<Reason | "">("");
  const publish = useRef<((value: Reason | "") => void) | null>(null);
  const pending = useRef<Choice | null>(null);
  useEffect(() => {
    let live = true;
    let channel: BroadcastChannel | undefined;
    if (!prompt.review_key || !crypto.subtle) return;
    void crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity)).then(buffer => {
      if (!live) return;
      const ref = "tp-question:" + Array.from(new Uint8Array(buffer), n => n.toString(16).padStart(2,"0")).join("");
      let latest: Choice | null = null;
      function receive(value: unknown) {
        if (!live || !choice(value) || (latest && (value.at < latest.at ||
          (value.at === latest.at && value.reason <= latest.reason)))) return;
        latest = { at: value.at, reason: value.reason };
        setReason(value.reason);
        try { sessionStorage.setItem(ref, JSON.stringify(latest)); } catch { /* Memory only. */ }
      }
      try { receive(JSON.parse(sessionStorage.getItem(ref) ?? "null")); } catch { /* Optional. */ }
      try {
        channel = new BroadcastChannel(ref);
        channel.onmessage = ({ data }) => {
          if (data === "read") {
            if (latest) channel?.postMessage(latest);
          } else receive(data);
        };
        channel.postMessage("read");
      } catch { /* Session only. */ }
      publish.current = value => {
        receive({ at: Math.max(Date.now(), (latest?.at ?? 0) + 1), reason: value });
        channel?.postMessage(latest);
      };
      if (pending.current) {
        publish.current(pending.current.reason);
        pending.current = null;
      }
    }).catch(() => undefined);
    return () => { live = false; channel?.close(); publish.current = null; };
  }, [identity, prompt.review_key]);

  function change(value: Reason | "") {
    if (publish.current) publish.current(value);
    else {
      pending.current = { at: Date.now(), reason: value };
      setReason(value);
    }
  }
  return <div className={styles.prompt}>
    {reason ? <><p role="status">{reasons[reason]} · 已收起本版问题，未改动成交</p>
      <Button size="sm" onClick={() => change("")}>恢复问题</Button></> :
      <>{children}
        {prompt.review_key && <FormField label={source[prompt.code ?? ""] ?? "复盘提示"}>
          <Select aria-label={"问题反馈 · " + prompt.scope} value="" onChange={event => change(event.target.value as Reason)}>
            <option value="">收起本版，依据更新后再问…</option>
            {Object.entries(reasons).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
          </Select>
        </FormField>}
      </>}
  </div>;
}

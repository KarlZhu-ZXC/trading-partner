"use client";

import { useState } from "react";
import { useApi } from "../lib/api";
import { Button, Disclosure, ErrorNote, FormField, Input, Select } from "./ui";
import styles from "../styles/activity-review.module.css";

export const dimensions: Record<string, [string, Record<string, string>]> = {
  role: ["仓位用途", { CORE: "长期配置", TACTICAL: "战术", HEDGE: "对冲", OTHER: "其他" }],
  process: ["判断过程", { SOUND: "合理", MIXED: "有待改进", POOR: "有误" }],
  adherence: ["执行计划", { FOLLOWED: "遵守", DEVIATED: "偏离", NO_PLAN: "无计划" }],
  view_change: ["个人观点", { FORMED: "形成", STRONGER: "加强", WEAKER: "动摇", ABANDONED: "放弃", REBUILT: "重新建立" }],
  lesson: ["经验状态", { ADOPTED: "采用这条经验", RETIRED: "停用这条经验" }],
  applicability: ["经验适用范围", { ACCOUNT: "仅本账户与标的", INSTRUMENT: "同标的各账户" }],
};
export type Details = Record<string, string>;
export function describe(input: Details) {
  return Object.entries(dimensions).flatMap(([key, [title, options]]) =>
    options[input[key]] ? [title + " · " + options[input[key]]] : []
  ).concat(input.valid_through ? ["有效至 " + input.valid_through + " 美东"] : []).join("，");
}

export function FeedbackFields({ value, update, disabled }: {
  value: Details; update: (next: Details) => void; disabled: boolean;
}) {
  function change(key: string, text: string) {
    const values = { ...value, [key]: text };
    if (values.lesson !== "ADOPTED") { delete values.applicability; delete values.valid_through; }
    update(Object.fromEntries(Object.entries(values).filter(([, v]) => v)));
  }
  const lesson = value.lesson === "ADOPTED";
  return <Disclosure title="补充原因与经验" variant="compact">
    <div className={styles.editor}>
      {Object.entries(dimensions).filter(([key]) => key !== "applicability" || lesson).map(([key, [label, options]]) =>
        <FormField label={label} key={key} required={key === "applicability"}>
          <Select value={value[key] ?? ""} required={key === "applicability"} disabled={disabled} onChange={e => change(key, e.target.value)}>
            <option value="">未选择</option>
            {Object.entries(options).map(([k, title]) => <option key={k} value={k}>{title}</option>)}
          </Select>
        </FormField>)}
      {lesson && <FormField label="有效至（美东）"><Input type="date" value={value.valid_through ?? ""} disabled={disabled}
        onChange={e => change("valid_through", e.target.value)} /></FormField>}
      <FormField label="一句话记录" required={lesson}>
        <Input maxLength={240} required={lesson} disabled={disabled} value={value.sentence ?? ""} onChange={e => change("sentence", e.target.value)} />
      </FormField>
    </div>
  </Disclosure>;
}

export function SavedSentence({ version }: { version: string }) {
  const [show, setShow] = useState(false);
  const route = "/api/activity-review/reasons/" + encodeURIComponent(version);
  const read = useApi<{ version_id: string; sentence?: string }>(route, { enabled: show });
  return <div>
    <Button onClick={() => setShow(!show)} aria-expanded={show}>{show ? "收起记录" : "阅读这版原话"}</Button>
    {show && (read.error ? <ErrorNote>此版本暂时无法读取。</ErrorNote> :
      read.dataRoute === route && read.data?.version_id === version ? <p>{read.data.sentence}</p> : <p role="status">正在读取原话…</p>)}
  </div>;
}

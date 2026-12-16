"use client";

import { lazy, Suspense, useEffect, useRef, useState, useTransition } from "react";
import { processAnchorKey, type ExpectedDecision, type ProcessAnchor } from "../lib/investment-process";
import styles from "../styles/investment-process.module.css";
import { Button } from "./ui";

const ProcessReader = lazy(() => import("./investment-process"));

export function InvestmentProcessEntry({ anchor, expectedDecision, viewLabel = "查看投资流程" }: {
  anchor: ProcessAnchor; expectedDecision?: ExpectedDecision; viewLabel?: string;
}) {
  const [reader, setReader] = useState<{key: string; side: boolean} | null>(null);
  const [opening, startOpening] = useTransition();
  const dialog = useRef<HTMLDialogElement>(null);
  const key = processAnchorKey(anchor);
  const open = !!key && reader?.key === key;
  const side = open && reader.side;
  useEffect(() => {
    const node = dialog.current;
    if (!node || !side) return;
    const trigger = document.activeElement;
    node.showModal();
    return () => {
      if (node.open) node.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [side]);
  if (!key) return null;
  const expanded = open || opening;
  function close() { setReader(null); }
  const content = open && <Suspense fallback={<p role="status">正在读取…</p>}>
    <ProcessReader key={key} anchor={anchor} expectedDecision={expectedDecision} />
  </Suspense>;
  return <div className={styles.entry}>
    <Button wrap aria-expanded={expanded} onClick={() => expanded ? close() :
      startOpening(() => setReader({key, side: false}))}>{expanded ? "关闭投资流程" : viewLabel}</Button>
    {opening && <p role="status">开启投资流程…</p>}
    {(!expanded || side) && <Button size="sm" aria-haspopup="dialog" aria-expanded={side}
      onClick={() => setReader({key, side: true})}>侧栏对照</Button>}
    {side ? <dialog className={styles.drawer} ref={dialog} aria-label="投资流程对照" onCancel={close}>
      <div className={styles.drawerBar}>
        <strong>投资流程对照</strong><Button size="sm" onClick={close}>关闭侧栏</Button>
      </div>
      {content}
    </dialog> : content}
  </div>;
}

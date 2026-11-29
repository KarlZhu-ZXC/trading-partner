"use client";

import { lazy, Suspense, useState, useTransition } from "react";
import { processAnchorKey, type ExpectedDecision, type ProcessAnchor } from "../lib/investment-process";
import styles from "../styles/investment-process.module.css";
import { Button } from "./ui";

const ProcessReader = lazy(() => import("./investment-process"));

export function InvestmentProcessEntry({ anchor, expectedDecision, viewLabel = "View Investment Process" }: {
  anchor: ProcessAnchor; expectedDecision?: ExpectedDecision; viewLabel?: string;
}) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [opening, startOpening] = useTransition();
  const key = processAnchorKey(anchor);
  if (!key) return null;
  const open = key === openKey;
  const expanded = open || opening;
  function toggle() {
    if (expanded) {
      setOpenKey(null);
    } else {
      // Keep the existing boundary visible until the reader module resolves.
      startOpening(() => setOpenKey(key));
    }
  }
  return <div className={styles.entry}>
    <Button wrap aria-expanded={expanded} onClick={toggle}>{expanded ? "Close Investment Process" : viewLabel}</Button>
    {opening && <p role="status">Opening investment process…</p>}
    <Suspense>{open && <ProcessReader key={key} anchor={anchor} expectedDecision={expectedDecision} />}</Suspense>
  </div>;
}

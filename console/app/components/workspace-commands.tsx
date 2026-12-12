"use client";

import { BookOpen, ChartNoAxesCombined, History, Library, PieChart, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, LinkButton } from "./ui";
import { shelf, clearRecent } from "../lib/reading-shelf";
import styles from "../styles/workspace.module.css";

const commands = [
  { label: "阅读笔记", href: "/", icon: BookOpen, alias: "notes" },
  { label: "成交复盘", href: "/?review_window=activity", icon: History, alias: "activity" },
  { label: "研究档案", href: "/research", icon: Library, alias: "research" },
  { label: "账户持仓", href: "/portfolio#holdings", icon: PieChart, alias: "portfolio" },
  { label: "价格图表", href: "/charts", icon: ChartNoAxesCombined, alias: "charts" },
  { label: "系统健康", href: "/operations", icon: ShieldCheck, alias: "system" },
];
export function WorkspaceCommands({ input, choose, close }: {
  input: string; choose: (ref: string) => void; close?: () => void;
}) {
  const [items, setItems] = useState<string[]>([]);
  const [recent, setRecent] = useState<string[]>([]);
  useEffect(() => {
    function read() {
      const pins = shelf("pinned");
      setItems(pins); setRecent(shelf("instruments").filter(key => !pins.includes(key)));
    }
    read();
    window.addEventListener("tp:shelf", read);
    return () => window.removeEventListener("tp:shelf", read);
  }, []);
  const key = input.trim().replace(/^>/, "").trim().toLowerCase();
  const matches = commands.filter(c => c.label.includes(key) || c.alias.includes(key));
  return <div className={styles.commands} data-commands="">
    {([["常用标的", items], ["最近查看", recent]] as const).map(([title, refs]) => {
      const shown = refs.filter(r => r.toLowerCase().includes(key));
      return shown.length > 0 && <div key={title} className={styles.filter}>
        <strong>{title}</strong>
        {shown.map(r => <Button key={r} size="sm" title={r} onClick={() => choose(r)}>{r.split(":").slice(1).join(" · ")}</Button>)}
      </div>;
    })}
    {matches.length > 0 && <div className={styles.shortcuts}>
      {matches.map(({ icon: Icon, label, href }) => <LinkButton key={href} href={href}
        onClick={e => {
          if (!e.defaultPrevented && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) close?.();
        }}><Icon aria-hidden="true" />{label}</LinkButton>)}
    </div>}
    <small>↓ ↑ 选择快捷入口 · Enter 打开 · {close ? "Esc 关闭 · " : ""}输入 &gt; 筛选命令</small>
    {recent.length > 0 && <Button size="sm" data-clear="" onClick={clearRecent}>清除本标签阅读与标的历史</Button>}
  </div>;
}

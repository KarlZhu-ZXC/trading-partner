"use client";

import { CalendarDays, BookMarked, ClipboardList, ListChecks, Radar, Blocks, BookOpen, ChartNoAxesCombined, History, Library, PieChart, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, LinkButton } from "./ui";
import { displayCode } from "../lib/display-code";
import { shelf, clearRecent } from "../lib/reading-shelf";
import styles from "../styles/workspace.module.css";

const commands = [
  { label: "阅读笔记", href: "/", icon: BookOpen, alias: "notes 笔记 首页" },
  { label: "成交复盘", href: "/?review_window=activity", icon: History, alias: "activity trades 成交 交易 回看" },
  { label: "研究档案", href: "/research", icon: Library, alias: "research" },
  { label: "账户持仓", href: "/portfolio#holdings", icon: PieChart, alias: "portfolio 组合 仓位" },
  { label: "价格图表", href: "/charts", icon: ChartNoAxesCombined, alias: "charts 行情 技术分析 K线" },
  { label: "系统健康", href: "/operations", icon: ShieldCheck, alias: "system operations 运行 通知 投递 授权" },
];
const extraCommands = [
  { label: "决策日志", href: "/decision-workbench", icon: ClipboardList, alias: "journal decision 判断" },
  { label: "交易周期", href: "/decision-workbench#cycles", icon: History, alias: "cycles 平仓" },
  { label: "交易行为", href: "/decision-workbench#behavior", icon: ListChecks, alias: "behavior 盈亏比 胜率" },
  { label: "周期复盘", href: "/decision-workbench#reviews", icon: ClipboardList, alias: "reviews retro 周报" },
  { label: "事件日历", href: "/agenda", icon: CalendarDays, alias: "agenda 财报 公告 日程" },
  { label: "监控", href: "/monitors", icon: Radar, alias: "monitors 预警 提醒" },
  { label: "经验手册", href: "/playbook", icon: BookMarked, alias: "playbook 经验" },
  { label: "预测市场", href: "/predictions", icon: ChartNoAxesCombined, alias: "Polymarket 事件 概率" },
  { label: "工具箱", href: "/capabilities", icon: Blocks, alias: "capabilities 工具" },
];

export function isCommand(input: string) {
  return /^[>＞]/u.test(input.trimStart());
}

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
  const command = isCommand(input);
  const key = input.normalize("NFKC").trim().replace(/^>/, "").trim().toLowerCase();
  const candidates = key || command ? [...commands, ...extraCommands] : commands;
  const matches = candidates.filter(c => (c.label + " " + c.alias).toLowerCase().includes(key));
  return <div className={styles.commands} data-commands="">
    {([["常用标的", items], ["最近查看", recent]] as const).map(([title, refs]) => {
      if (command) return null;
      const shown = refs.filter(r => r.toLowerCase().includes(key));
      return shown.length > 0 && <div key={title} className={styles.filter}>
        <strong>{title}</strong>
        {shown.map(r => <Button key={r} size="sm" title={r} onClick={() => choose(r)}>{displayCode(r.split(":")[1])} · {r.split(":").at(-1)}</Button>)}
      </div>;
    })}
    {matches.length > 0 && <div className={styles.shortcuts}>
      {matches.map(({ icon: Icon, label, href }) => <LinkButton key={href} href={href}
        onClick={e => {
          if (!e.defaultPrevented && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) close?.();
        }}><Icon aria-hidden="true" />{label}</LinkButton>)}
    </div>}
    {command && !matches.length && <p role="status">没有匹配的命令。输入 &gt; 查看全部入口，或去掉前缀搜索本地记录。</p>}
    {(command || matches.length > 0) && <small>↑ ↓ 选择入口 · 回车打开 · {close ? "Esc 关闭 · " : ""}{command ? "命令仅在本地筛选" : "输入 > 查看全部命令"}</small>}
    {recent.length > 0 && <Button size="sm" data-clear="" onClick={clearRecent}>清除本标签阅读与标的历史</Button>}
  </div>;
}

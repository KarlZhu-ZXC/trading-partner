"use client";

import { consoleScope } from "../styles/scopes";

import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  Blocks,
  BookOpenText,
  BriefcaseBusiness,
  Compass,
  FileText,
  ChartNoAxesCombined,
  CalendarDays,
  History,
  ListChecks,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Radar,
  SlidersHorizontal,
  Search,
  LogOut,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { reveal, startPage, useHeaderInset, usePageEntry } from "../lib/reading-focus";
import { ThemeSwitch } from "./theme-switch";
import dynamic from "next/dynamic";
const AgentRail = dynamic(() => import("./agent-rail").then(module => module.AgentRail), { ssr: false });
const SavedWorkspace = dynamic(() => import("./saved-workspace").then(module => module.SavedWorkspace), { ssr: false });
import { GlobalNotifications } from "./global-notifications";
import { Button, DismissLayer, IconButton } from "./ui/controls";

export const CONSOLE_PAGE_LABELS = {
  overview: "笔记",
  instrument: "标的工作区",
  "decision-workbench": "日志",
  research: "研究档案",
  playbook: "经验手册",
  charts: "图表",
  scorecards: "评分卡",
  agenda: "事件日历",
  monitors: "监控",
  capabilities: "工具箱",
  portfolio: "投资组合",
  retro: "交易复盘",
  operations: "系统",
} as const;

type ConsolePageKey = keyof typeof CONSOLE_PAGE_LABELS;
type NavigationItem = { href: string; key: ConsolePageKey; icon: LucideIcon };

// L1 · Core Daily Workspace
const navigation: NavigationItem[] = [
  { href: "/", icon: FileText, key: "overview" },
  { href: "/decision-workbench", icon: History, key: "decision-workbench" },
  { href: "/research", icon: BookOpenText, key: "research" },
  { href: "/portfolio", icon: BriefcaseBusiness, key: "portfolio" },
];

// L2 · Specialist Tools (grouped by workflow intent)
const advancedNavigation: Array<{ label: string; items: NavigationItem[] }> = [
  {
    label: "分析与信号",
    items: [
      { href: "/charts", icon: ChartNoAxesCombined, key: "charts" },
      { href: "/monitors", icon: Radar, key: "monitors" },
      { href: "/agenda", icon: CalendarDays, key: "agenda" },
    ],
  },
  {
    label: "投资纪律",
    items: [
      { href: "/playbook", icon: Compass, key: "playbook" },
      { href: "/retro", icon: Workflow, key: "retro" },
      { href: "/scorecards", icon: ListChecks, key: "scorecards" },
    ],
  },
];

// L3 · System & Utilities (grounded at bottom of sidebar)
const systemNavigation: NavigationItem[] = [
  { href: "/operations", icon: SlidersHorizontal, key: "operations" },
  { href: "/capabilities", icon: Blocks, key: "capabilities" },
];

const SIDEBAR_STORAGE_KEY = "trading-partner-sidebar-collapsed";
const AGENT_RAIL_STORAGE_KEY = "trading-partner-agent-rail-collapsed";

function NavLinkItem({ item, active }: { item: NavigationItem; active: ConsolePageKey }) {
  const Icon = item.icon;
  const label = CONSOLE_PAGE_LABELS[item.key];
  return (
    <Link
      aria-label={label}
      aria-current={item.key === active ? "page" : undefined}
      title={label}
      prefetch={false}
      className={item.key === active ? "nav-item active" : "nav-item"}
      data-label={label}
      href={item.href}
      onNavigate={() => { if (location.pathname !== item.href) startPage(item.href); }}
    >
      <Icon aria-hidden="true" className="nav-icon" strokeWidth={1.7} />
      <span className="nav-label">{label}</span>
    </Link>
  );
}

export function ConsoleShell({
  active,
  children,
  pageActions,
}: {
  active: ConsolePageKey;
  children: ReactNode;
  pageActions?: ReactNode;
}) {
  const header = useRef<HTMLElement>(null);
  useHeaderInset(header);
  usePageEntry();
  const [collapsed, setCollapsed] = useState(false);
  const [agentRailCollapsed, setAgentRailCollapsed] = useState(true);
  const [agentLoaded, setAgentLoaded] = useState(false);
  const [overlayViewport, setOverlayViewport] = useState(false);
  const overlayOpen = overlayViewport && (!collapsed || !agentRailCollapsed);
  const [workspace, setWorkspace] = useState<string | null>(null);
  const searchToggle = useRef<HTMLButtonElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const scrollBeforeSearch = useRef(0);
  function closeSearch() {
    setWorkspace(null);
    const target = returnTo.current?.isConnected ? returnTo.current : searchToggle.current;
    requestAnimationFrame(() => {
      if (!target?.isConnected) return;
      window.scrollTo({ top: scrollBeforeSearch.current, behavior: "instant" });
      if (header.current?.contains(target)) target.focus({ preventScroll: true });
      else reveal(target, "nearest");
    });
  }
  useEffect(() => {
    const open = (event: Event) => {
      const ref = (event as CustomEvent).detail;
      if (typeof ref !== "string") return;
      if (workspace === null) {
        scrollBeforeSearch.current = window.scrollY;
        returnTo.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
          ? document.activeElement : searchToggle.current;
      }
      setWorkspace(ref);
      if (ref === workspace) reveal(document.getElementById("workspace-anchor"));
    };
    const hotkey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || document.querySelector('[aria-modal="true"]')) return;
      if (event.key === "Escape" && workspace !== null && !overlayOpen) {
        event.preventDefault();
        closeSearch();
        return;
      }
      if (overlayOpen || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k" ||
        event.altKey || event.shiftKey) return;
      event.preventDefault();
      if (workspace !== null) {
        const field = document.querySelector<HTMLInputElement>("#saved-workspace form[role=search] input");
        if (field) reveal(field);
        else document.querySelector<HTMLButtonElement>("#saved-workspace [data-switch-instrument]")?.click();
      } else open(new CustomEvent("tp:instrument", { detail: "" }));
    };
    window.addEventListener("tp:instrument", open);
    window.addEventListener("keydown", hotkey);
    return () => {
      window.removeEventListener("tp:instrument", open);
      window.removeEventListener("keydown", hotkey);
    };
  }, [workspace, overlayOpen]);
  const [lanMode, setLanMode] = useState(false);
  const navigationRef = useRef<HTMLElement>(null);
  const navigationToggleRef = useRef<HTMLButtonElement>(null);
  const navigationReturnFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/lan-auth", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const payload = (await response.json()) as { enabled?: unknown };
        setLanMode(payload.enabled === true);
      })
      .catch(() => setLanMode(false));
    return () => controller.abort();
  }, []);

  useEffect(() => {
    try {
      const storedAgentCollapsed = window.localStorage.getItem(AGENT_RAIL_STORAGE_KEY) !== "false";
      const storedSidebarCollapsed = window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === "true";
      const overlayViewport = window.matchMedia("(max-width: 1100px)").matches;
      const agentRequested = new URLSearchParams(window.location.search).get("agent") === "open";
      const nextSidebarCollapsed = overlayViewport ? true : storedSidebarCollapsed;
      const nextAgentCollapsed = agentRequested ? false : overlayViewport || storedAgentCollapsed;
      document.documentElement.classList.toggle(
        "sidebar-collapsed",
        agentRequested && overlayViewport ? true : nextSidebarCollapsed,
      );
      document.documentElement.classList.toggle(
        "agent-rail-collapsed",
        nextAgentCollapsed,
      );
      setCollapsed(agentRequested && overlayViewport ? true : nextSidebarCollapsed);
      setAgentRailCollapsed(nextAgentCollapsed);
      setOverlayViewport(overlayViewport);
    } catch {
      // The navigation remains usable when storage is unavailable.
    }
  }, []);

  const applySidebarCollapsed = useCallback((next: boolean, persist = false) => {
    if (!next) navigationReturnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setCollapsed(next);
    document.documentElement.classList.toggle("sidebar-collapsed", next);
    if (persist) {
      try {
        window.localStorage.setItem(SIDEBAR_STORAGE_KEY, String(next));
      } catch {
        // The current-session selection remains usable when storage is unavailable.
      }
    }
  }, []);

  const applyAgentRailCollapsed = useCallback((next: boolean) => {
    setAgentRailCollapsed(next);
    document.documentElement.classList.toggle("agent-rail-collapsed", next);
    try {
      window.localStorage.setItem(AGENT_RAIL_STORAGE_KEY, String(next));
    } catch {
      // The current-session selection remains usable when storage is unavailable.
    }
  }, []);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 1100px)");
    function handleViewportChange(event: MediaQueryListEvent) {
      setOverlayViewport(event.matches);
      if (event.matches) {
        applySidebarCollapsed(true, false);
        applyAgentRailCollapsed(true);
      } else {
        let storedCollapsed: boolean;
        try {
          storedCollapsed = window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === "true";
        } catch {
          storedCollapsed = false;
        }
        applySidebarCollapsed(storedCollapsed, false);
      }
    }
    media.addEventListener("change", handleViewportChange);
    return () => media.removeEventListener("change", handleViewportChange);
  }, [applyAgentRailCollapsed, applySidebarCollapsed]);

  useEffect(() => {
    function handleKeyDown(event: globalThis.KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || document.querySelector('[aria-modal="true"]:not(#console-navigation-panel):not(#console-agent-panel)')) return;
      const modifier = event.metaKey || event.ctrlKey;
      if (modifier && event.shiftKey && event.key.toLowerCase() === "l") {
        event.preventDefault();
        const next = !collapsed;
        if (overlayViewport && !next) applyAgentRailCollapsed(true);
        applySidebarCollapsed(next, !overlayViewport);
        return;
      }
      if (modifier && event.shiftKey && event.key.toLowerCase() === "a") {
        event.preventDefault();
        setAgentRailCollapsed((current) => {
          const next = !current;
          if (overlayViewport && !next) applySidebarCollapsed(true, false);
          document.documentElement.classList.toggle("agent-rail-collapsed", next);
          try { window.localStorage.setItem(AGENT_RAIL_STORAGE_KEY, String(next)); } catch { /* noop */ }
          return next;
        });
        return;
      }
      if (event.key === "Escape" && window.matchMedia("(max-width: 1100px)").matches) {
        applySidebarCollapsed(true, false);
        applyAgentRailCollapsed(true);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [applyAgentRailCollapsed, applySidebarCollapsed, collapsed, overlayViewport]);

  useEffect(() => {
    const panel = navigationRef.current;
    if (!overlayViewport || collapsed || !panel) return;
    const returnFocus = navigationReturnFocus.current ?? navigationToggleRef.current;
    const focusable = () => Array.from(panel.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )).filter(element => element.offsetParent !== null);
    const frame = window.requestAnimationFrame(() => focusable()[0]?.focus());
    const keepFocus = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const items = focusable();
      const first = items[0], last = items.at(-1);
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault(); first.focus();
      }
    };
    panel.addEventListener("keydown", keepFocus);
    return () => {
      window.cancelAnimationFrame(frame);
      panel.removeEventListener("keydown", keepFocus);
      if (returnFocus?.isConnected) returnFocus.focus();
    };
  }, [collapsed, overlayViewport]);

  useEffect(() => {
    if (!overlayViewport || (collapsed && agentRailCollapsed)) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = previousOverflow; };
  }, [agentRailCollapsed, collapsed, overlayViewport]);

  function toggleSidebar() {
    const next = !collapsed;
    if (overlayViewport && !next) applyAgentRailCollapsed(true);
    applySidebarCollapsed(next, !overlayViewport);
  }

  function toggleAgentRail() {
    const next = !agentRailCollapsed;
    if (overlayViewport && !next) applySidebarCollapsed(true, false);
    applyAgentRailCollapsed(next);
  }

  useEffect(() => {
    if (!agentRailCollapsed) setAgentLoaded(true);
  }, [agentRailCollapsed]);

  useEffect(() => {
    const open = () => {
      if (overlayViewport) applySidebarCollapsed(true, false);
      applyAgentRailCollapsed(false);
    };
    window.addEventListener("tp:copilot-load", open);
    return () => window.removeEventListener("tp:copilot-load", open);
  }, [applyAgentRailCollapsed, applySidebarCollapsed, overlayViewport]);


  async function signOutLanSession() {
    try {
      await fetch("/api/lan-auth", { method: "DELETE" });
    } catch {
      // The cookie clears on redirect anyway; surface nothing extra here.
    }
    window.location.assign("/lan-login");
  }

  return (
    <div className={`${consoleScope} app-shell${collapsed ? " sidebar-collapsed" : ""}${agentRailCollapsed ? " agent-rail-collapsed" : ""}`}>
      <aside ref={navigationRef} className="sidebar" id="console-navigation-panel" aria-label="Workspace Navigation"
        role={overlayViewport && !collapsed ? "dialog" : undefined} aria-modal={overlayViewport && !collapsed ? true : undefined}>
        <div className="sidebar-header">
          <Link className="brand" href="/" aria-label="Trading Partner Console Home">
            <img
              alt=""
              className="brand-logo"
              height="36"
              src="/assets/trading-partner-brand/logo.png"
              width="36"
            />
            <span className="brand-copy">
              <strong>Trading Partner</strong>
              <small>投资研究与复盘</small>
            </span>
          </Link>
          {overlayViewport && <IconButton aria-label="Close Navigation Drawer" className="navigation-drawer-close"
            onClick={() => applySidebarCollapsed(true, false)}><PanelLeftClose aria-hidden="true" /></IconButton>}
        </div>

        <div className="sidebar-section">
          <span className="nav-section-label">日常</span>
          <nav className="nav-list" aria-label="Console Navigation">
            {navigation.map((item) => <NavLinkItem key={item.key} item={item} active={active} />)}
          </nav>
        </div>

        <div className="sidebar-advanced">
          <nav className="nav-groups" aria-label="Advanced Navigation">
            {advancedNavigation.map((group) => (
              <div className="nav-group" key={group.label}>
                <span className="nav-section-label">{group.label}</span>
                <div className="nav-list">
                  {group.items.map((item) => <NavLinkItem key={item.key} item={item} active={active} />)}
                </div>
              </div>
            ))}
          </nav>
        </div>

        <div className="sidebar-bottom">
          <nav className="nav-list sidebar-system" aria-label="System Navigation">
            {systemNavigation.map((item) => <NavLinkItem key={item.key} item={item} active={active} />)}
          </nav>
          {lanMode ? (
            <Button className="lan-sign-out" onClick={signOutLanSession} type="button">
              <LogOut aria-hidden="true" />
              <span className="theme-switch-label">退出局域网会话</span>
            </Button>
          ) : null}
          <div className="sidebar-foot">
            <span className="pulse-dot" />
            <div className="sidebar-foot-copy">
              <strong>{lanMode ? "已认证的局域网" : "仅限本机"}</strong>
              <small>{lanMode ? "本地数据服务" : "写入需确认"}</small>
            </div>
          </div>
        </div>
      </aside>
      <DismissLayer
        aria-label="Close Open Side Panel"
        className={`workspace-pane-backdrop${overlayOpen ? " visible" : ""}`}
        onClick={() => {
          applySidebarCollapsed(true, false);
          applyAgentRailCollapsed(true);
        }}
        tabIndex={-1}
        type="button"
      />
      <main className="main-content" inert={overlayOpen}>
        <GlobalNotifications />
        <header ref={header} className="global-header">
          <div className="workspace-identity">
            <IconButton
              ref={navigationToggleRef}
              aria-controls="console-navigation-panel"
              aria-expanded={!collapsed}
              aria-label={collapsed ? "Open navigation panel" : "Close navigation panel"}
              className={`workspace-pane-toggle left${collapsed ? " collapsed" : ""}`}
              onClick={toggleSidebar}
              title={`${collapsed ? "Open" : "Close"} navigation · ⌘⇧L`}
              type="button"
            >
              {collapsed ? <PanelLeftOpen aria-hidden="true" /> : <PanelLeftClose aria-hidden="true" />}
            </IconButton>
            <Link href="/" className="workspace-wordmark">Trading Partner</Link>
            <h1>{CONSOLE_PAGE_LABELS[active]}</h1>
          </div>
          <div className="global-header-actions">
            <div className="environment-chip">
              <span className="pulse-dot" /> {lanMode ? "局域网会话" : "本地工作区"}
            </div>
            {pageActions ? <div className="page-level-actions">{pageActions}</div> : null}
            <Button ref={searchToggle} className="command-open" aria-keyshortcuts="Meta+k Control+k" aria-label="全局搜索" title="全局搜索 · ⌘K / Ctrl+K"
              aria-expanded={workspace !== null} onClick={() => {
                if (workspace !== null) closeSearch();
                else { returnTo.current = searchToggle.current; scrollBeforeSearch.current = window.scrollY; setWorkspace(""); }
              }}><Search aria-hidden="true" /><span>搜索</span><kbd>⌘ K</kbd></Button>
            <ThemeSwitch />
            <IconButton
              aria-controls="console-agent-panel"
              aria-expanded={!agentRailCollapsed}
              aria-label={agentRailCollapsed ? "Open Copilot Panel" : "Close Copilot Panel"}
              className={`workspace-pane-toggle right${agentRailCollapsed ? " collapsed" : ""}`}
              onClick={toggleAgentRail}
              title={`${agentRailCollapsed ? "Open" : "Close"} Copilot · ⌘⇧A`}
              type="button"
            >
              {agentRailCollapsed ? <PanelRightOpen aria-hidden="true" /> : <PanelRightClose aria-hidden="true" />}
            </IconButton>
          </div>
        </header>
        {workspace !== null && <SavedWorkspace key={workspace} initial={workspace} close={closeSearch} />}
        <div hidden={workspace !== null} className="page-surface">{children}</div>
      </main>
      {agentLoaded && <AgentRail
        collapsed={agentRailCollapsed}
        onCollapsedChange={applyAgentRailCollapsed}
        overlayViewport={overlayViewport}
      />}
    </div>
  );
}

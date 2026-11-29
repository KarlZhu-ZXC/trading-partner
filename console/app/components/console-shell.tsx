"use client";

import { consoleScope } from "../styles/scopes";

import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  Blocks,
  BookOpenText,
  BriefcaseBusiness,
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
  LogOut,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { ThemeSwitch } from "./theme-switch";
import dynamic from "next/dynamic";
const AgentRail = dynamic(() => import("./agent-rail").then(module => module.AgentRail), { ssr: false });
import { GlobalNotifications } from "./global-notifications";
import { Button, DismissLayer, IconButton } from "./ui/controls";

export const CONSOLE_PAGE_LABELS = {
  overview: "Notes",
  "decision-workbench": "Journal",
  research: "Research",
  playbook: "Playbook",
  charts: "Charts",
  scorecards: "Scorecards",
  agenda: "Catalyst Agenda",
  monitors: "Monitors",
  capabilities: "Capabilities",
  portfolio: "Portfolio",
  retro: "Trade Retro",
  operations: "System",
} as const;

type ConsolePageKey = keyof typeof CONSOLE_PAGE_LABELS;
type NavigationItem = { href: string; key: ConsolePageKey; icon: LucideIcon };

const navigation: NavigationItem[] = [
  { href: "/", icon: FileText, key: "overview" },
  { href: "/decision-workbench", icon: History, key: "decision-workbench" },
  { href: "/research", icon: BookOpenText, key: "research" },
  { href: "/portfolio", icon: BriefcaseBusiness, key: "portfolio" },
];
const advancedNavigation: NavigationItem[] = [
  { href: "/playbook", icon: BookOpenText, key: "playbook" },
  { href: "/charts", icon: ChartNoAxesCombined, key: "charts" },
  { href: "/monitors", icon: Radar, key: "monitors" },
  { href: "/agenda", icon: CalendarDays, key: "agenda" },
  { href: "/retro", icon: Workflow, key: "retro" },
  { href: "/scorecards", icon: ListChecks, key: "scorecards" },
  { href: "/capabilities", icon: Blocks, key: "capabilities" },
  { href: "/operations", icon: SlidersHorizontal, key: "operations" },
];

const AGENT_RAIL_STORAGE_KEY = "trading-partner-agent-rail-collapsed";

export function ConsoleShell({
  active,
  children,
  pageActions,
}: {
  active: ConsolePageKey;
  children: ReactNode;
  pageActions?: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(true);
  const [agentRailCollapsed, setAgentRailCollapsed] = useState(true);
  const [agentLoaded, setAgentLoaded] = useState(false);
  const [overlayViewport, setOverlayViewport] = useState(false);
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
      const overlayViewport = window.matchMedia("(max-width: 1100px)").matches;
      const agentRequested = new URLSearchParams(window.location.search).get("agent") === "open";
      const nextSidebarCollapsed = true;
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
      // The compact navigation remains usable when storage is unavailable.
    }
  }, []);

  const applySidebarCollapsed = useCallback((next: boolean) => {
    if (!next) navigationReturnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setCollapsed(next);
    document.documentElement.classList.toggle("sidebar-collapsed", next);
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
      applySidebarCollapsed(true);
      if (event.matches) {
        applyAgentRailCollapsed(true);
      }
    }
    media.addEventListener("change", handleViewportChange);
    return () => media.removeEventListener("change", handleViewportChange);
  }, [applyAgentRailCollapsed, applySidebarCollapsed]);

  useEffect(() => {
    function handleKeyDown(event: globalThis.KeyboardEvent) {
      const modifier = event.metaKey || event.ctrlKey;
      if (modifier && event.shiftKey && event.key.toLowerCase() === "l") {
        event.preventDefault();
        const next = !collapsed;
        if (overlayViewport && !next) applyAgentRailCollapsed(true);
        applySidebarCollapsed(next);
        return;
      }
      if (modifier && event.shiftKey && event.key.toLowerCase() === "a") {
        event.preventDefault();
        setAgentRailCollapsed((current) => {
          const next = !current;
          if (overlayViewport && !next) applySidebarCollapsed(true);
          document.documentElement.classList.toggle("agent-rail-collapsed", next);
          try { window.localStorage.setItem(AGENT_RAIL_STORAGE_KEY, String(next)); } catch { /* noop */ }
          return next;
        });
        return;
      }
      if (event.key === "Escape" && window.matchMedia("(max-width: 1100px)").matches) {
        applySidebarCollapsed(true);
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
    applySidebarCollapsed(next);
  }

  function toggleAgentRail() {
    const next = !agentRailCollapsed;
    if (overlayViewport && !next) applySidebarCollapsed(true);
    applyAgentRailCollapsed(next);
  }

  useEffect(() => {
    if (!agentRailCollapsed) setAgentLoaded(true);
  }, [agentRailCollapsed]);

  useEffect(() => {
    const open = () => {
      if (overlayViewport) applySidebarCollapsed(true);
      applyAgentRailCollapsed(false);
    };
    window.addEventListener("tp:copilot-load", open);
    return () => window.removeEventListener("tp:copilot-load", open);
  }, [applyAgentRailCollapsed, applySidebarCollapsed, overlayViewport]);

  const overlayOpen = overlayViewport && (!collapsed || !agentRailCollapsed);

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
              height="40"
              src="/assets/trading-partner-brand/logo.png"
              width="40"
            />
            <span className="brand-copy">
              <strong>Trading Partner</strong>
              <small>Workspace</small>
            </span>
          </Link>
          {overlayViewport && <IconButton aria-label="Close Navigation Drawer" className="navigation-drawer-close"
            onClick={() => applySidebarCollapsed(true)}><PanelLeftClose aria-hidden="true" /></IconButton>}
        </div>
        <nav className="nav-list" aria-label="Console Navigation">
          {navigation.map((item) => {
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
                key={item.key}
              >
                <Icon aria-hidden="true" className="nav-icon" strokeWidth={1.7} />
                <span className="nav-label">{label}</span>
              </Link>
            );
          })}
        </nav>
        <div className="sidebar-advanced">
          <span className="nav-section-label">Explore</span>
          <nav className="nav-list" aria-label="Advanced Navigation">
            {advancedNavigation.map(item => <Link key={item.key} href={item.href} prefetch={false}
              aria-label={CONSOLE_PAGE_LABELS[item.key]} data-label={CONSOLE_PAGE_LABELS[item.key]}
              aria-current={item.key === active ? "page" : undefined} title={CONSOLE_PAGE_LABELS[item.key]}
              className={item.key === active ? "nav-item active" : "nav-item"}>
              <item.icon aria-hidden="true" className="nav-icon" strokeWidth={1.7} />
              <span className="nav-label">{CONSOLE_PAGE_LABELS[item.key]}</span>
            </Link>)}
          </nav>
        </div>
        <div className="sidebar-bottom">
          {lanMode ? (
            <Button className="lan-sign-out" onClick={signOutLanSession} type="button">
              <LogOut aria-hidden="true" />
              <span className="theme-switch-label">Sign Out LAN Session</span>
            </Button>
          ) : null}
          <div className="sidebar-foot">
            <span className="pulse-dot" />
            <div className="sidebar-foot-copy">
              <strong>{lanMode ? "Trusted LAN" : "Loopback only"}</strong>
              <small>{lanMode ? "AUTHENTICATED · API LOCAL" : "127.0.0.1 · GATED ACTIONS"}</small>
            </div>
          </div>
        </div>
      </aside>
      <DismissLayer
        aria-label="Close Open Side Panel"
        className={`workspace-pane-backdrop${overlayOpen ? " visible" : ""}`}
        onClick={() => {
          applySidebarCollapsed(true);
          applyAgentRailCollapsed(true);
        }}
        tabIndex={-1}
        type="button"
      />
      <main className="main-content" inert={overlayOpen}>
        <GlobalNotifications />
        <header className="global-header">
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
              <span className="pulse-dot" /> {lanMode ? "LAN session" : "Local workspace"}
            </div>
            {pageActions ? <div className="page-level-actions">{pageActions}</div> : null}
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
        {children}
      </main>
      {agentLoaded && <AgentRail
        collapsed={agentRailCollapsed}
        onCollapsedChange={applyAgentRailCollapsed}
        overlayViewport={overlayViewport}
      />}
    </div>
  );
}

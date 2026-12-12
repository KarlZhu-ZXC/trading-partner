import { evidenceImpactHistoryBoundaryScript } from "./lib/evidence-impact-history-boundary";
import { DesignPreviewNotice } from "./components/design-preview-notice";
import { commonScope } from "./styles/scopes";
import type { Metadata } from "next";
import { AccountAliasesProvider } from "./components/account-aliases";
import {
  AGENT_RAIL_MAX_WIDTH,
  AGENT_RAIL_MIN_WIDTH,
} from "./lib/agent-rail-layout.mjs";
import "./globals.css";

export const metadata: Metadata = {
  title: "Trading Partner · Local Hub",
  description: "Trading Partner local operations, investment research, and shared Copilot console.",
  icons: {
    icon: [{ url: "/assets/trading-partner-brand/logo.png", type: "image/png" }],
    apple: [{ url: "/assets/trading-partner-brand/logo.png", type: "image/png" }],
  },
};

const appearanceInitScript = `
  try {
    var storedTheme = localStorage.getItem("trading-partner-theme");
    document.documentElement.dataset.theme = storedTheme === "dark" ? "dark" : "light";
  } catch (_) {
    document.documentElement.dataset.theme = "light";
  }

  try {
    var density = localStorage.getItem("tp-density");
    if (density === "compact" || density === "relaxed") document.documentElement.dataset.density = density;
    if (localStorage.getItem("tp-motion") === "reduced") document.documentElement.dataset.motion = "reduced";
  } catch (_) {}

  try {
    var overlayViewport = window.matchMedia("(max-width: 1100px)").matches;
    var agentRequested = new URLSearchParams(window.location.search).get("agent") === "open";
    var storedSidebarCollapsed = localStorage.getItem("trading-partner-sidebar-collapsed");
    var sidebarCollapsed = overlayViewport ? true : storedSidebarCollapsed === "true";
    document.documentElement.classList.toggle("sidebar-collapsed", sidebarCollapsed);
  } catch (_) {
    document.documentElement.classList.remove("sidebar-collapsed");
  }

  try {
    var agentRailCollapsed = agentRequested ? false : overlayViewport || localStorage.getItem("trading-partner-agent-rail-collapsed") !== "false";
    document.documentElement.classList.toggle("agent-rail-collapsed", agentRailCollapsed);
    var storedAgentRailWidth = Number(localStorage.getItem("trading-partner-agent-rail-width"));
    if (Number.isFinite(storedAgentRailWidth) && storedAgentRailWidth >= ${AGENT_RAIL_MIN_WIDTH} && storedAgentRailWidth <= ${AGENT_RAIL_MAX_WIDTH}) {
      document.documentElement.style.setProperty("--agent-rail-user-width", storedAgentRailWidth + "px");
    }
  } catch (_) {
    document.documentElement.classList.add("agent-rail-collapsed");
  }
`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html data-theme="light" lang="zh-CN" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: evidenceImpactHistoryBoundaryScript }} />
        <script dangerouslySetInnerHTML={{ __html: appearanceInitScript }} />
      </head>
      <body className={commonScope}><AccountAliasesProvider><DesignPreviewNotice />{children}</AccountAliasesProvider></body>
    </html>
  );
}

import {
  AgentPendingAction,
  AgentFailureNotice,
  AgentReceipt,
  AgentStreamEvent,
  parsePendingAction,
  parseAgentFailureNotice,
  parseReceipt,
  parseCopilotResearch,
  type CopilotResearch,
} from "./agent-api";
import { asRecord, textStrict as text } from "./coerce";
import { safeArtifactLinks, safeWebLinks } from "./presentation-links";

type Dict = Record<string, unknown>;

export type AgentStreamPhase = "waiting" | "tool" | "streaming" | "complete";

/**
 * Canonical stream state for the Agent Rail. Keeping the lifecycle and
 * confirmation boundary here prevents a second UI controller from emerging.
 */
export type AgentStreamSnapshot = {
  turnId: string | null;
  research: CopilotResearch | null;
  phase: AgentStreamPhase;
  draft: string;
  receipts: AgentReceipt[];
  sourceUrls: string[];
  artifactUrls: string[];
  pendingSummary: string | null;
  pendingAction: { action: AgentPendingAction; token: string } | null;
  error: string | null;
  failureNotice: AgentFailureNotice | null;
};

export const EMPTY_AGENT_STREAM: AgentStreamSnapshot = {
  turnId: null,
  research: null,
  phase: "waiting",
  draft: "",
  receipts: [],
  sourceUrls: [],
  artifactUrls: [],
  pendingSummary: null,
  pendingAction: null,
  error: null,
  failureNotice: null,
};

export function mergeAgentReceipts(items: AgentReceipt[]): AgentReceipt[] {
  const byId = new Map<string, AgentReceipt>();
  for (const item of items) {
    if (item.receipt_id) byId.set(item.receipt_id, item);
  }
  return Array.from(byId.values()).sort((left, right) =>
    String(right.created_at ?? "").localeCompare(String(left.created_at ?? "")),
  );
}

function firstText(source: Dict, keys: string[]): string {
  for (const key of keys) {
    const candidate = text(source[key]);
    if (candidate) return candidate;
  }
  return "";
}

export function reduceAgentStream(
  snapshot: AgentStreamSnapshot,
  event: AgentStreamEvent,
): AgentStreamSnapshot {
  if (event.jsonError) {
    return { ...snapshot, error: "Copilot 流返回了无效的事件数据包。" };
  }

  const payload = asRecord(event.payload);
  switch (event.event) {
    case "message_started":
      return {
        ...snapshot,
        turnId: text(payload.turn_id) || null,
        research: null,
        phase: "waiting",
        error: null,
        failureNotice: null,
      };
    case "research_progress":
      if (!snapshot.turnId || text(payload.turn_id) !== snapshot.turnId) return snapshot;
      return { ...snapshot, research: parseCopilotResearch(payload.research) };
    case "tool_started":
      return { ...snapshot, phase: "tool", error: null };
    case "tool_finished": {
      const receipt = parseReceipt(payload.receipt ?? payload);
      if (!receipt) return snapshot;
      return {
        ...snapshot,
        phase: "tool",
        receipts: mergeAgentReceipts([...snapshot.receipts, receipt]),
        artifactUrls: safeArtifactLinks(payload.artifact_url, snapshot.artifactUrls),
      };
    }
    case "text_delta": {
      const delta = firstText(payload, ["text_delta", "delta", "text", "content"])
        || (typeof event.payload === "string" ? event.payload : "");
      return delta
        ? { ...snapshot, phase: "streaming", draft: snapshot.draft + delta, error: null }
        : snapshot;
    }
    case "pending_action": {
      const action = parsePendingAction(payload.pending_action ?? payload);
      const token = text(payload.confirmation_token);
      return {
        ...snapshot,
        phase: "tool",
        pendingSummary: action?.presented_summary
          || firstText(payload, ["presented_summary", "summary", "message"])
          || "此操作需要明确的决策。",
        pendingAction: action && token ? { action, token } : null,
      };
    }
    case "completed": {
      const finalText = firstText(payload, ["text", "content", "answer"])
        || (typeof event.payload === "string" ? event.payload : "");
      const sourceValue = payload.web_source_urls ?? payload.source_urls;
      return {
        ...snapshot,
        phase: "complete",
        draft: finalText || snapshot.draft,
        sourceUrls: safeWebLinks(sourceValue, snapshot.sourceUrls),
        artifactUrls: safeArtifactLinks(payload.artifact_urls, snapshot.artifactUrls),
        failureNotice: null,
      };
    }
    case "failed": {
      const failureNotice = parseAgentFailureNotice(payload.notification);
      return {
        ...snapshot,
        phase: "complete",
        failureNotice,
        error: failureNotice
          ? null
          : firstText(payload, ["message", "detail", "error", "code"])
            || "Copilot 流程在完成前失败。",
      };
    }
    case "cancelled":
      return {
        ...snapshot,
        phase: "complete",
        error: null,
        pendingSummary: "本次操作已被取消。将不会启动新的工具调用。",
      };
    default:
      return snapshot;
  }
}

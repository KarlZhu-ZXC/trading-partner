"use client";

import { displayCode } from "../lib/display-code";
import { useActiveTarget } from "../lib/reading-target";
import { asRecord } from "../lib/coerce";

import { displayDate } from "../lib/coerce";
import { ResizeHandle } from "./ui/controls";

import {
  Archive,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  GripVertical,
  History,
  ImagePlus,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
  RotateCcw,
  Settings2,
  Square,
  TriangleAlert,
  Wrench,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  AgentConversation,
  AgentFailureNotice,
  AgentMessage,
  AgentPendingAction,
  AgentPreferences,
  AgentProviderModelCatalog,
  AgentReceipt,
  AgentStatus,
  AgentTurn,
  AgentConversationMetrics,
  AgentImageInput,
  type CopilotResearchConfig,
  researchConfigFromReceipt,
  archiveAgentConversation,
  cancelAgentTurn,
  collectEphemeralContext,
  createAgentConversation,
  decideAgentPendingAction,
  fetchAgentConversations,
  fetchAgentConversationMetrics,
  fetchAgentMessages,
  fetchAgentPendingActions,
  fetchAgentProviderModels,
  fetchAgentPreferences,
  fetchAgentReceipts,
  fetchAgentStatus,
  fetchAgentTurns,
  reissueAgentPendingAction,
  resetAgentPreferences,
  updateAgentPreferences,
} from "../lib/agent-api";
import {
  AGENT_IMAGE_MAX_COUNT, AGENT_IMAGE_MAX_TOTAL_BYTES, AGENT_IMAGE_MEDIA_TYPES,
  type ComposerImage, readImageFile, restoreImageAttachment,
} from "../lib/composer-images";
import { QUESTION_RESEARCH_EVENT, validQuestionContext, type PreparedQuestionResearch } from "../lib/question-research";
import { ASSOCIATION_DRAFT_EVENT, associationNeedsContributorConsent, hasAssociationReceipt, parsePreparedAssociation, type AssociationDraftOffer, type PreparedAssociation } from "../lib/association-suggestions";
import { PROCESS_PROMPT_PREFIX } from "../lib/process-materials";
import { TECHNICAL_DRAFT_EVENT, TECHNICAL_PROMPT_PREFIX, type TechnicalDraftOffer } from "../lib/technical-explanation";
import { CopilotResearchControls } from "./copilot-research-controls";
import { CopilotResearchProgress, CopilotResearchProfiles } from "./copilot-research-progress";
import researchStyles from "./copilot-research-progress.module.css";
import { AgentMessageContent } from "./agent-message-content";
import {
  AgentArtifactGallery,
  AgentMessageCard,
  AgentReceiptCard,
} from "./agent-message-card";
import { FormActions, Badge, ConfirmationDialog, Disclosure, RequiredMark } from "./ui";
import { Button, IconButton, Input, Select, SelectableRow, Textarea, TextLink } from "./ui/controls";
import {
  AGENT_RAIL_DEFAULT_WIDTH,
  AGENT_RAIL_MAX_VIEWPORT_RATIO,
  AGENT_RAIL_MAX_WIDTH,
  AGENT_RAIL_MIN_WIDTH,
} from "../lib/agent-rail-layout.mjs";
import { mergeAgentReceipts } from "../lib/agent-stream";
import { useAgentConversation } from "../lib/use-agent-conversation";
const AGENT_PROVIDER_STORAGE_KEY = "trading-partner-agent-provider-id";
const LEGACY_AGENT_PROVIDER_STORAGE_KEY = "trading-partner-agent-model-id";
const AGENT_MODEL_STORAGE_KEY = "trading-partner-agent-model-name";
const AGENT_REASONING_STORAGE_KEY = "trading-partner-agent-reasoning-effort";
const AGENT_RAIL_WIDTH_STORAGE_KEY = "trading-partner-agent-rail-width";
const AGENT_DISMISSED_FAILURES_STORAGE_KEY = "trading-partner-agent-dismissed-failures";
function scopedAgentStorageKey(
  base: string,
  providerId: string,
  modelName?: string,
): string {
  return [base, providerId, modelName].filter(Boolean).join(":");
}

function readAgentStorage(key: string): string {
  try {
    return window.localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function writeAgentStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // The current-session selection remains usable without persistent storage.
  }
}

function readDismissedFailureKeys(): Set<string> {
  try {
    const value = JSON.parse(window.localStorage.getItem(AGENT_DISMISSED_FAILURES_STORAGE_KEY) ?? "[]");
    if (!Array.isArray(value)) return new Set();
    return new Set(value.filter((item): item is string =>
      typeof item === "string" && /^[A-Za-z0-9_.:-]{1,320}$/.test(item)).slice(-50));
  } catch {
    return new Set();
  }
}

type AgentRailProps = {
  collapsed: boolean;
  overlayViewport: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
};

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

function initialTitle(conversation: AgentConversation): string {
  return conversation.title || "未命名对话";
}

function statusLabel(status: AgentStatus | null, loading: boolean): string {
  if (loading) return "检查中";
  if (!status) return "离线";
  if (!status.enabled) return "未启用";
  if (!status.configured) return "需要配置";
  return "已就绪";
}

function AgentFailureNotification({
  notice,
  disabled,
  onDismiss,
  onRetry,
}: {
  notice: AgentFailureNotice;
  disabled: boolean;
  onDismiss: () => void;
  onRetry: () => void;
}) {
  return (
    <section
      aria-label="Copilot 服务异常通知"
      className="agent-failure-notification"
      role="alert"
    >
      <header>
        <TriangleAlert aria-hidden="true" size={14} />
        <div><strong>{notice.title}</strong><code>{notice.code}</code></div>
        <IconButton
          aria-label="取消服务商错误通知"
          className="agent-failure-dismiss"
          onClick={onDismiss}
          title="关闭通知"
          type="button"
        >
          <X aria-hidden="true" size={12} />
        </IconButton>
      </header>
      <p>{notice.explanation}</p>
      <dl>
        {notice.provider_id && <div><dt>服务商</dt><dd>{notice.provider_id}</dd></div>}
        {notice.model && <div><dt>模型</dt><dd>{notice.model}</dd></div>}
        {notice.http_status !== null && (
          <div><dt>HTTP 状态</dt><dd>{displayCode(notice.http_status)}</dd></div>
        )}
        {notice.retryable !== null && (
          <div><dt>可重试</dt><dd>{notice.retryable ? "是" : "否"}</dd></div>
        )}
        {notice.attempts !== null && <div><dt>尝试次数</dt><dd>{notice.attempts}</dd></div>}
      </dl>
      <footer>
        <span>{displayCode(notice.next_action)}</span>
        <Button className="agent-failure-retry" disabled={disabled} onClick={onRetry} size="sm" type="button">
          <RefreshCw aria-hidden="true" size={11} /> 重试本轮
        </Button>
      </footer>
    </section>
  );
}

export function AgentRail({ collapsed, overlayViewport, onCollapsedChange }: AgentRailProps) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [preferences, setPreferences] = useState<AgentPreferences | null>(null);
  const [preferenceDraft, setPreferenceDraft] = useState<AgentPreferences | null>(null);
  const [preferencesLoading, setPreferencesLoading] = useState(false);
  const [metrics, setMetrics] = useState<Record<string, AgentConversationMetrics>>({});
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [conversations, setConversations] = useState<AgentConversation[]>([]);
  const [conversationsLoading, setConversationsLoading] = useState(true);
  const [conversationsError, setConversationsError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Record<string, AgentMessage[]>>({});
  const [receipts, setReceipts] = useState<Record<string, AgentReceipt[]>>({});
  const [pendingActions, setPendingActions] = useState<Record<string, AgentPendingAction[]>>({});
  const [turns, setTurns] = useState<Record<string, AgentTurn[]>>({});
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [messagesError, setMessagesError] = useState<string | null>(null);
  const reading = useActiveTarget();
  const [composer, setComposer] = useState("");
  const [questionPrepared, setQuestionPrepared] = useState<PreparedQuestionResearch | null>(null);
  const reviewedDraftKind = useRef<"process" | "technical" | null>(null);
  const [associationPrepared, setAssociationPrepared] = useState<PreparedAssociation | null>(null);
  const [associationConsent, setAssociationConsent] = useState(false);
  const [contributorConsent, setContributorConsent] = useState(false);
  const [composerImages, setComposerImages] = useState<ComposerImage[]>([]);
  const [composerComposing, setComposerComposing] = useState(false);
  const [selectedProviderId, setSelectedProviderId] = useState("");
  const [providerCatalogs, setProviderCatalogs] = useState<Record<string, AgentProviderModelCatalog>>({});
  const [providerModelsLoading, setProviderModelsLoading] = useState(false);
  const [providerModelsError, setProviderModelsError] = useState<string | null>(null);
  const [modelCatalogRetry, setModelCatalogRetry] = useState(0);
  const [selectedModelName, setSelectedModelName] = useState("");
  const [selectedReasoningEffort, setSelectedReasoningEffort] = useState("");
  const [researchConfig, setResearchConfig] = useState<CopilotResearchConfig>({ research_mode: "standard", research_max_seconds: 180, research_max_model_calls: 8, research_max_tool_calls: 24 });
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [archiveConfirmation, setArchiveConfirmation] = useState(false);
  const [railWidth, setRailWidth] = useState(AGENT_RAIL_DEFAULT_WIDTH);
  const [focusMode, setFocusMode] = useState(false);
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [dismissedFailureKeys, setDismissedFailureKeys] = useState<Set<string>>(() => new Set());
  const refreshControllers = useRef(new Map<string, AbortController>());
  const modelCatalogController = useRef<AbortController | null>(null);
  const railRef = useRef<HTMLElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const copyResetTimer = useRef<number | null>(null);
  const {
    streams,
    isStreaming,
    updateStream,
    sendMessage: streamMessage,
    retryTurn: retryStream,
    reconnectTurn,
    abortStream,
    abortReconnect,
  } = useAgentConversation({
    reducer: {
      completedSourceLinks: "safe",
      artifactLinks: "safe",
      pendingActionFallback: "此操作需要明确的决策。",
    },
  });

  useEffect(() => {
    setDismissedFailureKeys(readDismissedFailureKeys());
  }, []);

  const selectedConversation = useMemo(
    () => conversations.find((item) => item.conversation_id === selectedId) ?? null,
    [conversations, selectedId],
  );
  const selectedMessages = selectedId ? messages[selectedId] ?? [] : [];
  const selectedReceipts = selectedId ? receipts[selectedId] ?? [] : [];
  const selectedPendingActions = selectedId ? pendingActions[selectedId] ?? [] : [];
  const selectedTurns = selectedId ? turns[selectedId] ?? [] : [];
  const selectedMetrics = selectedId ? metrics[selectedId] ?? null : null;
  const selectedStream = selectedId ? streams[selectedId] : undefined;
  const selectedStreaming = selectedId ? isStreaming(selectedId) : false;
  const currentReceipts = useMemo(
    () => mergeAgentReceipts([...selectedReceipts, ...(selectedStream?.receipts ?? [])]),
    [selectedReceipts, selectedStream?.receipts],
  );
  const inlineReceipts = useMemo(() => {
    const userToAssistant = new Map(
      selectedTurns.flatMap((turn) => turn.assistant_message_id
        ? [[turn.user_message_id, turn.assistant_message_id] as const]
        : []),
    );
    const grouped = new Map<string, AgentReceipt[]>();
    for (const receipt of currentReceipts) {
      const messageId = receipt.message_id ?? "";
      const targetId = userToAssistant.get(messageId) ?? messageId;
      if (!targetId) continue;
      grouped.set(targetId, [...(grouped.get(targetId) ?? []), receipt]);
    }
    return grouped;
  }, [currentReceipts, selectedTurns]);
  const unlinkedReceipts = useMemo(() => {
    const linked = new Set(Array.from(inlineReceipts.values()).flatMap((items) =>
      items.map((item) => item.receipt_id)));
    return currentReceipts.filter((receipt) => !linked.has(receipt.receipt_id));
  }, [currentReceipts, inlineReceipts]);
  const configuredProviderOptions = useMemo(
    () => status?.providers ?? status?.models ?? [],
    [status],
  );
  const providerOptions = useMemo(() => configuredProviderOptions.length ? [{
    id: "auto",
    provider: "自动",
    model: "",
    api_style: "auto",
    reasoning_mode: "none",
    reasoning_effort: null,
    reasoning_efforts: [],
    native_web_search: "provider_default",
    is_default: false,
  }, ...configuredProviderOptions] : [], [configuredProviderOptions]);
  const runtimeComponents = useMemo(
    () => Object.entries(status?.components ?? {}),
    [status?.components],
  );
  const selectedProvider = useMemo(
    () => providerOptions.find((item) => item.id === selectedProviderId) ?? null,
    [providerOptions, selectedProviderId],
  );
  const selectedCatalog = selectedProviderId ? providerCatalogs[selectedProviderId] : undefined;
  const providerModelOptions = useMemo(
    () => selectedCatalog?.models ?? (selectedProvider ? [{
      id: selectedProvider.model,
      label: selectedProvider.model,
      reasoning_efforts: selectedProvider.reasoning_efforts,
      is_default: true,
    }] : []),
    [selectedCatalog, selectedProvider],
  );
  const selectedProviderModel = useMemo(
    () => providerModelOptions.find((item) => item.id === selectedModelName) ?? null,
    [providerModelOptions, selectedModelName],
  );
  const reasoningOptions = useMemo(
    () => selectedProviderModel?.reasoning_efforts ?? selectedProvider?.reasoning_efforts ?? [],
    [selectedProvider, selectedProviderModel],
  );
  const latestTurn = selectedTurns[0] ?? null;
  const failureNotice = selectedStream?.failureNotice ?? latestTurn?.failure_notice ?? null;
  const failureNoticeKey = failureNotice
    ? selectedStream?.turnId
      ?? latestTurn?.turn_id
      ?? `${selectedId ?? "none"}:${failureNotice.code}:${failureNotice.provider_id ?? "none"}:${failureNotice.model ?? "none"}`
    : null;
  const visibleFailureNotice = failureNotice
    && failureNoticeKey
    && !dismissedFailureKeys.has(failureNoticeKey)
    ? failureNotice
    : null;
  const durableTurnActive = latestTurn?.status === "RUNNING" || latestTurn?.status === "WAITING_TOOL";
  const durablePendingAction = selectedPendingActions.find((item) => item.status === "PRESENTED") ?? null;
  const streamPendingAction = selectedStream?.pendingAction ?? null;
  const actionablePending = streamPendingAction?.action ?? durablePendingAction;
  const actionableToken = streamPendingAction
    && streamPendingAction.action.action_id === actionablePending?.action_id
    ? streamPendingAction.token
    : null;

  const maximumRailWidth = useCallback(() => {
    if (typeof window === "undefined") return AGENT_RAIL_MAX_WIDTH;
    return Math.max(
      AGENT_RAIL_MIN_WIDTH,
      Math.min(AGENT_RAIL_MAX_WIDTH, Math.floor(window.innerWidth * AGENT_RAIL_MAX_VIEWPORT_RATIO)),
    );
  }, []);

  const dismissFailureNotice = useCallback(() => {
    if (!failureNoticeKey) return;
    setDismissedFailureKeys((current) => {
      const next = new Set([...current, failureNoticeKey]);
      try {
        window.localStorage.setItem(
          AGENT_DISMISSED_FAILURES_STORAGE_KEY,
          JSON.stringify(Array.from(next).slice(-50)),
        );
      } catch {
        // The current-tab dismissal remains effective when storage is unavailable.
      }
      return next;
    });
  }, [failureNoticeKey]);

  // Tracks the applied width for the window-resize listener without putting
  // railWidth itself into that effect's dependencies, which would re-register
  // the listener on every pixel of a drag.
  const appliedRailWidthRef = useRef(AGENT_RAIL_DEFAULT_WIDTH);
  const applyRailWidth = useCallback((value: number, persist = false) => {
    const next = Math.max(AGENT_RAIL_MIN_WIDTH, Math.min(maximumRailWidth(), Math.round(value)));
    appliedRailWidthRef.current = next;
    setRailWidth(next);
    document.documentElement.style.setProperty("--agent-rail-user-width", `${next}px`);
    if (persist) {
      try {
        window.localStorage.setItem(AGENT_RAIL_WIDTH_STORAGE_KEY, String(next));
      } catch {
        // The current-session width remains usable when storage is unavailable.
      }
    }
  }, [maximumRailWidth]);

  useEffect(() => {
    let stored = AGENT_RAIL_DEFAULT_WIDTH;
    try {
      const parsed = Number(window.localStorage.getItem(AGENT_RAIL_WIDTH_STORAGE_KEY));
      if (Number.isFinite(parsed)) stored = parsed;
    } catch {
      // Keep the default width.
    }
    applyRailWidth(stored);
    const handleResize = () => applyRailWidth(appliedRailWidthRef.current);
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, [applyRailWidth]);

  useEffect(() => {
    document.documentElement.classList.toggle("agent-focus-mode", focusMode && !overlayViewport);
    return () => document.documentElement.classList.remove("agent-focus-mode");
  }, [focusMode, overlayViewport]);

  useEffect(() => {
    if (!overlayViewport || collapsed || !railRef.current) return;
    const rail = railRef.current;
    const previouslyFocused = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const focusable = () => Array.from(rail.querySelectorAll<HTMLElement>(
      'button:not([disabled]), a[href], select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )).filter((item) => item.offsetParent !== null);
    window.requestAnimationFrame(() => (composerRef.current ?? focusable()[0])?.focus());
    const trapFocus = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const items = focusable();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    rail.addEventListener("keydown", trapFocus);
    return () => {
      rail.removeEventListener("keydown", trapFocus);
      if (previouslyFocused?.isConnected) previouslyFocused.focus();
    };
  }, [collapsed, overlayViewport]);

  useEffect(() => () => {
    if (copyResetTimer.current !== null) window.clearTimeout(copyResetTimer.current);
  }, []);

  useEffect(() => {
    if (providerOptions.length === 0) {
      setSelectedProviderId("");
      return;
    }
    let stored = "";
    try {
      stored = status?.default_model_id === "agy"
        ? readAgentStorage(AGENT_PROVIDER_STORAGE_KEY + ":agy")
        : readAgentStorage(AGENT_PROVIDER_STORAGE_KEY) || readAgentStorage(LEGACY_AGENT_PROVIDER_STORAGE_KEY);
    } catch {
      // Private-mode storage failures fall back to the default provider.
    }
    const next = providerOptions.some((item) => item.id === stored)
      ? stored
      : status?.default_model_id ?? providerOptions[0].id;
    setSelectedProviderId(next);
  }, [providerOptions, status?.default_model_id]);

  useEffect(() => {
    modelCatalogController.current?.abort();
    if (selectedProviderId === "auto") {
      setSelectedModelName("");
      setSelectedReasoningEffort("");
      setProviderModelsLoading(false);
      setProviderModelsError(null);
      return;
    }
    if (!selectedProviderId || !selectedProvider) {
      setSelectedModelName("");
      setProviderModelsError(null);
      return;
    }
    const controller = new AbortController();
    modelCatalogController.current = controller;
    setProviderModelsLoading(true);
    setProviderModelsError(null);
    void fetchAgentProviderModels(selectedProviderId, false, controller.signal)
      .then((catalog) => {
        if (controller.signal.aborted) return;
        setProviderCatalogs((current) => ({ ...current, [selectedProviderId]: catalog }));
        const stored = readAgentStorage(
          scopedAgentStorageKey(AGENT_MODEL_STORAGE_KEY, selectedProviderId),
        ) || readAgentStorage(AGENT_MODEL_STORAGE_KEY);
        const next = catalog.models.some((item) => item.id === stored)
          ? stored
          : catalog.default_model ?? catalog.models[0]?.id ?? selectedProvider.model;
        setSelectedModelName(next);
        writeAgentStorage(
          scopedAgentStorageKey(AGENT_MODEL_STORAGE_KEY, selectedProviderId),
          next,
        );
      })
      .catch((error) => {
        if (controller.signal.aborted || isAbortError(error)) return;
        setProviderModelsError("实时模型列表不可用，将使用配置的默认值。");
        setProviderCatalogs((current) => {
          const next = { ...current };
          delete next[selectedProviderId];
          return next;
        });
        setSelectedModelName(selectedProvider.model);
      })
      .finally(() => {
        if (!controller.signal.aborted) setProviderModelsLoading(false);
      });
    return () => controller.abort();
  }, [selectedProvider, selectedProviderId, modelCatalogRetry]);

  useEffect(() => {
    const stored = readAgentStorage(
      scopedAgentStorageKey(
        AGENT_REASONING_STORAGE_KEY,
        selectedProviderId,
        selectedModelName,
      ),
    ) || readAgentStorage(AGENT_REASONING_STORAGE_KEY);
    setSelectedReasoningEffort(reasoningOptions.includes(stored) ? stored : "");
  }, [selectedModelName, selectedProviderId, reasoningOptions]);

  function selectProvider(providerId: string) {
    if (!providerOptions.some((item) => item.id === providerId)) return;
    setSelectedProviderId(providerId);
    setSelectedModelName("");
    writeAgentStorage(AGENT_PROVIDER_STORAGE_KEY + (status?.default_model_id === "agy" ? ":agy" : ""), providerId);
  }

  function selectModel(modelName: string) {
    if (!providerModelOptions.some((item) => item.id === modelName)) return;
    setSelectedModelName(modelName);
    writeAgentStorage(
      scopedAgentStorageKey(AGENT_MODEL_STORAGE_KEY, selectedProviderId),
      modelName,
    );
  }

  function selectReasoningEffort(effort: string) {
    if (effort && !reasoningOptions.includes(effort)) return;
    setSelectedReasoningEffort(effort);
    writeAgentStorage(
      scopedAgentStorageKey(
        AGENT_REASONING_STORAGE_KEY,
        selectedProviderId,
        selectedModelName,
      ),
      effort,
    );
  }

  function beginRailResize(event: ReactPointerEvent<HTMLButtonElement>) {
    if (overlayViewport) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = railWidth;
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    document.documentElement.classList.add("agent-rail-resizing");
    const handleMove = (moveEvent: PointerEvent) => {
      applyRailWidth(startWidth + startX - moveEvent.clientX);
    };
    const handleEnd = () => {
      target.releasePointerCapture(event.pointerId);
      document.documentElement.classList.remove("agent-rail-resizing");
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleEnd);
      window.removeEventListener("pointercancel", handleEnd);
      const current = Number.parseInt(
        document.documentElement.style.getPropertyValue("--agent-rail-user-width"),
        10,
      );
      applyRailWidth(Number.isFinite(current) ? current : railWidth, true);
    };
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleEnd);
    window.addEventListener("pointercancel", handleEnd);
  }

  function handleRailResizeKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (overlayViewport) return;
    let next: number | null = null;
    if (event.key === "ArrowLeft") next = railWidth + 16;
    if (event.key === "ArrowRight") next = railWidth - 16;
    if (event.key === "Home") next = AGENT_RAIL_MIN_WIDTH;
    if (event.key === "End") next = maximumRailWidth();
    if (next === null) return;
    event.preventDefault();
    applyRailWidth(next, true);
  }

  async function copyMessage(message: AgentMessage) {
    try {
      await navigator.clipboard.writeText(message.content);
      setCopiedMessageId(message.message_id);
      if (copyResetTimer.current !== null) window.clearTimeout(copyResetTimer.current);
      copyResetTimer.current = window.setTimeout(() => setCopiedMessageId(null), 1_600);
    } catch (error) {
      setActionError(errorText(error, "无法复制此消息"));
    }
  }

  async function editMessage(message: AgentMessage) {
    if (associationPrepared || hasAssociationReceipt(message.model_receipt)) { setActionError("请重新准备指定的字段和假设，以启动另一轮关联复核。已保存的提示无法像普通聊天一样重新发送。"); return; }
    if (asRecord(asRecord(message.model_receipt).research).question_context) { setActionError("重新打开已保存的问题以准备版本绑定的提示。"); return; }
    if (composer.trim() && (reviewedDraftKind.current === "process" || composer.trimStart().startsWith(PROCESS_PROMPT_PREFIX))) {
      setActionError("发送或清除已准备的复核草稿后再编辑之前的提示。");
      return;
    }
    setQuestionPrepared(null);
    reviewedDraftKind.current = null;
    setComposer(message.content);
    setComposerImages([]);
    setEditingMessageId(message.message_id);
    if (message.attachments.length > 0) {
      setActionBusy("images");
      try {
        setComposerImages(await Promise.all(message.attachments.map(restoreImageAttachment)));
      } catch (error) {
        setActionError(errorText(error, "无法重新加载所附图像。"));
      } finally {
        setActionBusy(null);
      }
    }
    window.requestAnimationFrame(() => {
      composerRef.current?.focus();
      composerRef.current?.setSelectionRange(message.content.length, message.content.length);
    });
  }

  async function addComposerImages(files: File[]) {
    if (selectedProviderId === "agy") {
      setActionError("Neon CLI 仅支持文字。请先选择支持图片的模型。");
      return;
    }
    if (associationPrepared) { setActionError("关联复核仅发送已准备好的材料，附件不可用。"); return; }
    if (files.length === 0) return;
    setActionError(null);
    const remainingSlots = AGENT_IMAGE_MAX_COUNT - composerImages.length;
    if (files.length > remainingSlots) {
      setActionError(`可附加最多 ${AGENT_IMAGE_MAX_COUNT} 图片。`);
      return;
    }
    const remainingBytes = AGENT_IMAGE_MAX_TOTAL_BYTES
      - composerImages.reduce((total, image) => total + image.byte_size, 0);
    const added: ComposerImage[] = [];
    let usedBytes = 0;
    try {
      for (const file of files) {
        const image = await readImageFile(file);
        usedBytes += image.byte_size;
        if (usedBytes > remainingBytes) {
          throw new Error("所附图片总大小不得超过4 MB。");
        }
        added.push(image);
      }
      setComposerImages((current) => [...current, ...added]);
    } catch (error) {
      setActionError(errorText(error, "无法附加此图片"));
    }
  }

  function handleImageInput(event: ChangeEvent<HTMLInputElement>) {
    void addComposerImages(Array.from(event.target.files ?? []));
    event.target.value = "";
  }

  function insertPastedText(value: string) {
    if (!value) return;
    const textarea = composerRef.current;
    if (!textarea) {
      setComposer((current) => current + value);
      return;
    }
    const start = textarea.selectionStart ?? composer.length;
    const end = textarea.selectionEnd ?? start;
    setComposer((current) => `${current.slice(0, start)}${value}${current.slice(end)}`);
    window.requestAnimationFrame(() => {
      const cursor = start + value.length;
      textarea.focus();
      textarea.setSelectionRange(cursor, cursor);
    });
  }

  function handleComposerPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    if (associationPrepared) { event.preventDefault(); return; }
    const imageFiles = Array.from(event.clipboardData.items)
      .filter((item) => item.kind === "file" && AGENT_IMAGE_MEDIA_TYPES.has(item.type))
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);
    if (imageFiles.length === 0) return;
    event.preventDefault();
    void addComposerImages(imageFiles);
    const text = event.clipboardData.getData("text/plain");
    insertPastedText(text);
  }

  async function retryMessage(message: AgentMessage) {
    if (actionBusy || selectedStreaming || durableTurnActive) return;
    if (associationPrepared || hasAssociationReceipt(message.model_receipt)) { setActionError("请重试失败的对话以沿用原授权，或重新准备关联材料。"); return; }
    const turn = selectedTurns.find((item) => item.conversation_id === selectedId && item.assistant_message_id === message.message_id);
    const original = selectedMessages.find((item) =>
      item.message_id === turn?.user_message_id && item.role === "USER" && item.conversation_id === selectedId);
    if (!original) {
      setActionError("此响应的原始提示无法验证。");
      return;
    }
    if (hasAssociationReceipt(original.model_receipt)) { setActionError("请重试失败的对话以沿用原授权，或重新准备关联材料。"); return; }
    if (asRecord(asRecord(original.model_receipt).research).question_context) { setActionError("使用失败重试或重新打开保存的问题以保留其完整上下文。"); return; }
    setActionBusy("resend");
    setActionError(null);
    try {
      const attachments = await Promise.all(original.attachments.map(restoreImageAttachment));
      await sendMessage(original.content, attachments, researchConfigFromReceipt(original.model_receipt));
    } catch (error) {
      setActionError(errorText(error, "无法重试原始提示。"));
    } finally {
      setActionBusy(null);
    }
  }

  async function retryFailedTurn() {
    if (!selectedId || !latestTurn || latestTurn.status !== "FAILED" || actionBusy) return;
    setActionError(null);
    await retryStream(
      selectedId,
      latestTurn.turn_id,
      (message) => setActionError(message),
    );
    await reloadDurableConversation(selectedId);
    await loadConversations();
  }

  async function reconnectCurrentTurn() {
    if (!selectedId || !latestTurn || !durableTurnActive || selectedStreaming) return;
    setActionBusy(`reconnect:${latestTurn.turn_id}`);
    setActionError(null);
    try {
      await reconnectTurn(
        selectedId,
        latestTurn.turn_id,
        latestTurn.status === "WAITING_TOOL" ? "tool" : "waiting",
      );
      await reloadDurableConversation(selectedId);
    } catch (error) {
      setActionError(errorText(error, "无法重新连接到此交易"));
      await reloadDurableConversation(selectedId);
    } finally {
      setActionBusy(null);
    }
  }

  function updatePreferenceDraft<K extends keyof AgentPreferences>(
    key: K,
    value: AgentPreferences[K],
  ) {
    setPreferenceDraft((current) => current ? { ...current, [key]: value } : current);
  }

  async function savePreferences() {
    if (!preferenceDraft || actionBusy) return;
    setActionBusy("preferences");
    setActionError(null);
    try {
      const value = await updateAgentPreferences(preferenceDraft);
      setPreferences(value);
      setPreferenceDraft(value);
      setPreferencesOpen(false);
    } catch (error) {
      setActionError(errorText(error, "无法保存 Copilot 偏好设置"));
      await loadPreferences();
    } finally {
      setActionBusy(null);
    }
  }

  async function resetPreferences() {
    if (!preferences || actionBusy) return;
    setActionBusy("preferences");
    setActionError(null);
    try {
      const value = await resetAgentPreferences(preferences.version);
      setPreferences(value);
      setPreferenceDraft(value);
    } catch (error) {
      setActionError(errorText(error, "无法重置 Copilot 偏好设置"));
      await loadPreferences();
    } finally {
      setActionBusy(null);
    }
  }

  const loadStatus = useCallback(async (signal?: AbortSignal) => {
    setStatusLoading(true);
    setStatusError(null);
    try {
      setStatus(await fetchAgentStatus(signal));
    } catch (error) {
      if (!isAbortError(error)) setStatusError(errorText(error, "无法读取 Copilot 状态"));
    } finally {
      if (!signal?.aborted) setStatusLoading(false);
    }
  }, []);

  const loadPreferences = useCallback(async (signal?: AbortSignal) => {
    setPreferencesLoading(true);
    try {
      const value = await fetchAgentPreferences(signal);
      setPreferences(value);
      setPreferenceDraft(value);
    } catch (error) {
      if (!isAbortError(error)) setActionError(errorText(error, "无法加载 Copilot 偏好设置"));
    } finally {
      if (!signal?.aborted) setPreferencesLoading(false);
    }
  }, []);

  const loadConversations = useCallback(async (signal?: AbortSignal) => {
    setConversationsLoading(true);
    setConversationsError(null);
    try {
      const items = await fetchAgentConversations(signal);
      setConversations(items);
      setSelectedId((current) => {
        if (current && items.some((item) => item.conversation_id === current)) return current;
        return items[0]?.conversation_id ?? null;
      });
    } catch (error) {
      if (!isAbortError(error)) setConversationsError(errorText(error, "无法加载会话"));
    } finally {
      if (!signal?.aborted) setConversationsLoading(false);
    }
  }, []);

  const reloadDurableConversation = useCallback(async (conversationId: string) => {
    refreshControllers.current.get(conversationId)?.abort();
    const controller = new AbortController();
    refreshControllers.current.set(conversationId, controller);
    if (conversationId === selectedId) {
      setMessagesLoading(true);
      setMessagesError(null);
    }
    try {
      const [nextMessages, nextReceipts, nextPendingActions, nextTurns, nextMetrics] = await Promise.all([
        fetchAgentMessages(conversationId, controller.signal),
        fetchAgentReceipts(conversationId, controller.signal),
        fetchAgentPendingActions(conversationId, controller.signal),
        fetchAgentTurns(conversationId, controller.signal),
        fetchAgentConversationMetrics(conversationId, controller.signal),
      ]);
      setMessages((current) => ({ ...current, [conversationId]: nextMessages }));
      setReceipts((current) => ({ ...current, [conversationId]: nextReceipts }));
      setPendingActions((current) => ({ ...current, [conversationId]: nextPendingActions }));
      setTurns((current) => ({ ...current, [conversationId]: nextTurns }));
      setMetrics((current) => ({ ...current, [conversationId]: nextMetrics }));
    } catch (error) {
      if (!isAbortError(error) && conversationId === selectedId) {
        setMessagesError(errorText(error, "无法加载会话消息"));
      }
    } finally {
      if (refreshControllers.current.get(conversationId) === controller) {
        refreshControllers.current.delete(conversationId);
      }
      if (conversationId === selectedId && !controller.signal.aborted) setMessagesLoading(false);
    }
  }, [selectedId]);

  useEffect(() => {
    const statusController = new AbortController();
    const conversationsController = new AbortController();
    const preferencesController = new AbortController();
    void loadStatus(statusController.signal);
    void loadConversations(conversationsController.signal);
    void loadPreferences(preferencesController.signal);
    return () => {
      statusController.abort();
      conversationsController.abort();
      preferencesController.abort();
      modelCatalogController.current?.abort();
      refreshControllers.current.forEach((controller) => controller.abort());
    };
  }, [loadConversations, loadPreferences, loadStatus]);

  useEffect(() => {
    if (!selectedId) return;
    void reloadDurableConversation(selectedId);
  }, [reloadDurableConversation, selectedId]);

  useEffect(() => {
    if (!selectedId || !latestTurn || !durableTurnActive || isStreaming(selectedId)) return;
    void reconnectTurn(
      selectedId,
      latestTurn.turn_id,
      latestTurn.status === "WAITING_TOOL" ? "tool" : "waiting",
    ).then(() => {
      void reloadDurableConversation(selectedId);
    });
    return () => abortReconnect(selectedId);
  }, [
    abortReconnect,
    durableTurnActive,
    isStreaming,
    latestTurn?.status,
    latestTurn?.turn_id,
    reconnectTurn,
    reloadDurableConversation,
    selectedId,
  ]);
  useEffect(() => {
    const receive = (event: Event) => {
      const value = (event as CustomEvent<PreparedQuestionResearch>).detail;
      if (associationPrepared || !value || !validQuestionContext(value.context) || typeof value.prompt !== "string" || value.prompt.length > 64000 || !value.question_context_token || composer.trim() || composerImages.length || selectedStreaming || durableTurnActive || actionBusy || editingMessageId) return;
      event.preventDefault();
      setQuestionPrepared(value); setComposer(value.prompt);
      setResearchConfig((current) => ({ ...current, research_mode: current.research_mode === "challenge" ? "challenge" : "research" }));
      onCollapsedChange(false);
    };
    window.addEventListener(QUESTION_RESEARCH_EVENT, receive);
    const receiveTechnical = (event: Event) => {
      const value = (event as CustomEvent<TechnicalDraftOffer>).detail;
      if (!value || typeof value.respond !== "function" || typeof value.prompt !== "string" || !value.prompt.trim() || value.prompt.length > 24000) return;
      if (!status?.enabled || !status.configured || statusLoading || conversationsLoading || conversationsError || messagesLoading || messagesError || (selectedId && (!pendingActions[selectedId] || !turns[selectedId]))) { value.respond("unavailable"); return; }
      if (composer.trim() || composerImages.length || questionPrepared || associationPrepared || selectedStreaming || durableTurnActive || actionBusy || editingMessageId || durablePendingAction) { value.respond("occupied"); return; }
      if (value.kind === "process" && !value.prompt.startsWith(PROCESS_PROMPT_PREFIX)) { value.respond("unavailable"); return; }
      reviewedDraftKind.current = value.kind ?? "technical";
      setComposer(value.prompt); setHistoryOpen(false); setPreferencesOpen(false);
      onCollapsedChange(false); value.respond("accepted");
    };
    window.addEventListener(TECHNICAL_DRAFT_EVENT, receiveTechnical);
    const receiveAssociation = (event: Event) => {
      const value = (event as CustomEvent<AssociationDraftOffer>).detail;
      if (!value || typeof value.respond !== "function") return;
      try { parsePreparedAssociation({ data: value.prepared }); } catch { value.respond("unavailable"); return; }
      if (!status?.enabled || !status.configured || statusLoading || conversationsLoading || conversationsError || messagesLoading || messagesError || (selectedId && (!pendingActions[selectedId] || !turns[selectedId]))) { value.respond("unavailable"); return; }
      if (composer.trim() || composerImages.length || questionPrepared || associationPrepared || selectedStreaming || durableTurnActive || actionBusy || editingMessageId || durablePendingAction) { value.respond("occupied"); return; }
      setAssociationPrepared(value.prepared); setComposer(value.prepared.prompt); setAssociationConsent(false); setContributorConsent(false); reviewedDraftKind.current = null;
      setResearchConfig(current => ({ ...current, research_mode: "research" })); setHistoryOpen(false); setPreferencesOpen(false);
      onCollapsedChange(false); value.respond("accepted");
    };
    window.addEventListener(ASSOCIATION_DRAFT_EVENT, receiveAssociation);
    // Lazy handoffs wait for diagnostics, so a first click cannot race runtime loading.
    if (!statusLoading && !conversationsLoading && !messagesLoading && (!selectedId || (pendingActions[selectedId] && turns[selectedId]))) window.dispatchEvent(new Event("tp:copilot-ready"));
    return () => { window.removeEventListener(QUESTION_RESEARCH_EVENT, receive); window.removeEventListener(TECHNICAL_DRAFT_EVENT, receiveTechnical); window.removeEventListener(ASSOCIATION_DRAFT_EVENT, receiveAssociation); };
  }, [composer, composerImages.length, questionPrepared, associationPrepared, selectedStreaming, durableTurnActive, durablePendingAction, actionBusy, editingMessageId, onCollapsedChange, status, statusLoading, conversationsLoading, conversationsError, messagesLoading, messagesError, selectedId, pendingActions, turns]);

  useEffect(() => { setAssociationConsent(false); setContributorConsent(false); }, [selectedProviderId, selectedModelName, selectedReasoningEffort]);
  useEffect(() => {
    if (!associationPrepared) return;
    const timer = window.setTimeout(() => { setAssociationPrepared(null); setComposer(""); setAssociationConsent(false); setContributorConsent(false); setActionError("已过期的关联材料已清除。请返回所选字段重新准备。"); }, Math.max(0, Date.parse(associationPrepared.expires_at) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [associationPrepared]);

  async function sendMessage(
    contentOverride?: string,
    attachmentsOverride?: AgentImageInput[],
    researchOverride?: CopilotResearchConfig,
  ) {
    if (contentOverride === undefined && questionPrepared && Date.now() >= Date.parse(questionPrepared.expires_at)) {
      setActionError("准备问题已过期。请清除并重新准备研究。"); return;
    }
    if (selectedProviderId === "agy" && (attachmentsOverride ?? composerImages).length) {
      setActionError("请选择支持图片的模型或移除附件。");
      return;
    }
    if (associationPrepared && (contentOverride !== undefined || Date.now() >= Date.parse(associationPrepared.expires_at) || composer !== associationPrepared.prompt || !associationConsent || selectedProviderId === "auto" || !selectedProviderId || !selectedModelName || associationNeedsContributorConsent(selectedModelName) && !contributorConsent || composerImages.length || questionPrepared)) { setActionError("复核已准备的材料，选择特定服务商和模型，并授权私有内容后方可发送。"); return; }
    const outgoingResearch = associationPrepared ? { ...researchConfig, research_mode: "research" as const, association_context_token: associationPrepared.association_context_token, private_content_authorized: associationConsent, contributor_training_opt_in: contributorConsent } : contentOverride !== undefined ? researchOverride : questionPrepared
      ? { ...researchConfig, question_context_token: questionPrepared.question_context_token }
      : researchConfig;
    if (outgoingResearch && outgoingResearch.research_mode !== "standard" && (
      !Number.isInteger(outgoingResearch.research_max_seconds) || outgoingResearch.research_max_seconds < 30 || outgoingResearch.research_max_seconds > 600 ||
      !Number.isInteger(outgoingResearch.research_max_model_calls) || outgoingResearch.research_max_model_calls < 1 || outgoingResearch.research_max_model_calls > 16 ||
      !Number.isInteger(outgoingResearch.research_max_tool_calls) || outgoingResearch.research_max_tool_calls < 1 || outgoingResearch.research_max_tool_calls > 48
    )) { setActionError("研究预算必须为整数：30–600秒，1–16次模型调用，1–48次工具调用。"); return; }
    const content = associationPrepared ? associationPrepared.prompt : (contentOverride ?? composer).trim();
    const outgoingImages = contentOverride === undefined ? composerImages : attachmentsOverride ?? [];
    if (
      (!content && outgoingImages.length === 0)
      || actionBusy
      || disabledReason
      || !selectedProviderId
      || (selectedProviderId !== "auto" && !selectedModelName)
    ) return;
    // Manually selected process materials and resends must never add an incidental
    // page selection, account filter in the URL, or another active research scope.
    const processHandoff = reviewedDraftKind.current === "process" || content.startsWith(PROCESS_PROMPT_PREFIX);
    const ephemeralContext = associationPrepared || processHandoff || contentOverride !== undefined ? undefined : collectEphemeralContext();
    if (ephemeralContext && (reviewedDraftKind.current === "technical" || content.startsWith(TECHNICAL_PROMPT_PREFIX))) delete ephemeralContext.selection;
    let conversationId = processHandoff && contentOverride === undefined ? null : selectedId;
    if (!conversationId) {
      setActionBusy("new");
      setActionError(null);
      try {
        const title = content.split("\n", 1)[0].trim().slice(0, 72) || "新对话";
        const conversation = await createAgentConversation(title);
        conversationId = conversation.conversation_id;
        setConversations((current) => [conversation, ...current.filter(
          (item) => item.conversation_id !== conversation.conversation_id,
        )]);
        setSelectedId(conversationId);
      } catch (error) {
        setActionError(errorText(error, "无法创建会话"));
        return;
      } finally {
        setActionBusy(null);
      }
    }
    if (!conversationId || isStreaming(conversationId)) return;
    if (contentOverride === undefined && !questionPrepared && !associationPrepared) {
      setComposer("");
      setComposerImages([]);
      reviewedDraftKind.current = null;
    }
    setEditingMessageId(null);
    setActionError(null);
    const optimistic: AgentMessage = {
      message_id: `local-${crypto.randomUUID()}`,
      conversation_id: conversationId,
      role: "USER",
      content,
      attachments: [],
      sequence: null,
      created_at: new Date().toISOString(),
    };
    setMessages((current) => ({
      ...current,
      [conversationId]: [...(current[conversationId] ?? []), optimistic],
    }));
    const completed = await streamMessage({
      conversationId,
      content,
      attachments: outgoingImages.map(({ data_url, name }) => ({
        data_url,
        name,
      })),
      ephemeralContext,
      providerId: selectedProviderId || undefined,
      modelName: selectedModelName || undefined,
      reasoningEffort: selectedReasoningEffort || undefined,
      research: outgoingResearch,
    });
    if (associationPrepared && completed) { setAssociationPrepared(null); setComposer(""); setAssociationConsent(false); setContributorConsent(false); }
    await reloadDurableConversation(conversationId);
    await loadConversations();
  }

  async function decidePendingAction(decision: "confirm" | "reject") {
    if (!selectedId || !actionablePending || !actionableToken || actionBusy) return;
    setActionBusy(`pending:${actionablePending.action_id}`);
    setActionError(null);
    try {
      const updated = await decideAgentPendingAction(
        selectedId,
        actionablePending,
        actionableToken,
        decision,
      );
      updateStream(selectedId, {
        pendingAction: null,
        pendingSummary: `${displayCode(updated.capability)} · ${displayCode(updated.operation)} · ${displayCode(updated.status)}`,
      });
      await reloadDurableConversation(selectedId);
    } catch (error) {
      setActionError(errorText(error, `无法 ${decision} 此操作`));
    } finally {
      setActionBusy(null);
    }
  }

  async function resumePendingAction() {
    if (!selectedId || !durablePendingAction || actionBusy) return;
    setActionBusy(`reissue:${durablePendingAction.action_id}`);
    setActionError(null);
    try {
      const reissued = await reissueAgentPendingAction(selectedId, durablePendingAction);
      updateStream(selectedId, {
        phase: "complete",
        pendingSummary: reissued.action.presented_summary,
        pendingAction: reissued,
      });
      setPendingActions((current) => ({
        ...current,
        [selectedId]: (current[selectedId] ?? []).map((item) =>
          item.action_id === reissued.action.action_id ? reissued.action : item),
      }));
    } catch (error) {
      setActionError(errorText(error, "无法继续此确认"));
      await reloadDurableConversation(selectedId);
    } finally {
      setActionBusy(null);
    }
  }

  async function cancelCurrentTurn() {
    if (!selectedId || actionBusy) return;
    const turnId = selectedStream?.turnId ?? latestTurn?.turn_id;
    if (!turnId) {
      setActionError("持续的转向仍处于起步阶段，稍后尝试取消一次。");
      return;
    }
    setActionBusy(`cancel:${turnId}`);
    setActionError(null);
    try {
      const cancelled = await cancelAgentTurn(selectedId, turnId);
      abortStream(selectedId);
      setTurns((current) => ({
        ...current,
        [selectedId]: [cancelled, ...(current[selectedId] ?? []).filter(
          (item) => item.turn_id !== cancelled.turn_id,
        )],
      }));
      updateStream(selectedId, {
        phase: "complete",
        draft: "",
        error: null,
        pendingSummary: "本次操作已被取消。将不会启动新的工具调用。",
      });
      await reloadDurableConversation(selectedId);
    } catch (error) {
      setActionError(errorText(error, "无法取消此轮操作"));
      await reloadDurableConversation(selectedId);
    } finally {
      setActionBusy(null);
    }
  }

  async function newConversation() {
    if (actionBusy) return;
    setActionBusy("new");
    setActionError(null);
    try {
      const conversation = await createAgentConversation();
      setConversations((current) => [conversation, ...current.filter(
        (item) => item.conversation_id !== conversation.conversation_id,
      )]);
      setSelectedId(conversation.conversation_id);
      setHistoryOpen(false);
    } catch (error) {
      setActionError(errorText(error, "无法创建会话"));
    } finally {
      setActionBusy(null);
    }
  }

  async function archiveConversation() {
    if (!selectedConversation || actionBusy) return;
    setActionBusy("archive");
    setActionError(null);
    try {
      await archiveAgentConversation(selectedConversation.conversation_id, selectedConversation.version);
      await loadConversations();
    } catch (error) {
      setActionError(errorText(error, "无法归档此会话"));
      await loadConversations();
    } finally {
      setActionBusy(null);
    }
  }

  function handleComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || composerComposing) return;
    event.preventDefault();
    void sendMessage();
  }

  const disabledReason = !status
    ? statusError || "正在等待 Copilot 运行时诊断。"
    : !status.enabled
      ? "Copilot 尚未启用。"
      : !status.configured
        ? "Copilot 端点未配置。"
        : null;
  const canSend = Boolean(
    !disabledReason
    && !selectedStreaming
    && !durableTurnActive
    && !actionBusy
    && selectedProviderId
    && (selectedProviderId === "auto" || selectedModelName)
    && (composer.trim() || composerImages.length > 0)
    && (!associationPrepared || selectedProviderId !== "auto" && Boolean(selectedModelName) && associationConsent && (!associationNeedsContributorConsent(selectedModelName) || contributorConsent) && Date.now() < Date.parse(associationPrepared.expires_at)),
  );
  const statusTone = disabledReason ? "attention" : "ready";

  function renderComposer() {
    return (
      <form className={`agent-rail-composer ${researchStyles.composer}`} onSubmit={(event) => { event.preventDefault(); void sendMessage(); }}>
        {selectedProviderId === "agy" && <small>本机 agy CLI · 仅文字 · 由当前登录账号请求 Neon 云端推理</small>}
        {reading?.instrument && !questionPrepared && !associationPrepared && !editingMessageId &&
          !composer.trim() && !composerImages.length && !disabledReason && <Button size="sm" wrap
            disabled={Boolean(selectedStreaming || durableTurnActive || actionBusy !== null || composerComposing)}
            title="仅在输入框中插入完整证券标识，不会添加笔记、账户或成交内容"
            onClick={() => insertPastedText(reading.instrument + " ")}>插入标的 · {reading.instrument}（{reading.source}）</Button>}
        {!associationPrepared && <CopilotResearchControls config={researchConfig} disabled={Boolean(associationPrepared || selectedStreaming || durableTurnActive || actionBusy)} onChange={(value) => { if (questionPrepared && value.research_mode === "standard") { setActionError("切换到聊天前，请先清除已准备的问题。"); return; } setResearchConfig(value); }} />}
        {associationPrepared && <section aria-label="关联发送授权"><p>选定字段和 {associationPrepared.context.targets.length} 假设 · 过期 {displayDate(associationPrepared.expires_at)}仅以下指定的只读材料会传递给选定模型，不包含任何工具、对话历史或附件。</p><p>请选择特定服务商和模型。更改选择将清除同意。</p><label><RequiredMark /><Input type="checkbox" required aria-required="true" checked={associationConsent} disabled={Boolean(selectedStreaming || durableTurnActive)} onChange={event => setAssociationConsent(event.target.checked)} />允许将本次选定的私密材料发送至 {selectedProviderId && selectedProviderId !== "auto" ? selectedProviderId : "所选服务商"} / {selectedModelName || "选择一个模型"}</label>{associationNeedsContributorConsent(selectedModelName) && <label><RequiredMark /><Input type="checkbox" required aria-required="true" checked={contributorConsent} disabled={Boolean(selectedStreaming || durableTurnActive)} onChange={event => setContributorConsent(event.target.checked)} />我同意将本次材料用于贡献者训练。</label>}<Button type="button" disabled={Boolean(selectedStreaming || durableTurnActive)} onClick={() => { setAssociationPrepared(null); setComposer(""); setAssociationConsent(false); setContributorConsent(false); }}>清除待发送的关联</Button></section>}
        {questionPrepared && <div role="status"><p>准备问题 · v{questionPrepared.context.question_version} · 截止日期 {questionPrepared.context.evidence_cutoff}</p><p>此处只能查看原问题。发送后会启动研究，已保存的问题仍保持原状态。</p><Button type="button" disabled={Boolean(selectedStreaming || durableTurnActive)} onClick={() => { setQuestionPrepared(null); setComposer(""); }}>清除待发送的问题</Button></div>}
        {editingMessageId && (
          <div className="agent-composer-editing" role="status">
            正在编辑先前的消息。发送后将新增一轮对话并保存。
            <Button aria-label="取消编辑" onClick={() => { setEditingMessageId(null); setComposer(""); setComposerImages([]); }} size="sm" type="button">取消</Button>
          </div>
        )}
        <div className="agent-rail-composer-frame">
          {composerImages.length > 0 && (
            <div className="agent-composer-images" aria-label="附加图片">
              {composerImages.map((image) => (
                <div className="agent-composer-image" key={image.id}>
                  <img alt={image.name || "要发送的图片"} src={image.data_url} />
                  <IconButton
                    aria-label={`移除 ${image.name || "附加图片"}`}
                    onClick={() => setComposerImages((current) => current.filter((item) => item.id !== image.id))}
                    type="button"
                  >
                    <X aria-hidden="true" size={11} />
                  </IconButton>
                </div>
              ))}
            </div>
          )}
          <Textarea
            appearance="embedded"
            aria-label="给 Copilot 发消息"
            readOnly={Boolean(questionPrepared || associationPrepared)}
            disabled={Boolean(disabledReason) || selectedStreaming || durableTurnActive || actionBusy !== null}
            onChange={(event) => { setComposer(event.target.value); if (!event.target.value.trim()) reviewedDraftKind.current = null; }}
            onCompositionEnd={() => setComposerComposing(false)}
            onCompositionStart={() => setComposerComposing(true)}
            onKeyDown={handleComposerKeyDown}
            onPaste={handleComposerPaste}
            placeholder={disabledReason ?? (durableTurnActive ? "正在处理上一条消息…" : "向 Copilot 提问…")}
            rows={3}
            ref={composerRef}
            value={composer}
          />
          {providerModelsError && (
            <div className="agent-model-catalog-error" role="status">
              {providerModelsError}{" "}
              <Button
                variant="secondary"
                size="sm"
                disabled={providerModelsLoading}
                onClick={() => setModelCatalogRetry((current) => current + 1)}
              >
                重新加载模型列表
              </Button>
            </div>
          )}
          <div className="agent-rail-composer-footer">
            <div className="agent-composer-options">
              <Input
                accept="image/png,image/jpeg"
                aria-label="选择图片"
                className="agent-image-file-input"
                multiple
                onChange={handleImageInput}
                ref={imageInputRef}
                type="file"
              />
              <Button
                aria-label="添加图片"
                className="agent-composer-attach"
                disabled={Boolean(associationPrepared) || selectedStreaming || durableTurnActive || actionBusy !== null}
                onClick={() => imageInputRef.current?.click()}
                title="添加 PNG 或 JPEG 图片"
                type="button"
              >
                <ImagePlus aria-hidden="true" size={13} />
                <span>图片</span>
              </Button>
              <label className="agent-model-select agent-provider-select">
                <span className="sr-only">Copilot 服务</span>
                <Select
                  aria-label="Copilot 服务"
                  disabled={selectedStreaming || providerOptions.length < 2}
                  onChange={(event) => selectProvider(event.target.value)}
                  value={selectedProviderId}
                >
                  {providerOptions.map((option) => (
                    <option key={option.id} value={option.id}>{option.id === "agy" ? "Antigravity · 本机 CLI" : option.provider}</option>
                  ))}
                </Select>
                <ChevronDown aria-hidden="true" size={13} />
              </label>
              <label className="agent-model-select agent-model-name-select">
                <span className="sr-only">Copilot 模型</span>
                <Select
                  aria-label="Copilot 模型"
                  disabled={selectedProviderId === "auto" || selectedStreaming || providerModelsLoading || providerModelOptions.length < 2}
                  onChange={(event) => selectModel(event.target.value)}
                  value={selectedModelName}
                >
                  {selectedProviderId === "auto" && <option value="">自动选择</option>}
                  {selectedProviderId !== "auto" && providerModelsLoading && providerModelOptions.length === 0 && (
                    <option value="">加载模型中…</option>
                  )}
                  {providerModelOptions.map((option) => (
                    <option key={option.id} value={option.id}>{option.label}</option>
                  ))}
                </Select>
                <ChevronDown aria-hidden="true" size={13} />
              </label>
              {selectedProviderId !== "auto" && reasoningOptions.length > 0 && (
                <label className="agent-model-select agent-reasoning-select">
                  <span className="sr-only">推理强度</span>
                  <Select
                    aria-label="推理强度"
                    disabled={selectedStreaming}
                    onChange={(event) => selectReasoningEffort(event.target.value)}
                    value={selectedReasoningEffort}
                  >
                    <option value="">自动</option>
                    {reasoningOptions.map((effort) => (
                      <option key={effort} value={effort}>{({ minimal: "最低", low: "低", medium: "中", high: "高", xhigh: "很高", max: "最高" } as Record<string, string>)[effort] ?? effort}</option>
                    ))}
                  </Select>
                  <ChevronDown aria-hidden="true" size={13} />
                </label>
              )}
            </div>
            {selectedStreaming || durableTurnActive ? (
              <IconButton
                aria-label="取消当前 Copilot 请求"
                className="agent-rail-stop"
                disabled={actionBusy !== null}
                onClick={() => void cancelCurrentTurn()}
                title="取消服务端正在处理的请求"
                type="button"
              >
                <Square aria-hidden="true" size={12} />
              </IconButton>
            ) : (
              <IconButton aria-label="发送消息" className="agent-rail-send" disabled={!canSend} type="submit"><ArrowUp aria-hidden="true" size={15} /></IconButton>
            )}
          </div>
        </div>
      </form>
    );
  }

  return (
    <>
      <aside
        aria-label="Copilot 侧栏"
        aria-labelledby="console-agent-heading"
        aria-modal={overlayViewport && !collapsed ? true : undefined}
        className={`agent-rail${collapsed ? " collapsed" : ""}`}
        id="console-agent-panel"
        ref={railRef}
        role={overlayViewport ? "dialog" : "complementary"}
      >
        {!collapsed && !overlayViewport && (
          <ResizeHandle
            aria-label="调整 Copilot 面板宽度"
            aria-orientation="vertical"
            aria-valuemax={maximumRailWidth()}
            aria-valuemin={AGENT_RAIL_MIN_WIDTH}
            aria-valuenow={focusMode ? maximumRailWidth() : railWidth}
            className="agent-rail-resize-handle"
            onKeyDown={handleRailResizeKeyDown}
            onPointerDown={beginRailResize}
            role="separator"
            title="拖动可调整大小 · 使用方向键调整宽度"
            type="button"
          >
            <GripVertical aria-hidden="true" size={13} />
          </ResizeHandle>
        )}
        {collapsed ? (
          <div className="agent-rail-collapsed-control">
            <IconButton
              aria-label="打开 Copilot 面板"
              className="agent-rail-icon-button"
              onClick={() => onCollapsedChange(false)}
              title="打开 Copilot 面板"
              type="button"
            >
              <PanelRightOpen aria-hidden="true" size={17} />
            </IconButton>
            <span className="agent-rail-collapsed-label">Copilot</span>
          </div>
        ) : (
          <>
            <header className="agent-rail-header">
              <div className="agent-rail-heading">
                <p className="card-kicker">本机运行环境</p>
                <h2 id="console-agent-heading">Copilot</h2>
              </div>
              <div className="agent-rail-header-actions">
                <span className={`agent-rail-status ${statusTone}`} aria-live="polite">
                  <Badge value={statusLabel(status, statusLoading)} tone={statusTone === "attention" ? "warn" : "good"} />
                </span>
                <IconButton
                  aria-label="Copilot 偏好设置"
                  aria-expanded={preferencesOpen}
                  className={`agent-rail-icon-button${preferencesOpen ? " active" : ""}`}
                  disabled={preferencesLoading}
                  onClick={() => { setPreferencesOpen((current) => !current); setHistoryOpen(false); }}
                  title="展示偏好"
                  type="button"
                >
                  <Settings2 aria-hidden="true" size={14} />
                </IconButton>
                <IconButton
                  aria-label={focusMode ? "退出 Copilot 专注视图" : "展开 Copilot 专注视图"}
                  aria-pressed={focusMode}
                  className="agent-rail-icon-button"
                  disabled={overlayViewport}
                  onClick={() => setFocusMode((current) => !current)}
                  title={focusMode ? "退出专注视图" : "专注视图 · 宽度 46%"}
                  type="button"
                >
                  {focusMode ? <Minimize2 aria-hidden="true" size={14} /> : <Maximize2 aria-hidden="true" size={14} />}
                </IconButton>
                <IconButton
                  aria-label="刷新 Copilot 状态"
                  className="agent-rail-icon-button"
                  disabled={statusLoading}
                  onClick={() => void loadStatus()}
                  title="刷新状态"
                  type="button"
                >
                  <RefreshCw aria-hidden="true" size={14} />
                </IconButton>
                <IconButton
                  aria-label="收起 Copilot 面板"
                  className="agent-rail-icon-button"
                  onClick={() => onCollapsedChange(true)}
                  title="收起 Copilot 面板"
                  type="button"
                >
                  <PanelRightClose aria-hidden="true" size={16} />
                </IconButton>
              </div>
            </header>

            <div className="agent-rail-toolbar">
              <Button
                className="agent-rail-toolbar-button"
                disabled={actionBusy === "new"}
                onClick={() => void newConversation()}
                type="button"
              >
                <MessageSquarePlus aria-hidden="true" size={14} />
                新建会话
              </Button>
              <Button
                aria-expanded={historyOpen}
                className={`agent-rail-toolbar-button${historyOpen ? " active" : ""}`}
                onClick={() => setHistoryOpen((current) => !current)}
                type="button"
              >
                <History aria-hidden="true" size={14} />
                历史
                {historyOpen ? <ChevronUp aria-hidden="true" size={12} /> : <ChevronDown aria-hidden="true" size={12} />}
              </Button>
              <Button
                className="agent-rail-toolbar-button"
                disabled={!selectedConversation || actionBusy !== null}
                onClick={() => setArchiveConfirmation(true)}
                title="归档此会话"
                type="button"
              >
                <Archive aria-hidden="true" size={13} />
                归档
              </Button>
            </div>

            {visibleFailureNotice && !durableTurnActive && !selectedStreaming && (
              <AgentFailureNotification
                disabled={Boolean(disabledReason || selectedStreaming || actionBusy)}
                notice={visibleFailureNotice}
                onDismiss={dismissFailureNotice}
                onRetry={() => void retryFailedTurn()}
              />
            )}

            <div className="agent-rail-scroll" aria-live="polite">
              {!!runtimeComponents.length && !historyOpen && !preferencesOpen && (
                <Disclosure
                  className="agent-component-status"
                  title={`运行时组件 · ${runtimeComponents.filter(([, value]) => value.running).length}/${runtimeComponents.length} 人工监督`}
                  variant="compact"
                >
                  {runtimeComponents.map(([key, value]) => (
                    <span className={value.running ? "running" : "stopped"} key={key}>
                      <strong>{displayCode(key)}</strong>
                      <small>{value.running
                        ? `运行中 · 进程 ID ${value.pid ?? "—"}${value.start_time ? ` · ${displayDate(value.start_time)}` : ""}`
                        : value.installed
                          ? `STOPPED · ${value.last_error ?? `EXIT ${value.last_exit ?? "—"}`}`
                          : "未安装"}</small>
                    </span>
                  ))}
                </Disclosure>
              )}
              {preferencesOpen && preferenceDraft ? (
                <section className="agent-preferences" aria-label="Copilot 展示偏好">
                  <header>
                    <div><p className="card-kicker">仅影响展示</p><h3>Copilot 偏好设置</h3></div>
                    <small>v{preferenceDraft.version}</small>
                  </header>
                  <p>统一控制台中的措辞与展示方式。它无法存储价格、持仓、订单或研究状态。</p>
                  <div className="agent-preferences-grid">
                    <label><span><b className="required-mark" aria-hidden="true">*</b>语言</span><Select required value={preferenceDraft.language} onChange={(event) => updatePreferenceDraft("language", event.target.value as AgentPreferences["language"])}><option value="zh-CN">简体中文</option><option value="en">英文</option></Select></label>
                    <label><span><b className="required-mark" aria-hidden="true">*</b>回答密度</span><Select required value={preferenceDraft.response_density} onChange={(event) => updatePreferenceDraft("response_density", event.target.value as AgentPreferences["response_density"])}><option value="compact">紧凑模式</option><option value="standard">标准</option><option value="detailed">详细</option></Select></label>
                    <label><span><b className="required-mark" aria-hidden="true">*</b>风险用语</span><Select required value={preferenceDraft.risk_style} onChange={(event) => updatePreferenceDraft("risk_style", event.target.value as AgentPreferences["risk_style"])}><option value="balanced">平衡</option><option value="cautious">谨慎</option><option value="direct">直接</option></Select></label>
                    <label className="wide"><span>首选源代码</span><Input onChange={(event) => updatePreferenceDraft("preferred_source_codes", event.target.value.split(",").map((item) => item.trim()).filter(Boolean).slice(0, 32))} placeholder="SEC, FRED, YAHOO" value={preferenceDraft.preferred_source_codes.join(", ")} /></label>
                    <label className="toggle"><Input checked={preferenceDraft.default_chart} onChange={(event) => updatePreferenceDraft("default_chart", event.target.checked)} type="checkbox" /><span>在有用时优先使用图表</span></label>
                    <div className="agent-preference-default"><span>网页搜索背景</span><strong>默认启用</strong></div>
                  </div>
                  <FormActions className="agent-preferences-actions">
                    <Button size="sm" disabled={actionBusy !== null} onClick={() => void resetPreferences()} type="button"><RotateCcw aria-hidden="true" size={12} /> 重置</Button>
                    <Button className="primary" size="sm" disabled={actionBusy !== null} onClick={() => void savePreferences()} type="button"><Check aria-hidden="true" size={12} /> 保存</Button>
                  </FormActions>
                </section>
              ) : historyOpen ? (
                <div className="agent-rail-history" aria-label="Copilot 历史会话">
                  {conversationsLoading ? (
                    <div className="agent-rail-empty">加载会话中…</div>
                  ) : conversationsError ? (
                    <div className="agent-rail-empty error">{conversationsError}</div>
                  ) : conversations.length === 0 ? (
                    <div className="agent-rail-empty">尚无会话。请在下方开始输入。</div>
                  ) : conversations.map((conversation) => (
                    <SelectableRow
                      selected={conversation.conversation_id === selectedId}
                      className={`agent-rail-history-row${conversation.conversation_id === selectedId ? " active" : ""}`}
                      key={conversation.conversation_id}
                      disabled={actionBusy === "resend"}
                      onClick={() => { setSelectedId(conversation.conversation_id); setHistoryOpen(false); }}
                      type="button"
                    >
                      <span>{initialTitle(conversation)}</span>
                      <small>{displayCode(conversation.status)} · {displayDate(conversation.updated_at)}</small>
                    </SelectableRow>
                  ))}
                </div>
              ) : (
                <>
                  {selectedMetrics && (
                    <div className="agent-metrics" aria-label="会话用量">
                      <span><strong>{selectedMetrics.model_calls}</strong> 模型调用</span>
                      <span><strong>{selectedMetrics.total_tokens.toLocaleString("en-US")}</strong> 令牌 · 报告使用量</span>
                      <span><strong>{selectedMetrics.web_search_calls + selectedMetrics.web_extractor_calls}</strong> 网络调用</span>
                      <span><strong>{(selectedMetrics.latency_ms / 1000).toFixed(1)}s</strong> 模型时间</span>
                      {selectedMetrics.truncated && <small>有界样本</small>}
                    </div>
                  )}
                  {selectedMetrics && <CopilotResearchProfiles profiles={selectedMetrics.research_profiles} />}
                  {!selectedConversation ? (
                    <div className="agent-rail-empty">提出一个已保存的研究或投资组合问题。首次发送即启动会话。</div>
                  ) : messagesLoading && selectedMessages.length === 0 ? (
                    <div className="agent-rail-empty">加载消息中…</div>
                  ) : selectedMessages.length === 0 && !selectedStream ? (
                    <div className="agent-rail-empty">本会话已准备就绪。可咨询关于研究、监控或当前事实的信息。</div>
                  ) : (
                    <>
                      {selectedMessages.map((message) => (
                        <AgentMessageCard
                          copied={copiedMessageId === message.message_id}
                          disabled={Boolean(disabledReason || selectedStreaming || durableTurnActive || actionBusy)}
                          key={message.message_id}
                          message={message}
                          onCopy={(candidate) => void copyMessage(candidate)}
                          onEdit={editMessage}
                          onRetry={retryMessage}
                          receipts={inlineReceipts.get(message.message_id) ?? []}
                          recoveredStatus={!selectedStreaming ? selectedTurns.find((turn) => turn.user_message_id === message.message_id && !turn.assistant_message_id)?.status : undefined}
                        />
                      ))}
                      {selectedStream?.research && selectedStream.phase !== "complete" && <CopilotResearchProgress research={selectedStream.research} />}
                      {selectedStream?.draft && (
                        <article className="agent-rail-message assistant live">
                          <header><span>Copilot · {selectedStream.phase === "tool" ? "正在调用工具" : "正在生成回复"}</span><span className="agent-rail-live">实时</span></header>
                          <AgentMessageContent content={selectedStream.draft} />
                          <AgentArtifactGallery urls={selectedStream.artifactUrls} />
                        </article>
                      )}
                      {!!selectedStream?.sourceUrls.length && (
                        <div className="agent-rail-source-block" aria-label="本次网络来源">
                          <span>当前数据来源</span>
                          {selectedStream.sourceUrls.map((url, index) => (
                            <TextLink href={url} key={url} rel="noopener noreferrer" target="_blank">
                              <ExternalLink aria-hidden="true" size={10} /> {index + 1}. {new URL(url).hostname}
                            </TextLink>
                          ))}
                        </div>
                      )}
                    </>
                  )}

                  {selectedStreaming && (
                    <div className="agent-rail-tool-state"><Wrench aria-hidden="true" size={13} /> {selectedStream?.phase === "tool" ? "工具调用中…" : "等待 Copilot…"}</div>
                  )}
                  {!selectedStreaming && durableTurnActive && (
                    <div className="agent-rail-tool-state">
                      <Wrench aria-hidden="true" size={13} />
                      <span>{latestTurn?.status === "WAITING_TOOL" ? "工具在服务器端继续运行中…" : "此轮操作在服务器端继续进行…"}</span>
                      <Button disabled={actionBusy !== null} onClick={() => void reconnectCurrentTurn()} size="sm" type="button">重新连接</Button>
                    </div>
                  )}
                  {!durableTurnActive && !failureNotice && latestTurn?.status === "FAILED" && latestTurn.error_code && (
                    <div className="agent-rail-error agent-turn-failed" role="status">
                      <span>上一轮操作失败 · {latestTurn.error_code}</span>
                      <Button disabled={Boolean(disabledReason || selectedStreaming || actionBusy)} onClick={() => void retryFailedTurn()} size="sm" type="button">
                        <RefreshCw aria-hidden="true" size={11} /> 重试本轮
                      </Button>
                    </div>
                  )}
                  {!!unlinkedReceipts.length && (
                    <div className="agent-rail-receipts">
                      <p className="card-kicker">未关联工具回执 · {unlinkedReceipts.length}</p>
                      {unlinkedReceipts.map((receipt) => <AgentReceiptCard key={receipt.receipt_id} receipt={receipt} />)}
                    </div>
                  )}
                  {actionablePending ? (
                    <div className="agent-rail-pending" role="group" aria-label="确认待执行操作">
                      <strong>确认本次操作</strong>
                      <p>{actionablePending.presented_summary}</p>
                      <small>{actionablePending.capability}.{actionablePending.operation}</small>
                      {!!actionablePending.confirmation_details.length && (
                        <dl className="agent-rail-confirmation-details">
                          {actionablePending.confirmation_details.map((detail) => (
                            <div key={`${detail.path}:${detail.value}`}><dt>{detail.path}</dt><dd>{detail.value}</dd></div>
                          ))}
                        </dl>
                      )}
                      <small>到期时间 {displayDate(actionablePending.expires_at)}</small>
                      {actionableToken ? (
                        <div className="agent-rail-pending-actions">
                          <Button disabled={actionBusy !== null} onClick={() => void decidePendingAction("confirm")} size="sm" type="button"><Check aria-hidden="true" size={13} /> 确认</Button>
                          <Button className="reject" disabled={actionBusy !== null} onClick={() => void decidePendingAction("reject")} size="sm" type="button"><X aria-hidden="true" size={13} /> 拒绝</Button>
                        </div>
                      ) : (
                        <Button className="agent-rail-resume-action" disabled={actionBusy !== null} onClick={() => void resumePendingAction()} size="sm" type="button">恢复确认</Button>
                      )}
                    </div>
                  ) : selectedStream?.pendingSummary ? (
                    <div className="agent-rail-pending status"><strong>操作状态</strong><span>{selectedStream.pendingSummary}</span></div>
                  ) : null}
                  {messagesError && <div className="agent-rail-error" role="alert">{messagesError}</div>}
                  {actionError && <div className="agent-rail-error" role="alert">{actionError}</div>}
                  {statusError && <div className="agent-rail-error" role="status">{statusError}</div>}
                  {selectedStream?.error && !failureNotice && <div className="agent-rail-error" role="alert">{selectedStream.error}</div>}
                </>
              )}
            </div>

            {renderComposer()}
          </>
        )}
      </aside>
      {collapsed && (
        <Button
          aria-label="打开 Copilot 面板"
          className="agent-rail-mobile-tab"
          onClick={() => onCollapsedChange(false)}
          type="button"
        >
          <PanelRightOpen aria-hidden="true" size={16} />
          <span>Copilot</span>
        </Button>
      )}
      <ConfirmationDialog
        open={archiveConfirmation}
        title="归档 Copilot 对话"
        description={`确认归档“${selectedConversation ? initialTitle(selectedConversation) : "当前对话"}”？消息和回执将继续保留，仅供查阅。`}
        confirmLabel="归档对话"
        tone="warning"
        busy={actionBusy === "archive"}
        onCancel={() => setArchiveConfirmation(false)}
        onConfirm={() => { setArchiveConfirmation(false); void archiveConversation(); }}
      />
    </>
  );
}

"use client";

import { displayCode } from "../lib/display-code";
import { asRecord, displayDate } from "../lib/coerce";

import {
  Check,
  Copy,
  ExternalLink,
  PencilLine,
  RefreshCw,
} from "lucide-react";
import { associationResultIdentity, hasAssociationReceipt, reviewAssociationSuggestions } from "../lib/association-suggestions";
import { useEffect, useMemo, useState } from "react";
import { safeArtifactLinks, safeWebLinks } from "../lib/presentation-links";
import { authenticatedFetch } from "../lib/api";
import type { AgentImageAttachment, AgentMessage, AgentReceipt } from "../lib/agent-api";
import { parseCopilotResearch } from "../lib/agent-api";
import { CopilotResearchProgress } from "./copilot-research-progress";
import { AgentMessageContent } from "./agent-message-content";
import { ResearchAnswerContent } from "./research-answer-content";
import { Button, Disclosure } from "./ui";
import { IconButton, TextLink } from "./ui/controls";

type AgentMessageCardProps = {
  message: AgentMessage;
  receipts: AgentReceipt[];
  recoveredStatus?: string;
  copied: boolean;
  disabled: boolean;
  onCopy: (message: AgentMessage) => void;
  onEdit: (message: AgentMessage) => void;
  onRetry: (message: AgentMessage) => void;
};

function sourceHostname(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "来源";
  }
}

function useImagePreview(url: string, mediaType: AgentImageAttachment["media_type"]) {
  const [preview, setPreview] = useState<{ url: string; mediaType: string; objectUrl: string | null } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let objectUrl: string | null = null;
    void authenticatedFetch(url, { signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const blob = await response.blob();
        if (signal.aborted) return;
        if (blob.type.split(";")[0].trim() !== mediaType) throw new Error("图片格式不符");
        objectUrl = URL.createObjectURL(blob);
        setPreview({ url, mediaType, objectUrl });
      })
      .catch(() => {
        if (!signal.aborted) setPreview({ url, mediaType, objectUrl: null });
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url, mediaType]);

  const current = preview?.url === url && preview.mediaType === mediaType ? preview : null;
  return { objectUrl: current?.objectUrl, failed: current?.objectUrl === null };
}

function AgentArtifactPreview({ url }: { url: string }) {
  const { objectUrl, failed } = useImagePreview(url, "image/png");

  return (
    <TextLink
      aria-label="在新标签页中打开生成的图表"
      className={`agent-message-artifact${failed ? " failed" : ""}`}
      href={objectUrl ?? "#"}
      onClick={(event) => { if (!objectUrl) event.preventDefault(); }}
      rel="noopener noreferrer"
      target="_blank"
    >
      {objectUrl ? (
        <span
          aria-label="生成图表"
          className="agent-message-artifact-image"
          role="img"
          style={{ backgroundImage: `url(${objectUrl})` }}
        />
      ) : (
        <span>{failed ? "图表预览不可用" : "加载图表预览…"}</span>
      )}
    </TextLink>
  );
}

export function AgentArtifactGallery({ urls }: { urls: unknown }) {
  const safeUrls = safeArtifactLinks(urls);
  if (safeUrls.length === 0) return null;
  return (
    <div className="agent-message-artifacts" aria-label="生成图表">
      {safeUrls.map((url) => <AgentArtifactPreview key={url} url={url} />)}
    </div>
  );
}

function AgentImagePreview({ attachment }: { attachment: AgentImageAttachment }) {
  const { objectUrl, failed } = useImagePreview(attachment.url, attachment.media_type);

  return (
    <figure className={`agent-message-image${failed ? " failed" : ""}`}>
      {objectUrl ? (
        <img
          alt={attachment.original_name || "附加图片"}
          height={attachment.height}
          src={objectUrl}
          width={attachment.width}
        />
      ) : (
        <figcaption>{failed ? "图片预览不可用" : "加载图片预览…"}</figcaption>
      )}
    </figure>
  );
}

export function AgentImageGallery({ attachments }: { attachments: AgentImageAttachment[] }) {
  if (attachments.length === 0) return null;
  return (
    <div className="agent-message-images" aria-label="附加图片">
      {attachments.map((attachment) => (
        <AgentImagePreview attachment={attachment} key={attachment.attachment_id} />
      ))}
    </div>
  );
}

export function AgentReceiptCard({ receipt }: { receipt: AgentReceipt }) {
  return (
    <article className="agent-rail-receipt" id={`copilot-receipt-${receipt.receipt_id}`}>
      <header><strong>{displayCode(receipt.capability)}</strong><time>{displayDate(receipt.created_at)}</time></header>
      <span>{displayCode(receipt.operation)}</span>
      {!!receipt.source_codes.length && <small>来源 · {receipt.source_codes.map(code => displayCode(code)).join(" · ")}</small>}
      {!!receipt.warning_codes.length && <small className="warn">警告 · {receipt.warning_codes.map(code => displayCode(code)).join(" · ")}</small>}
      {!!receipt.error_codes.length && <small className="bad">错误 · {receipt.error_codes.map(code => displayCode(code)).join(" · ")}</small>}
    </article>
  );
}

export function AgentMessageCard({
  message,
  receipts,
  copied,
  disabled,
  onCopy,
  onEdit,
  onRetry,
  recoveredStatus,
}: AgentMessageCardProps) {
  const isUser = message.role === "USER";
  const modelReceipt = asRecord(message.model_receipt);
  const associationScoped = hasAssociationReceipt(message.model_receipt);
  const associationIdentity = !isUser ? associationResultIdentity(message.model_receipt, message.conversation_id, message.message_id) : null;
  const research = parseCopilotResearch(modelReceipt.research);
  const researchPresentation = !isUser && research ? modelReceipt.research_presentation : undefined;
  const evidenceRefs = useMemo(() => {
    let envelope = modelReceipt.answer_envelope;
    if (typeof envelope === "string") { try { envelope = JSON.parse(envelope); } catch { envelope = null; } }
    const blocks = asRecord(envelope).blocks;
    const refs = (Array.isArray(blocks) ? blocks : []).flatMap((block) => { const values = asRecord(block).evidence_refs; return Array.isArray(values) ? values.filter((value): value is string => typeof value === "string") : []; });
    return [...new Set([...refs, ...(research?.verified_refs ?? [])])].slice(0, 64).map((ref) => ({ ref, receipt: receipts.find((receipt) => ref === receipt.request_id || ref.startsWith(`${receipt.request_id}/`)) }));
  }, [modelReceipt.answer_envelope, receipts, research?.verified_refs]);
  const sourceUrls = useMemo(
    () => safeWebLinks(modelReceipt.web_source_urls),
    [modelReceipt.web_source_urls],
  );

  return (
    <article className={`agent-rail-message ${isUser ? "user" : "assistant"}`}>
      <header>
        <span>{isUser ? "你" : "Copilot"}</span>
        <div className="agent-message-meta">
          <time>{displayDate(message.created_at)}</time>
          <div className="agent-message-actions" aria-label={`${isUser ? "用户" : "Copilot"} 消息操作`}>
            <IconButton
              aria-label={copied ? "消息已复制" : "复制消息"}
              className={copied ? "success" : ""}
              onClick={() => onCopy(message)}
              size="sm"
              title={copied ? "已复制" : "复制"}
              type="button"
            >
              {copied ? <Check aria-hidden="true" size={11} /> : <Copy aria-hidden="true" size={11} />}
            </IconButton>
            {!associationScoped && (isUser ? (
              <IconButton
                aria-label="编辑此提示并重新发送"
                disabled={disabled}
                onClick={() => onEdit(message)}
                size="sm"
                title="编辑后作为新消息发送"
                type="button"
              >
                <PencilLine aria-hidden="true" size={11} />
              </IconButton>
            ) : (
              <IconButton
                aria-label="重试这条消息"
                disabled={disabled}
                onClick={() => onRetry(message)}
                size="sm"
                title="作为新回合重试"
                type="button"
              >
                <RefreshCw aria-hidden="true" size={11} />
              </IconButton>
            ))}
          </div>
        </div>
      </header>
      {associationIdentity && <Button type="button" onClick={() => reviewAssociationSuggestions(associationIdentity)}>查看链接建议</Button>}
      {associationScoped && isUser && <p>范围内的关联关系需复核。若要修改该材料，请从选定的来源字段重新准备。</p>}
      <AgentImageGallery attachments={message.attachments} />
      {!isUser && research ? (
        <ResearchAnswerContent content={message.content} presentation={researchPresentation} />
      ) : (
        <AgentMessageContent content={message.content} />
      )}
      {research && (!isUser || recoveredStatus) && <CopilotResearchProgress conversationId={message.conversation_id} messageId={message.message_id} research={research} recoveredStatus={isUser ? recoveredStatus : undefined} receipts={receipts} usage={isUser ? undefined : asRecord(modelReceipt.usage)} />}
      {evidenceRefs.length > 0 && <div aria-label="回答证据">{evidenceRefs.map(({ ref, receipt }) => receipt ? <TextLink key={ref} href={`#copilot-receipt-${receipt.receipt_id}`} onClick={(event) => { event.preventDefault(); const target = document.getElementById(`copilot-receipt-${receipt.receipt_id}`); const disclosure = target?.closest("details"); if (disclosure) disclosure.open = true; window.requestAnimationFrame(() => target?.scrollIntoView({ block: "nearest", behavior: "auto" })); }}>{ref}</TextLink> : <span key={ref}>{ref} · 回执不可用</span>)}</div>}
      <AgentArtifactGallery urls={modelReceipt.artifact_urls} />
      {!!sourceUrls.length && (
        <div className="agent-rail-source-block" aria-label="网络来源">
          <span>网页上下文 · {sourceUrls.length}</span>
          {sourceUrls.map((url, index) => (
            <TextLink href={url} key={url} rel="noopener noreferrer" target="_blank">
              <ExternalLink aria-hidden="true" size={10} /> {index + 1}. {sourceHostname(url)}
            </TextLink>
          ))}
        </div>
      )}
      {!!receipts.length && (
        <Disclosure
          className="agent-message-evidence"
          title={`证据与工具 · ${receipts.length}`}
          variant="compact"
        >
          {receipts.map((receipt) => <AgentReceiptCard key={receipt.receipt_id} receipt={receipt} />)}
        </Disclosure>
      )}
    </article>
  );
}

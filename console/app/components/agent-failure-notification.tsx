import { TriangleAlert, RefreshCw, X } from "lucide-react";
import type { AgentFailureNotice } from "../lib/agent-api";
import { displayCode } from "../lib/display-code";
import { Button, IconButton } from "./ui/controls";

export function AgentFailureNotification({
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

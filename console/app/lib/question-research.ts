export type QuestionResearchContext = {
  subject_id: string; question_id: string; question_version: number;
  question_fingerprint: string; evidence_cutoff: string;
  thesis_revision_id: string | null; assumption_id: string | null;
  source_refs: Array<{ kind: "EVIDENCE" | "OBSERVATION" | "MONITOR"; source_id: string; monitor_id?: string | null; rule_code?: string | null }>;
  source_coverage: "COMPLETE" | "PARTIAL" | "UNAVAILABLE";
};
export type PreparedQuestionResearch = {
  question_context_token: string; prompt: string; expires_at: string;
  context: QuestionResearchContext;
};
export const QUESTION_RESEARCH_EVENT = "tp:prepared-question-research";

export function navigateQuestionResearch(event: { preventDefault(): void; button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }, href: string) {
  if (window.location.pathname !== "/research" || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  const target = new URL(href, window.location.origin);
  const subjectChanged = new URLSearchParams(window.location.search).get("subject_id") !== target.searchParams.get("subject_id");
  window.history.pushState(null, "", href);
  window.dispatchEvent(new PopStateEvent("popstate"));
  if (subjectChanged) window.dispatchEvent(new HashChangeEvent("hashchange"));
  window.requestAnimationFrame(() => {
    const id = target.hash ? decodeURIComponent(target.hash.slice(1)) : "research-section-evidence-impact";
    document.getElementById(id)?.scrollIntoView({ block: "start" });
  });
}

export function validQuestionContext(value: unknown): value is QuestionResearchContext {
  const v = value as QuestionResearchContext | null;
  const id = (value: unknown) => typeof value === "string" && value.length > 0 && value.length <= 128;
  return Boolean(v && id(v.subject_id) && id(v.question_id)
    && Number.isSafeInteger(v.question_version) && v.question_version > 0
    && typeof v.question_fingerprint === "string" && /^[a-f0-9]{64}$/.test(v.question_fingerprint)
    && typeof v.evidence_cutoff === "string" && /(?:Z|[+-]\d{2}:\d{2})$/.test(v.evidence_cutoff) && Number.isFinite(Date.parse(v.evidence_cutoff))
    && (v.thesis_revision_id == null) === (v.assumption_id == null)
    && (v.thesis_revision_id == null || id(v.thesis_revision_id) && id(v.assumption_id))
    && ["COMPLETE", "PARTIAL", "UNAVAILABLE"].includes(v.source_coverage)
    && Array.isArray(v.source_refs) && v.source_refs.length <= 8
    && v.source_refs.every((ref) => ref && ["EVIDENCE", "OBSERVATION", "MONITOR"].includes(ref.kind) && id(ref.source_id)));
}

export async function offerQuestionResearch(prepared: PreparedQuestionResearch): Promise<boolean> {
  if (!validQuestionContext(prepared.context) || !prepared.prompt || !prepared.question_context_token) return false;
  if (!document.getElementById("console-agent-panel")) {
    const ready = new Promise<boolean>(resolve => {
      const finish = (loaded: boolean) => { clearTimeout(timer); window.removeEventListener("tp:copilot-ready", receive); resolve(loaded); };
      const receive = () => finish(true);
      const timer = window.setTimeout(() => finish(false), 10000);
      window.addEventListener("tp:copilot-ready", receive, { once: true });
    });
    window.dispatchEvent(new Event("tp:copilot-load"));
    if (!await ready) return false;
  }
  // A listener accepts explicitly. No storage, navigation payload, or auto-send.
  return !window.dispatchEvent(new CustomEvent(QUESTION_RESEARCH_EVENT, { detail: prepared, cancelable: true }));
}

export function researchOutcome(stop: string | null, verified: number, gaps: readonly string[]) {
  if (stop === "FAILED") return { title: "研究失败", next: "在明确重试前，请检查已保存的步骤和源文件的可用性。" };
  if (stop === "CANCELLED") return { title: "研究已取消", next: "已保存的步骤仍可获取。需要继续时，请准备另一轮运行。" };
  if (stop && ["TIME_BUDGET", "MODEL_BUDGET", "TOOL_BUDGET", "ROUND_LIMIT"].includes(stop)) return { title: "研究不完整", next: "预算阻止了本次运行。复核保存了证据并缩小了问题范围，再进行下一次运行。" };
  if (gaps.includes("MODEL_PROGRESS_UNAVAILABLE")) return { title: "研究结果不可用", next: "检查已保存的答案和回执，缺少进度并不构成证据缺失。" };
  if (stop === "EVIDENCE_GAP" || verified === 0 || gaps.length > 0) return { title: "需要更多证据", next: "检查缺失或冲突的来源，然后更新研究计划或手动继续。" };
  return { title: "答案待复核", next: "在提出答案或证据关联前，必须检查其解释及最有力的反证。" };
}

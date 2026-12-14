/**
 * Presentation-only parsing for the host-owned field text emitted by
 * `copilot_research_evidence`.
 *
 * This module deliberately does not verify a field against a receipt. The
 * backend has already produced the durable answer text; the Console only
 * makes the value and its attached context easier to scan. Any text that is
 * not an exact, bounded field representation is left for the normal Agent
 * message renderer.
 */

const FIELD_PATH = /^result(?:\/[A-Za-z0-9_.:-]+)+$/;
const FIELD_HEAD = /^(result(?:\/[A-Za-z0-9_.:-]+)+): ([^\n〔〕]+?)(?: · (.*))?$/;
const FIELD_HINT = /\bresult(?:\/[A-Za-z0-9_.:-]+)+\s*:/;
const INLINE_FIELD = /〔[^\n〕]*〕/g;
const CODE_SPAN = /`+[^`\n]*`+/g;
const FENCE = /^\s*(?:```|~~~)/;
const ANSWER_METADATA_KEYS = new Set(["as_of", "basis", "evidence"]);
const ANSWER_METADATA_LINE = /^`([^`\r\n]+)`$/;
const SAFE_EVIDENCE_REF = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,159}$/;
const MAX_PRESENTATION_SEGMENTS = 512;
const MAX_PRESENTATION_TEXT = 200_000;
const MAX_CONTEXT_PAIRS = 48;
const MAX_CONTEXT_KEY = 80;
const MAX_FIELD_TEXT = 4_000;
const MAX_FIELD_VALUE = 160;

/** Metadata keys written by the backend catalog. */
export const RESEARCH_EVIDENCE_CONTEXT_KEYS = new Set([
  "instrument_id",
  "account_ref",
  "metric_code",
  "unit",
  "units",
  "scale",
  "period_end",
  "period_type",
  "adjustment",
  "currency",
  "as_of",
  "observed_at",
  "timestamp",
  "published_at",
  "quote_at",
  "snapshot_at",
  "source_as_of",
  "price_basis",
  "basis",
  "freshness",
  "source",
  "sources",
  "warnings",
  "degraded",
  "confirmed",
  "confirmed_at",
  "status",
  "direction",
  "url",
  "source_url",
]);

const FIELD_LABELS: Record<string, string> = {
  last: "最新价格",
  display_price: "显示价格",
  bid: "买一价",
  ask: "卖一价",
  open: "打开",
  high: "最高",
  low: "最低",
  close: "关闭",
  previous_close: "前收盘价",
  volume: "成交量",
  change: "变化",
  change_pct: "变动 %",
  quantity: "数量",
  price: "价格",
  market_value: "市场价值",
  cost_basis: "成本基础",
  average_cost: "平均成本",
  current_average_cost: "当前平均成本",
  unrealized_pnl: "未实现盈亏",
  realized_pnl: "已实现盈亏",
  net_trading_pnl: "净交易盈亏",
  fees: "费用",
  dividend_income: "股息收入",
  total_pnl: "总盈亏",
  revenue: "营收",
  net_income: "净收入",
  operating_income: "营业利润",
  free_cash_flow: "自由现金流",
  total_assets: "总资产",
  total_liabilities: "总负债",
  equity: "股票",
  eps: "EPS",
  pe_ratio: "市盈率",
  rsi: "RSI",
  atr: "ATR",
  ema: "EMA",
  sma: "SMA",
  value: "数值",
  status: "状态",
  confirmed: "已确认",
  confirmed_at: "确认时间",
  confirmation_time: "确认时间",
  occurred_at: "发生时间",
  direction: "方向",
  level: "价位",
  upper: "上限",
  lower: "下限",
  strength: "强度",
  freshness: "时效",
  price_basis: "价格基准",
  currency: "币种",
  instrument_id: "标的代码",
  as_of: "截至",
  observed_at: "观察时间",
  published_at: "发布时间",
  timestamp: "时间",
  quote_at: "报价时间",
  snapshot_at: "快照时间",
  source_as_of: "来源日期",
  period_end: "期末",
  period_type: "周期类型",
  unit: "单位",
  units: "单位",
  scale: "比例",
  adjustment: "调整",
  basis: "依据",
  source: "来源",
  sources: "来源",
  warnings: "注意事项",
  degraded: "受限",
  account_ref: "账户",
  metric_code: "指标代码",
  url: "URL",
  source_url: "源 URL",
};

export type ResearchEvidenceField = {
  raw: string;
  path: string;
  fieldKey: string;
  label: string;
  scalar: string;
  isNull: boolean;
  metadata: Readonly<Record<string, string>>;
};

export type ResearchAnswerMetadata = {
  raw: string;
  metadata: Readonly<Record<string, string>>;
};

export type ResearchEvidenceSegment =
  | { kind: "text"; text: string }
  | { kind: "field"; field: ResearchEvidenceField; inline: boolean }
  | { kind: "metadata"; metadata: ResearchAnswerMetadata };

type Dict = Record<string, unknown>;

function fieldKeyFromPath(path: string): string {
  const parts = path.split("/");
  const last = parts[parts.length - 1];
  if (last !== undefined && !/^\d+$/.test(last)) return last;
  if (parts[parts.length - 2] === "source_urls") return "source_url";
  return "field";
}

function asRecord(value: unknown): Dict | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Dict
    : null;
}

function hasExactKeys(value: Dict, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function boundedText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= maximum;
}

function typedField(
  path: string,
  scalar: string,
  isNull: boolean,
  context: Readonly<Record<string, string>>,
): ResearchEvidenceField | null {
  if (!FIELD_PATH.test(path)) return null;
  const fieldKey = fieldKeyFromPath(path);
  const label = FIELD_LABELS[fieldKey];
  if (!label) return null;
  const rawContext = Object.entries(context);
  const raw = `${path}: ${scalar}${rawContext.length > 0 ? ` · ${rawContext.map(([key, value]) => `${key}=${value}`).join(" · ")}` : ""}`;
  if (raw.length > MAX_FIELD_TEXT) return null;
  return { raw, path, fieldKey, label, scalar, isNull, metadata: context };
}

function validScalar(value: string): boolean {
  return value.length > 0
    && value.length <= MAX_FIELD_VALUE
    && value === value.trim()
    && !value.includes("·")
    && !value.includes("〔")
    && !value.includes("〕")
    && !/[\r\n]/.test(value);
}

function parseMetadata(value: string | undefined): Readonly<Record<string, string>> | null {
  if (!value) return null;
  const parts = value.split(" · ");
  if (parts.length === 0 || parts.some((part) => part.length === 0)) return null;
  const metadata: Record<string, string> = {};
  for (const part of parts) {
    const separator = part.indexOf("=");
    if (separator <= 0) return null;
    const key = part.slice(0, separator);
    const item = part.slice(separator + 1);
    if (!RESEARCH_EVIDENCE_CONTEXT_KEYS.has(key)
      || Object.prototype.hasOwnProperty.call(metadata, key)
      || !/^[A-Za-z][A-Za-z0-9_]*$/.test(key)
      || !validScalar(item)) {
      return null;
    }
    metadata[key] = item;
  }
  return metadata;
}

/**
 * Parse one exact catalog entry such as
 * `result/quotes/0/last: 100 · currency=USD · quote_at=...`.
 */
export function parseResearchEvidenceField(value: string): ResearchEvidenceField | null {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_FIELD_TEXT) return null;
  const match = value.match(FIELD_HEAD);
  if (!match) return null;
  const path = match[1];
  const scalar = match[2];
  if (!FIELD_PATH.test(path) || !validScalar(scalar)) return null;
  const metadata = parseMetadata(match[3]);
  // Every catalog entry includes at least one context item (the receipt's
  // degraded flag), so a bare path/value is intentionally not canonical.
  if (metadata === null) return null;
  const fieldKey = fieldKeyFromPath(path);
  const label = FIELD_LABELS[fieldKey];
  if (!label) return null;
  return {
    raw: value,
    path,
    fieldKey,
    label,
    scalar,
    isNull: scalar === "null",
    metadata,
  };
}

/**
 * Parse the standalone answer metadata line appended by `render_agent_answer`.
 * It is kept separate from field parsing so an evidence reference can never
 * be presented as a sourced value.
 */
export function parseResearchAnswerMetadata(value: string): ResearchAnswerMetadata | null {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_FIELD_TEXT) return null;
  const match = value.match(ANSWER_METADATA_LINE);
  if (!match) return null;
  const parts = match[1].split(" · ");
  if (parts.length === 0 || parts.some((part) => part.length === 0)) return null;
  const metadata: Record<string, string> = {};
  for (const part of parts) {
    const separator = part.indexOf("=");
    if (separator <= 0) return null;
    const key = part.slice(0, separator);
    const item = part.slice(separator + 1);
    if (!ANSWER_METADATA_KEYS.has(key)
      || Object.prototype.hasOwnProperty.call(metadata, key)
      || (key !== "evidence" && !validScalar(item))) {
      return null;
    }
    if (key === "evidence") {
      const refs = item.split(", ");
      if (refs.length > 20 || new Set(refs).size !== refs.length || refs.some((ref) => !SAFE_EVIDENCE_REF.test(ref))) return null;
    }
    metadata[key] = item;
  }
  return { raw: value, metadata };
}

function parseTypedField(value: unknown): ResearchEvidenceSegment | null {
  const item = asRecord(value);
  if (!item || !hasExactKeys(item, ["kind", "ref", "path", "scalar", "is_null", "context", "inline"])) return null;
  if (item.kind !== "field"
    || !boundedText(item.ref, 160)
    || !SAFE_EVIDENCE_REF.test(item.ref)
    || !boundedText(item.path, 160)
    || !FIELD_PATH.test(item.path)
    || !boundedText(item.scalar, MAX_FIELD_VALUE)
    || typeof item.is_null !== "boolean"
    || typeof item.inline !== "boolean"
    || (item.is_null && item.scalar !== "null")
    || !item.ref.endsWith(`/${item.path}`)
    || !Array.isArray(item.context)
    || item.context.length > MAX_CONTEXT_PAIRS) return null;
  const context: Record<string, string> = {};
  for (const pair of item.context) {
    if (!Array.isArray(pair) || pair.length !== 2) return null;
    const [key, value] = pair;
    if (!boundedText(key, MAX_CONTEXT_KEY)
      || !RESEARCH_EVIDENCE_CONTEXT_KEYS.has(key)
      || Object.prototype.hasOwnProperty.call(context, key)
      || !boundedText(value, 4_000)) return null;
    context[key] = value;
  }
  const field = typedField(item.path, item.scalar, item.is_null, context);
  return field ? { kind: "field", field, inline: item.inline } : null;
}

function parseTypedSegment(value: unknown): ResearchEvidenceSegment | null {
  const item = asRecord(value);
  if (!item || typeof item.kind !== "string") return null;
  if (item.kind === "text") {
    return hasExactKeys(item, ["kind", "text"]) && boundedText(item.text, MAX_PRESENTATION_TEXT)
      ? { kind: "text", text: item.text }
      : null;
  }
  if (item.kind === "metadata") {
    if (!hasExactKeys(item, ["kind", "text"])
      || !boundedText(item.text, MAX_FIELD_TEXT)
      || !/^`[^`\r\n]+`$/.test(item.text)) return null;
    return { kind: "metadata", metadata: { raw: item.text, metadata: {} } };
  }
  if (item.kind === "field") return parseTypedField(item);
  return null;
}

/**
 * Validate and project the host-only `model_receipt.research_presentation`
 * envelope. The reconstructed contribution must match the stored message
 * byte-for-byte before typed presentation can affect rendering.
 */
export function parseResearchPresentation(
  value: unknown,
  content: string,
): ResearchEvidenceSegment[] | null {
  const item = asRecord(value);
  if (!item
    || !hasExactKeys(item, ["schema_version", "segments"])
    || item.schema_version !== 1
    || !Array.isArray(item.segments)
    || item.segments.length < 1
    || item.segments.length > MAX_PRESENTATION_SEGMENTS) return null;
  const segments: ResearchEvidenceSegment[] = [];
  for (const rawSegment of item.segments) {
    const segment = parseTypedSegment(rawSegment);
    if (!segment) return null;
    segments.push(segment);
  }
  const rendered = segments.map((segment) => {
    if (segment.kind === "field") return segment.inline ? `〔${segment.field.raw}〕` : segment.field.raw;
    return segment.kind === "metadata" ? segment.metadata.raw : segment.text;
  }).join("");
  return rendered === content ? segments : null;
}

function lineRanges(value: string): Array<{ start: number; end: number; text: string; code: boolean }> {
  const ranges: Array<{ start: number; end: number; text: string; code: boolean }> = [];
  const linePattern = /[^\r\n]*(?:\r\n|\n|\r|$)/g;
  let inFence = false;
  for (const match of value.matchAll(linePattern)) {
    const text = match[0].replace(/(?:\r\n|\n|\r)$/, "");
    const start = match.index ?? 0;
    const end = start + text.length;
    const code = inFence;
    ranges.push({ start, end, text, code });
    if (FENCE.test(text)) inFence = !inFence;
    if (match[0].length === 0) break;
  }
  return ranges;
}

function isInsideCodeSpan(value: string, offset: number): boolean {
  for (const match of value.matchAll(CODE_SPAN)) {
    const start = match.index ?? 0;
    if (offset > start && offset < start + match[0].length) return true;
  }
  return false;
}

function unmatchedInlineMarker(value: string): boolean {
  const withoutFields = value.replace(INLINE_FIELD, "");
  return withoutFields.includes("〔") || withoutFields.includes("〕");
}

function looksLikePlainField(value: string): boolean {
  return FIELD_HINT.test(value);
}

function looksLikeAnswerMetadata(value: string): boolean {
  return /^`(?:as_of|basis|evidence)=/.test(value);
}

/**
 * Split an answer into normal Markdown text and exact host-rendered field
 * spans. A null result means the caller must use the lossless normal renderer.
 */
export function segmentResearchEvidence(value: string): ResearchEvidenceSegment[] | null {
  if (typeof value !== "string" || value.length === 0) return null;
  if (unmatchedInlineMarker(value)) return null;

  const ranges = lineRanges(value);
  const candidates: Array<{
    start: number;
    end: number;
    field?: ResearchEvidenceField;
    metadata?: ResearchAnswerMetadata;
    inline?: boolean;
  }> = [];

  for (const match of value.matchAll(INLINE_FIELD)) {
    const start = match.index ?? 0;
    const token = match[0];
    const inner = token.slice(1, -1);
    const field = parseResearchEvidenceField(inner);
    const line = ranges.find((item) => start >= item.start && start <= item.end);
    if (!field || line?.code || isInsideCodeSpan(value, start)) return null;
    candidates.push({ start, end: start + token.length, field, inline: true });
  }

  for (const line of ranges) {
    if (line.code || !line.text || candidates.some((item) => item.start < line.end && item.end > line.start)) continue;
    const answerMetadata = parseResearchAnswerMetadata(line.text);
    if (answerMetadata) {
      candidates.push({ start: line.start, end: line.end, metadata: answerMetadata });
      continue;
    }
    if (looksLikeAnswerMetadata(line.text)) return null;
    const field = parseResearchEvidenceField(line.text);
    if (field) {
      candidates.push({ start: line.start, end: line.end, field, inline: false });
    } else if (looksLikePlainField(line.text)) {
      // A path-looking line that is not canonical must remain in the normal
      // renderer; this also prevents a malformed marker from being partly
      // prettified around an accidental number.
      return null;
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((left, right) => left.start - right.start);
  let cursor = 0;
  const segments: ResearchEvidenceSegment[] = [];
  for (const candidate of candidates) {
    if (candidate.start < cursor) return null;
    if (candidate.start > cursor) segments.push({ kind: "text", text: value.slice(cursor, candidate.start) });
    if (candidate.field) {
      segments.push({ kind: "field", field: candidate.field, inline: candidate.inline ?? false });
    } else if (candidate.metadata) {
      segments.push({ kind: "metadata", metadata: candidate.metadata });
    } else {
      return null;
    }
    cursor = candidate.end;
  }
  if (cursor < value.length) segments.push({ kind: "text", text: value.slice(cursor) });
  return segments;
}

export function humanizeResearchEvidenceField(field: ResearchEvidenceField): string {
  return field.label;
}

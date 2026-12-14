const limitationLabels = {
  CNINFO_OLDER_OBSERVATION_IGNORED: "较早的观察结果后来到达，保留了最近一次观察到的预约。",
  CNINFO_OBSERVATION_CONFLICT: "存在冲突的预约共享相同观察时间，已保存的预约被保留。再次同步以确认。",
  CNINFO_RESERVATION_CURRENT_ONLY: "CNINFO 仅提供当前预约页面。",
  CNINFO_RESERVATION_RECENT_FOUR_PERIODS: "CNINFO 的覆盖范围限制在最近四个报告期以内。",
  CNINFO_RESERVATION_OBSERVED_TIME_ONLY: "CNINFO 时间戳记录本地观测，而非来源发布。",
  CNINFO_RESERVATION_REVISION_HISTORY_INCOMPLETE: "巨潮资讯不提供完整的会议安排修订历史。",
  CNINFO_RESERVATION_SCHEDULE_UNAVAILABLE: "未返回可用的巨潮资讯预约日期，未来提交的文件仍可能存在。",
  CNINFO_RESERVATION_ALREADY_DISCLOSED: "巨潮资讯标记报告为已披露，本次同步不确认其结果。",
  CNINFO_RESERVATION_OUTSIDE_WINDOW: "CNINFO 的预约时间超出请求日期范围。",
};

/** Preserve unknown codes so a new backend limitation cannot disappear. @param {string} code */
export function agendaLimitationLabel(code) {
  return Object.hasOwn(limitationLabels, code) ? limitationLabels[code] : code;
}

/** @param {Record<string, unknown>} item */
export function hasUnverifiedAgendaOutcome(item) {
  const codes = item.limitation_codes;
  return Array.isArray(codes) && (
    codes.includes("AGENDA_EVENT_OUTCOME_UNVERIFIED") || codes.includes("AGENDA_OUTCOME_UNVERIFIED")
  );
}

/** @param {unknown} value */
function shanghaiDay(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(date);
  return ["year", "month", "day"].map((type) => parts.find((part) => part.type === type)?.value).join("-");
}

/** Keep date-only appointments in their source timezone, without invented intraday precision.
 * @param {Record<string, unknown>} item
 */
export function agendaWindowLabel(item) {
  if (String(item.source_vendor).toLowerCase() === "cninfo") {
    const start = shanghaiDay(item.window_start);
    const end = shanghaiDay(item.window_end);
    if (!start || !end) return "预约日期不可用";
    return `${start === end ? start : `${start} → ${end}`} （仅日期，上海时区）`;
  }
  const start = typeof item.window_start === "string" && item.window_start ? item.window_start : "—";
  const end = typeof item.window_end === "string" && item.window_end ? item.window_end : "—";
  return start === "—" && end === "—" ? "无" : `${start} → ${end}`;
}

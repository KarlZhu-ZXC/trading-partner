const limitationLabels = {
  CNINFO_OLDER_OBSERVATION_IGNORED: "An older observation arrived later; the more recently observed appointment was retained.",
  CNINFO_OBSERVATION_CONFLICT: "Conflicting appointments share the same observation time; the saved appointment was retained. Sync again to verify.",
  CNINFO_RESERVATION_CURRENT_ONLY: "CNINFO supplies the current appointment page only.",
  CNINFO_RESERVATION_RECENT_FOUR_PERIODS: "CNINFO coverage is limited to up to four recent report periods.",
  CNINFO_RESERVATION_OBSERVED_TIME_ONLY: "CNINFO timestamps record local observation, not source publication.",
  CNINFO_RESERVATION_REVISION_HISTORY_INCOMPLETE: "CNINFO does not provide complete appointment revision history.",
  CNINFO_RESERVATION_SCHEDULE_UNAVAILABLE: "No usable CNINFO appointment date was returned; a future filing may still exist.",
  CNINFO_RESERVATION_ALREADY_DISCLOSED: "CNINFO marks the report as disclosed; this sync does not confirm its outcome.",
  CNINFO_RESERVATION_OUTSIDE_WINDOW: "The CNINFO appointment falls outside the requested date window.",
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
    if (!start || !end) return "Appointment date unavailable";
    return `${start === end ? start : `${start} → ${end}`} (date only, Asia/Shanghai)`;
  }
  const start = typeof item.window_start === "string" && item.window_start ? item.window_start : "—";
  const end = typeof item.window_end === "string" && item.window_end ? item.window_end : "—";
  return start === "—" && end === "—" ? "None" : `${start} → ${end}`;
}

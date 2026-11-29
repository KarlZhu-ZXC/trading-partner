/** Calendar grouping only. Preserve every row and the durable source ordering. */
export function groupTimelineEntries<T extends { occurredAt: unknown }>(entries: readonly T[], timeZone?: string) {
  const groups: { key: string; label: string; entries: T[] }[] = [];
  let previousDay: string | null = null;
  const dateKey = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone });
  const dateLabel = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone });
  for (const entry of entries) {
    const date = typeof entry.occurredAt === "string" && entry.occurredAt.trim() ? new Date(entry.occurredAt) : null;
    const valid = date !== null && Number.isFinite(date.getTime());
    const key = valid ? dateKey.format(date) : "undated";
    if (key !== previousDay) {
      groups.push({ key: `${key}-${groups.length}`, label: valid ? dateLabel.format(date) : "Date unavailable", entries: [] });
      previousDay = key;
    }
    groups[groups.length - 1].entries.push(entry);
  }
  return groups;
}

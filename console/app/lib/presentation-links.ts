export function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.hostname && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

// A turn may deliver the same link in multiple tool events and in the final receipt.
function receiptLinks(values: unknown, allow: (url: string) => boolean, prior: string[]): string[] {
  const links = new Set<string>();
  for (const batch of [prior, Array.isArray(values) ? values : []]) {
    for (const item of batch) {
      if (typeof item !== "string" || links.has(item) || !allow(item)) continue;
      links.add(item);
      if (links.size === 20) return [...links];
    }
  }
  return [...links];
}

export function safeWebLinks(values: unknown, prior: string[] = []): string[] {
  return receiptLinks(values, (url) => url.length <= 2_048 && safeHttpUrl(url) !== null, prior);
}

export function safeArtifactLinks(values: unknown, prior: string[] = []): string[] {
  return receiptLinks(
    typeof values === "string" ? [values] : values,
    (url) => url.length <= 512 && /^\/api\/agent\/artifacts\/[A-Za-z0-9][A-Za-z0-9._-]*\.png$/.test(url),
    prior,
  );
}

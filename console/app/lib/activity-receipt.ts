// Reproduce the existing Python request tag without sending or storing a second copy of the draft.
const fields = ["role", "process", "adherence", "view_change", "lesson", "applicability", "valid_through", "sentence"];

export async function activityDigest(request: string, fill: string, purpose: string, prior: string | null, values: Record<string, string>) {
  const parts: unknown[] = [request, fill, purpose, prior];
  const details = Object.fromEntries(fields.filter(key => values[key] !== undefined).map(key => [key, values[key]]));
  if (Object.keys(details).length) parts.push(details);
  const ascii = JSON.stringify(parts).replace(/[\x7f-\uffff]/g, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ascii));
  return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, "0")).join("");
}

const key = "tp-activity-recovery-v1";
export function pendingReceipts(): string[] {
  try {
    const items: unknown = JSON.parse(sessionStorage.getItem(key) ?? "[]");
    if (Array.isArray(items)) return Array.from(new Set(items.filter(v => typeof v === "string" && /^[a-f0-9]{64}$/.test(v))));
  } catch { /* Session storage is optional. */ }
  return [];
}

export function rememberReceipt(digest: string, pending: boolean) {
  try {
    const remaining = pendingReceipts().filter(item => item !== digest);
    if (pending) remaining.push(digest);
    if (remaining.length) sessionStorage.setItem(key, JSON.stringify(remaining));
    else sessionStorage.removeItem(key);
    if (!pending) window.dispatchEvent(new Event(key));
  } catch { /* The mounted editor still has the exact request. */ }
}
export function onReceiptChange(update: () => void) {
  window.addEventListener(key, update);
  return () => window.removeEventListener(key, update);
}

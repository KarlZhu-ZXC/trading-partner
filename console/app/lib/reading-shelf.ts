// Store only deliberately saved identities, never note text, titles, queries or account facts.
export type Shelf = "recent" | "stars" | "instruments" | "pinned";
const limits: Record<Shelf, number> = { recent: 8, stars: 40, instruments: 6, pinned: 12 };
function valid(key: Shelf, value: unknown): value is string {
  if (typeof value !== "string" || value.length > 128) return false;
  return key === "recent" || key === "stars"
    ? /^[A-Za-z0-9_-]+$/.test(value)
    : /^[a-z_]+:[A-Za-z0-9_-]+:[A-Za-z0-9._/-]+$/.test(value);
}
function storage(key: Shelf) {
  return key === "recent" || key === "instruments" ? sessionStorage : localStorage;
}
const id = (key: Shelf) => "trading-partner-reading-" + key;
export function shelf(key: Shelf): string[] {
  try {
    const values: unknown = JSON.parse(storage(key).getItem(id(key)) || "[]");
    return Array.isArray(values) ? [...new Set(values.filter(v => valid(key, v)))].slice(0, limits[key]) : [];
  } catch { return []; }
}
export function remember(key: Shelf, item: string, add = true): boolean {
  if (!valid(key, item)) return false;
  try {
    const others = shelf(key).filter(v => v !== item);
    if (add && others.length >= limits[key] && (key === "stars" || key === "pinned")) return false;
    const values = add ? [item, ...others].slice(0, limits[key]) : others;
    storage(key).setItem(id(key), JSON.stringify(values));
    window.dispatchEvent(new Event("tp:shelf"));
    return true;
  } catch { return false; }
}
export function clearRecent() {
  try {
    sessionStorage.removeItem(id("recent"));
    sessionStorage.removeItem("tp-passage");
    sessionStorage.removeItem(id("instruments"));
    window.dispatchEvent(new Event("tp:shelf"));
  } catch { /* Storage is optional. */ }
}

export type Bookmark = { revision: string; block: number; offset: number };
export function progress(revision: string): Bookmark | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem("tp-passage") || "null");
    return saved?.revision === revision && valid("recent", revision) &&
      Number.isSafeInteger(saved.block) && saved.block >= 0 && Number.isSafeInteger(saved.offset) &&
      saved.offset >= 0 && (saved.block > 0 || saved.offset > 0)
      ? { revision, block: saved.block, offset: saved.offset } : null;
  } catch { return null; }
}
export function markProgress({ revision, block, offset }: Bookmark) {
  if (!valid("recent", revision)) return;
  try { sessionStorage.setItem("tp-passage", JSON.stringify({ revision, block, offset })); } catch { /* Optional. */ }
}

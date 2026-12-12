// Compare only passages the reader has already opened. Bound the work for long Chinese prose.
export type Passage = {
  note: string; revision: string; version: number; block: number; author: string;
  speaker: string; date: string; text: string;
};
export type Span = { changed: boolean; text: string };

export function comparePassages(first: Passage, second: Passage) {
  if (!first.note || first.note !== second.note || !first.revision || !second.revision ||
      first.revision === second.revision || !Number.isSafeInteger(first.version) ||
      !Number.isSafeInteger(second.version) || Math.min(first.version, second.version) < 1 ||
      first.version === second.version || first.block !== second.block ||
      first.author !== second.author || first.speaker !== "USER" || second.speaker !== "USER" ||
      first.date !== second.date || !first.text || !second.text) return null;
  const [older, newer] = first.version < second.version ? [first, second] : [second, first];
  const byLine = Math.max(older.text.length, newer.text.length) > 1200;
  const tokens = (s: string) => byLine ? s.split(/(?<=[。！？；\n])/u) : Array.from(s);
  const a = tokens(older.text), b = tokens(newer.text);
  if ((a.length + 1) * (b.length + 1) > 1500000) return null;
  const width = b.length + 1;
  const pairs = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; --i) for (let j = b.length - 1; j >= 0; --j) {
    const k = i * width + j;
    pairs[k] = a[i] === b[j] ? pairs[k + width + 1] + 1 : Math.max(pairs[k + width], pairs[k + 1]);
  }
  const before: Span[] = [], after: Span[] = [];
  function put(out: Span[], text: string, changed: boolean) {
    const last = out.at(-1);
    if (last?.changed === changed) last.text += text;
    else out.push({ text, changed });
  }
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    const k = i * width + j;
    if (a[i] === b[j]) {
      put(before, a[i++], false); put(after, b[j++], false);
    } else if (j === b.length || (i < a.length && pairs[k + width] >= pairs[k + 1])) put(before, a[i++], true);
    else put(after, b[j++], true);
  }
  return { before, after, older: older.version, newer: newer.version, byLine };
}

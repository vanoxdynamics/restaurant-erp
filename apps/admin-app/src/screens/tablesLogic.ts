/** The number to suggest for the next table on a floor: one past the highest, keeping a prefix such as "T". */
export function nextTableNumber(existing: string[]): string {
  let best: { prefix: string; n: number } | null = null;
  for (const label of existing) {
    const m = label.match(/^(.*?)(\d+)$/);
    if (m && (!best || Number(m[2]) > best.n)) best = { prefix: m[1] ?? '', n: Number(m[2]) };
  }
  return best ? `${best.prefix}${best.n + 1}` : '1';
}

/** Seats as typed, or null unless a whole number from 1 to 50. */
export function parseSeats(text: string): number | null {
  if (!/^\d+$/.test(text.trim())) return null;
  const n = Number(text);
  return n >= 1 && n <= 50 ? n : null;
}

/** "T", "1", "10" -> T1..T10; null when the range is not whole numbers, runs backwards, or is over 50 tables. */
export function tableRange(prefix: string, from: string, to: string): string[] | null {
  if (!/^\d+$/.test(from.trim()) || !/^\d+$/.test(to.trim())) return null;
  const a = Number(from), b = Number(to);
  if (b < a || b - a + 1 > 50) return null;
  const p = prefix.trim();
  const out = Array.from({ length: b - a + 1 }, (_, i) => `${p}${a + i}`);
  return out.every((n) => n.length <= 20) ? out : null;
}

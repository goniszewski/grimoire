/** Lenient integer query param: falls back when missing/invalid, clamps to `min`. */
export function parseIntParam(val: string | null | undefined, fallback: number, min = 0): number {
  if (!val) return fallback;
  const n = Number.parseInt(val, 10);
  return Number.isNaN(n) ? fallback : Math.max(n, min);
}

/**
 * Strictly parse a contract-declared integer query param.
 * Returns null when the value is present but not a plain non-negative
 * integer or falls below `min` — routes turn that into a 422.
 */
export function parseStrictIntParam(val: string | null | undefined, fallback: number, min: number): number | null {
  if (val === undefined || val === null || val === "") return fallback;
  if (!/^\d+$/.test(val)) return null;
  const n = Number.parseInt(val, 10);
  return n < min ? null : n;
}

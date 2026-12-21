import type { Row, Weights } from "../api";

export type Signal = "LONG" | "SHORT" | "NEUTRAL";

export interface Scored extends Row {
  score: number | null;
  rank: number | null; // 1 = best
  pctile: number | null; // 0..1, 1 = best
  signal: Signal;
}

/**
 * Mirrors backend `factors.composite`: weighted mean of the available z-scores,
 * re-normalized over present factors, dropped if under half the weight is present.
 */
export function compositeScore(
  z: Record<string, number | null>,
  w: Weights,
  minCoverage = 0.5,
): number | null {
  let num = 0;
  let cov = 0;
  let total = 0;
  for (const [k, wk] of Object.entries(w)) {
    if (!wk) continue;
    total += Math.abs(wk);
    const v = z[k];
    if (v === null || v === undefined || !Number.isFinite(v)) continue;
    num += wk * v;
    cov += Math.abs(wk);
  }
  if (total === 0 || cov < minCoverage * total) return null;
  return num / cov;
}

export function scoreUniverse(rows: Row[], w: Weights, sectorNeutral: boolean, quantile: number): Scored[] {
  const scored: Scored[] = rows.map((r) => ({
    ...r,
    score: compositeScore(sectorNeutral ? r.zn : r.z, w),
    rank: null,
    pctile: null,
    signal: "NEUTRAL",
  }));
  const valid = scored
    .filter((r) => r.score !== null)
    .sort((a, b) => (b.score as number) - (a.score as number));
  const n = valid.length;
  const k = Math.max(1, Math.round(n * quantile));
  valid.forEach((r, i) => {
    r.rank = i + 1;
    r.pctile = n > 1 ? 1 - i / (n - 1) : 1;
    r.signal = i < k ? "LONG" : i >= n - k ? "SHORT" : "NEUTRAL";
  });
  return scored;
}

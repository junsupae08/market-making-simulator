/** Inverse normal CDF (Acklam's approximation, relative error below 1.2e-9). */
export function normInv(p: number): number {
  const a = [
    -39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716,
    2.506628277459239,
  ];
  const b = [
    -54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572,
  ];
  const c = [
    -0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968,
    2.938163982698783,
  ];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const poly = (k: number[], x: number) => k.reduce((s, v) => s * x + v, 0);
  if (p <= 0 || p >= 1) return p <= 0 ? -Infinity : Infinity;
  if (p > 1 - 0.02425) return -normInv(1 - p);
  if (p < 0.02425) {
    const q = Math.sqrt(-2 * Math.log(p));
    return poly(c, q) / (poly(d, q) * q + 1);
  }
  const q = p - 0.5;
  const r = q * q;
  return (poly(a, r) * q) / (poly(b, r) * r + 1);
}

const EULER = 0.5772156649015329;

/**
 * Sharpe ratio the best of `n` worthless, independent strategies is expected to
 * reach over `years`. A zero-skill annual Sharpe has a standard error of 1/√years.
 */
export function luckHurdle(n: number, years: number): number {
  if (n <= 1 || years <= 0) return 0;
  const z = (1 - EULER) * normInv(1 - 1 / n) + EULER * normInv(1 - 1 / (n * Math.E));
  return z / Math.sqrt(years);
}

const REBALANCE: Record<number, string> = { 5: "weekly", 10: "biweekly", 21: "monthly", 63: "quarterly" };

export const FACTOR_NAMES: Record<string, string> = {
  mom_12_1: "momentum 12-1",
  mom_6_1: "momentum 6-1",
  high_52w: "52-week high",
  trend: "trend",
  reversal_1m: "1-month reversal",
  rsi: "RSI oversold",
  low_vol: "low volatility",
  low_beta: "low beta",
  value: "value",
  quality: "quality",
};

export const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export const describe = (s: { factors: string[] }) =>
  capitalize(s.factors.map((f) => FACTOR_NAMES[f] ?? f).join(" + "));

export const cadence = (days: number) => REBALANCE[days] ?? `every ${days} days`;

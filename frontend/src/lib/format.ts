export const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

export const pct = (x: number | null | undefined, d = 2, sign = true) =>
  isNum(x) ? `${sign && x > 0 ? "+" : ""}${(x * 100).toFixed(d)}%` : "—";

export const num = (x: number | null | undefined, d = 2) =>
  isNum(x) ? x.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }) : "—";

export const usd = (x: number | null | undefined, d = 2) => (isNum(x) ? `$${num(x, d)}` : "—");

export const big = (x: number | null | undefined) => {
  if (!isNum(x)) return "—";
  const a = Math.abs(x);
  if (a >= 1e12) return `${(x / 1e12).toFixed(2)}T`;
  if (a >= 1e9) return `${(x / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `${(x / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `${(x / 1e3).toFixed(1)}K`;
  return x.toFixed(0);
};

export const signed = (x: number | null | undefined, d = 2) =>
  isNum(x) ? `${x > 0 ? "+" : ""}${x.toFixed(d)}` : "—";

export const tone = (x: number | null | undefined) =>
  !isNum(x) || x === 0 ? "text-ink-2" : x > 0 ? "text-up" : "text-down";

/** Diverging red/green background for a return, saturating at ±cap. */
export function retColor(x: number | null | undefined, cap = 0.03): string {
  if (!isNum(x)) return "#1a1d21";
  const t = Math.max(-1, Math.min(1, x / cap));
  const base = [32, 34, 37];
  const up = [46, 125, 84];
  const dn = [168, 58, 54];
  const tgt = t > 0 ? up : dn;
  const a = Math.pow(Math.abs(t), 0.8);
  const c = base.map((b, i) => Math.round(b + (tgt[i] - b) * a));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

/** Diverging colour for z-scores (−2..+2). */
export function zColor(z: number | null | undefined): string {
  if (!isNum(z)) return "transparent";
  const t = Math.max(-1, Math.min(1, z / 2));
  const a = Math.abs(t) * 0.45;
  return t > 0 ? `rgba(79,174,125,${a})` : `rgba(217,96,90,${a})`;
}

export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export const SECTOR_SHORT: Record<string, string> = {
  "Information Technology": "Tech",
  "Communication Services": "Comm",
  "Consumer Discretionary": "Cons Disc",
  "Consumer Staples": "Staples",
  "Health Care": "Health",
  Financials: "Financials",
  Industrials: "Industrials",
  Energy: "Energy",
  Utilities: "Utilities",
  "Real Estate": "Real Estate",
  Materials: "Materials",
};

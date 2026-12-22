export type FactorKey =
  | "mom_12_1"
  | "mom_6_1"
  | "high_52w"
  | "trend"
  | "reversal_1m"
  | "rsi"
  | "low_vol"
  | "low_beta"
  | "value"
  | "quality";

export type Weights = Record<string, number>;

export interface FactorMeta {
  key: FactorKey;
  name: string;
  category: string;
  description: string;
  default_weight: number;
  backtestable: boolean;
}

export interface MarketStatus {
  state: "open" | "pre" | "post" | "closed";
  is_open: boolean;
  now_et: string;
  close_time: string;
}

export interface Status {
  status: "starting" | "loading" | "ready" | "error";
  message: string;
  error: string | null;
  version: number;
  updated_at: string | null;
  market: MarketStatus;
  as_of: string | null;
  universe_size: number | null;
  fundamentals_coverage: number;
  history_start: string | null;
}

export interface Row {
  ticker: string;
  name: string;
  sector: string;
  industry: string;
  price: number | null;
  chg_1d: number | null;
  chg_5d: number | null;
  chg_1m: number | null;
  chg_3m: number | null;
  chg_ytd: number | null;
  chg_1y: number | null;
  volume: number | null;
  rel_volume: number | null;
  dollar_volume: number | null;
  market_cap: number | null;
  pe: number | null;
  forward_pe: number | null;
  dividend_yield: number | null;
  rsi: number | null;
  volatility: number | null;
  above_50: boolean;
  above_200: boolean;
  pct_from_high: number | null;
  pct_from_low: number | null;
  raw: Record<string, number | null>;
  z: Record<string, number | null>;
  zn: Record<string, number | null>;
}

export interface Mover {
  ticker: string;
  name: string;
  sector: string;
  price: number;
  chg_1d: number;
  rel_volume: number | null;
}
export interface Tile {
  ticker: string;
  name: string;
  sector: string;
  industry: string;
  price: number;
  chg_1d: number | null;
  chg_5d: number | null;
  chg_1m: number | null;
  chg_ytd: number | null;
  weight: number | null;
}
export interface SectorAgg {
  sector: string;
  count: number;
  market_cap: number | null;
  chg_1d: number | null;
  chg_5d: number | null;
  chg_1m: number | null;
  chg_ytd: number | null;
  breadth_200: number | null;
}

export interface Overview {
  as_of: string;
  count: number;
  version: number;
  spy: { price: number; chg_1d: number; chg_ytd: number | null };
  breadth: {
    advancers: number;
    decliners: number;
    above_50: number;
    above_200: number;
    new_highs: number;
    new_lows: number;
    median_chg: number;
    ew_chg: number;
  };
  sectors: SectorAgg[];
  gainers: Mover[];
  losers: Mover[];
  unusual_volume: Mover[];
  tiles: Tile[];
  breadth_history: [string, number | null, number | null, number | null][];
}

export type Pt = [string, number];

export interface StockDetail {
  ticker: string;
  info: Omit<Row, "raw" | "z" | "zn">;
  raw: Record<string, number | null>;
  z: Record<string, number | null>;
  zn: Record<string, number | null>;
  percentiles: Record<string, number | null>;
  fundamentals: Record<string, number | string | null>;
  bars: { t: string; o: number; h: number; l: number; c: number; v: number }[];
  indicators: Record<string, Pt[]>;
  score_history: Pt[];
  relative: [string, number, number][];
  risk: {
    beta_1y: number | null;
    corr_spy_1y: number | null;
    vol_1y: number | null;
    max_dd_1y: number | null;
  };
  peers: {
    ticker: string;
    name: string;
    price: number;
    chg_1d: number;
    chg_1m: number;
    chg_1y: number;
    market_cap: number | null;
    z: Record<string, number | null>;
    zn: Record<string, number | null>;
  }[];
}

export interface BacktestParams {
  weights: Weights;
  rebalance_days: number;
  quantile: number;
  cost_bps: number;
  lag: number;
  mode: "long_short" | "long_only";
  sector_neutral: boolean;
  beta_neutral: boolean;
  start?: string | null;
  end?: string | null;
}

export type Stats = Record<string, number | null>;
export interface ICSummary {
  mean: number | null;
  std: number | null;
  ir: number | null;
  t_stat: number | null;
  hit_rate: number | null;
  n: number;
}

export interface BacktestResult {
  params: BacktestParams;
  stats: Stats;
  gross_stats: Stats;
  benchmark_stats: { spy: Stats; equal_weight: Stats };
  equity: [string, number, number, number][];
  drawdown: Pt[];
  rolling_sharpe: Pt[];
  monthly: { year: number; month: number; ret: number }[];
  ic: { series: Pt[]; summary: ICSummary };
  quantiles: { quantile: number; period_return: number; annualized: number }[];
  factor_ic: ({ factor: string } & ICSummary)[];
  last_holdings: { date: string | null; long: string[]; short: string[] };
  turnover: Pt[];
}

export interface WalkForwardResult {
  split: string;
  fitted_weights: Weights;
  train_ic: ({ factor: string } & ICSummary)[];
  in_sample: { stats: Stats; equity: [string, number, number, number][] };
  out_of_sample: BacktestResult;
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, init);
  if (!r.ok) {
    let msg = `${r.status} ${r.statusText}`;
    try {
      const j = await r.json();
      if (j.detail) msg = typeof j.detail === "string" ? j.detail : JSON.stringify(j.detail);
    } catch {
      /* not json */
    }
    throw new Error(msg);
  }
  return r.json() as Promise<T>;
}

const post = <T>(path: string, body: unknown) =>
  req<T>(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

export const api = {
  status: () => req<Status>("/api/status"),
  factors: () => req<{ factors: FactorMeta[]; default_weights: Weights }>("/api/factors"),
  overview: () => req<Overview>("/api/overview"),
  screener: () => req<{ as_of: string; version: number; rows: Row[] }>("/api/screener"),
  stock: (t: string, range: string) => req<StockDetail>(`/api/stock/${encodeURIComponent(t)}?range=${range}`),
  intraday: (t: string) =>
    req<{ ticker: string; bars: { t: number; o: number; h: number; l: number; c: number; v: number }[] }>(
      `/api/stock/${encodeURIComponent(t)}/intraday`,
    ),
  backtest: (p: BacktestParams) => post<BacktestResult>("/api/backtest", p),
  walkForward: (p: BacktestParams & { split: string }) =>
    post<WalkForwardResult>("/api/backtest/walk-forward", p),
};

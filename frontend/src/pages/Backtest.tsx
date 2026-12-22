import clsx from "clsx";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { api, type BacktestParams, type BacktestResult, type Stats, type WalkForwardResult } from "../api";
import WeightPanel from "../components/WeightPanel";
import {
  axisTick,
  Card,
  ErrorBox,
  gridStroke,
  Key,
  PageHeader,
  Seg,
  Spinner,
  Stat,
  Toggle,
  tooltipStyle,
} from "../components/ui";
import { useDebounced, useFactors, useLiveStatus } from "../lib/hooks";
import { luckHurdle } from "../lib/luck";
import { MONTHS, isNum, num, pct, retColor, signed } from "../lib/format";
import { useSettings } from "../lib/settings";

const PRICE_KEYS = ["mom_12_1", "mom_6_1", "high_52w", "trend", "reversal_1m", "rsi", "low_vol", "low_beta"];
const DOWN = "var(--down)";

const dateTick = (t: string) => t.slice(0, 4);

export default function Backtest() {
  const { weights, setWeights, sectorNeutral, quantile, setQuantile } = useSettings();
  const { status } = useLiveStatus();
  const ready = !!status?.research_ready;
  const [query] = useSearchParams();
  const [rebalance, setRebalance] = useState(Number(query.get("rebalance")) || 21);
  const [universe, setUniverse] = useState<"pit" | "today">("pit");
  const [cost, setCost] = useState(5);
  const [lag, setLag] = useState(1);
  const [mode, setMode] = useState<"long_short" | "long_only">("long_short");
  const [betaNeutral, setBetaNeutral] = useState(true);
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [logScale, setLogScale] = useState(false);
  const [split, setSplit] = useState("2020-01-01");

  const params: BacktestParams = useMemo(
    () => ({
      weights: Object.fromEntries(PRICE_KEYS.map((k) => [k, weights[k] ?? 0])),
      rebalance_days: rebalance,
      quantile,
      cost_bps: cost,
      lag,
      mode,
      sector_neutral: sectorNeutral,
      beta_neutral: betaNeutral,
      start: start || null,
      end: end || null,
      universe,
    }),
    [weights, rebalance, quantile, cost, lag, mode, sectorNeutral, betaNeutral, start, end, universe],
  );
  const debounced = useDebounced(params, 400);
  const hasPriceWeight = PRICE_KEYS.some((k) => (weights[k] ?? 0) !== 0);

  const q = useQuery({
    queryKey: ["backtest", debounced],
    queryFn: () => api.backtest(debounced),
    enabled: hasPriceWeight && ready,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
  });
  const wf = useMutation({ mutationFn: () => api.walkForward({ ...params, split }) });
  const r = q.data;
  const trials = useTrials(r);

  return (
    <div className="space-y-4">
      <PageHeader title="Backtest">
        Trade the top-ranked stocks against the bottom-ranked ones, using only what was known on each date.
        Every variation you try here counts as a try, and raises the bar for the next one.
      </PageHeader>
      <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
        <aside className="space-y-4 lg:self-start">
          <Card title="Portfolio">
            <div className="space-y-2.5 text-xs">
              <Row label="Side">
                <Seg
                  value={mode}
                  onChange={setMode}
                  options={[
                    { value: "long_short", label: "L/S" },
                    { value: "long_only", label: "long" },
                  ]}
                />
              </Row>
              <Row label="Stocks">
                <Seg
                  value={universe}
                  onChange={setUniverse}
                  options={[
                    { value: "pit", label: "as of date" },
                    { value: "today", label: "today's" },
                  ]}
                />
              </Row>
              {mode === "long_short" && (
                <Toggle checked={betaNeutral} onChange={setBetaNeutral} label="Match leg betas" />
              )}
              <Row label="Rebalance">
                <Seg
                  value={rebalance}
                  onChange={setRebalance}
                  options={[
                    { value: 5, label: "1w" },
                    { value: 10, label: "2w" },
                    { value: 21, label: "1m" },
                    { value: 63, label: "3m" },
                  ]}
                />
              </Row>
              <Row label="Each leg, %">
                <Seg
                  value={quantile}
                  onChange={setQuantile}
                  options={[
                    { value: 0.05, label: "5" },
                    { value: 0.1, label: "10" },
                    { value: 0.2, label: "20" },
                    { value: 0.3, label: "30" },
                  ]}
                />
              </Row>
              <Row label="Trade at">
                <Seg
                  value={lag}
                  onChange={setLag}
                  options={[
                    { value: 0, label: "+0d" },
                    { value: 1, label: "+1d" },
                    { value: 2, label: "+2d" },
                  ]}
                />
              </Row>
              <div>
                <div className="text-mute flex justify-between">
                  Cost <span className="num text-ink-2">{cost} bps</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={50}
                  step={1}
                  value={cost}
                  onChange={(e) => setCost(Number(e.target.value))}
                />
              </div>
              <div className="flex gap-1">
                <input
                  type="date"
                  value={start}
                  min="2010-01-04"
                  aria-label="Start date"
                  onChange={(e) => setStart(e.target.value)}
                  className="num border-line-2 bg-panel text-ink-2 w-full min-w-0 rounded-md border px-1 py-1 text-[11px]"
                />
                <input
                  type="date"
                  value={end}
                  aria-label="End date"
                  onChange={(e) => setEnd(e.target.value)}
                  className="num border-line-2 bg-panel text-ink-2 w-full min-w-0 rounded-md border px-1 py-1 text-[11px]"
                />
              </div>
            </div>
          </Card>
          <Card title="Weights">
            <WeightPanel backtestMode />
          </Card>
        </aside>

        <div className="min-w-0 space-y-4">
          {!hasPriceWeight ? (
            <p className="text-mute py-10 text-sm">Set a non-zero weight on at least one price factor.</p>
          ) : q.error ? (
            <ErrorBox error={q.error} />
          ) : !r ? (
            <Spinner label={ready ? undefined : "Loading 17 years of prices…"} />
          ) : (
            <div className={clsx("space-y-4", q.isFetching && "opacity-60")}>
              {universe === "today" && (
                <p className="border-warn bg-panel text-ink-2 rounded-lg border px-4 py-3 text-sm">
                  <strong className="text-ink font-semibold">These results are biased.</strong> This applies
                  today's index members to the past, so it only buys companies that were going to do well
                  enough to still be here.{" "}
                  <Link to="/data" className="text-accent-ink hover:underline">
                    See how much that adds
                  </Link>
                </p>
              )}

              <Scorecard r={r} trials={trials} />

              <div className="grid gap-4 xl:grid-cols-[1fr_300px]">
                <Card
                  title="Growth of $1"
                  right={
                    <>
                      <Key color="var(--accent)">Strategy</Key>
                      <Key color="var(--series-2)">SPY</Key>
                      <Key color="var(--placebo)">Equal weight</Key>
                      <Toggle checked={logScale} onChange={setLogScale} label="Log scale" />
                    </>
                  }
                >
                  <EquityChart data={r.equity} log={logScale} />
                </Card>
                <Card title="Summary" pad={false}>
                  <StatsTable r={r} />
                </Card>
              </div>

              <div className="grid gap-4 xl:grid-cols-2">
                <Card title="Drawdown">
                  <div className="h-44">
                    <ResponsiveContainer>
                      <AreaChart
                        data={r.drawdown.map(([t, v]) => ({ t, v: v * 100 }))}
                        margin={{ left: -15, right: 5 }}
                      >
                        <CartesianGrid stroke={gridStroke} vertical={false} />
                        <XAxis dataKey="t" tick={axisTick} minTickGap={60} tickFormatter={dateTick} />
                        <YAxis tick={axisTick} tickFormatter={(v: number) => `${v.toFixed(0)}%`} />
                        <Tooltip {...tooltipStyle} formatter={(v) => `${Number(v).toFixed(1)}%`} />
                        <Area
                          dataKey="v"
                          name="dd"
                          stroke={DOWN}
                          fill={DOWN}
                          fillOpacity={0.1}
                          strokeWidth={1}
                          dot={false}
                          isAnimationActive={false}
                        />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </Card>
                <Card title="Six-month rolling Sharpe">
                  <div className="h-44">
                    <ResponsiveContainer>
                      <LineChart
                        data={r.rolling_sharpe.map(([t, v]) => ({ t, v }))}
                        margin={{ left: -15, right: 5 }}
                      >
                        <CartesianGrid stroke={gridStroke} vertical={false} />
                        <XAxis dataKey="t" tick={axisTick} minTickGap={60} tickFormatter={dateTick} />
                        <YAxis tick={axisTick} />
                        <ReferenceLine y={0} stroke="var(--line-2)" />
                        <Tooltip {...tooltipStyle} formatter={(v) => Number(v).toFixed(2)} />
                        <Line
                          dataKey="v"
                          name="sharpe"
                          stroke="var(--accent)"
                          dot={false}
                          strokeWidth={1}
                          isAnimationActive={false}
                        />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                </Card>
              </div>

              <div className="grid gap-4 xl:grid-cols-2">
                <Card title="Cumulative rank IC" right={<ICSummary r={r} />}>
                  <ICChart r={r} />
                </Card>
                <Card title="Annualized return by score quintile">
                  <QuintileChart r={r} />
                </Card>
              </div>

              <div className="grid gap-4 xl:grid-cols-[1.4fr_1fr]">
                <Card title="Monthly returns (%)" pad={false}>
                  <MonthlyTable r={r} />
                </Card>
                <Card title="Single-factor IC" pad={false}>
                  <FactorICTable rows={r.factor_ic} />
                </Card>
              </div>

              <Card title={`Holdings at ${r.last_holdings.date ?? ""}`}>
                {(["long", "short"] as const)
                  .filter((k) => r.last_holdings[k].length)
                  .map((k) => (
                    <p key={k} className="mb-1.5 text-xs leading-relaxed">
                      <span className={clsx("mr-2", k === "long" ? "text-up" : "text-down")}>{k}</span>
                      {r.last_holdings[k].map((t, n) => (
                        <span key={t}>
                          {n > 0 && " "}
                          <Link to={`/stock/${t}`} className="num text-ink-2 hover:text-ink">
                            {t}
                          </Link>
                        </span>
                      ))}
                    </p>
                  ))}
              </Card>

              <WalkForward
                wf={wf}
                split={split}
                setSplit={setSplit}
                onRun={() => wf.mutate()}
                onApply={(w) => setWeights({ ...weights, ...w })}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Remembers every distinct backtest this browser has seen, because each one is a trial. */
function useTrials(r: BacktestResult | undefined) {
  const [seen, setSeen] = useState<Record<string, number>>(() => {
    try {
      return JSON.parse(localStorage.getItem("fl.trials.v2") ?? "{}");
    } catch {
      return {};
    }
  });
  useEffect(() => {
    if (!r || !isNum(r.stats.info_ratio)) return;
    const { weights, ...rest } = r.params;
    const key = JSON.stringify([Object.entries(weights).sort(), Object.values(rest)]);
    // Market exposure is not skill, so count what is left after removing it.
    const sharpe = r.stats.info_ratio;
    setSeen((s) => {
      if (key in s) return s;
      const next = { ...s, [key]: sharpe };
      localStorage.setItem("fl.trials.v2", JSON.stringify(next));
      return next;
    });
  }, [r]);
  const reset = () => {
    localStorage.removeItem("fl.trials.v2");
    setSeen({});
  };
  const values = Object.values(seen);
  return { count: values.length, best: values.length ? Math.max(...values) : null, reset };
}

function Scorecard({ r, trials }: { r: BacktestResult; trials: ReturnType<typeof useTrials> }) {
  const s = r.stats;
  const hurdle = luckHurdle(trials.count, s.years ?? 0);
  const half = 1.96 * (s.sharpe_se ?? 0);
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Stat
        label="Sharpe"
        value={num(s.sharpe)}
        note={`95% interval ${num((s.sharpe ?? 0) - half)} to ${num((s.sharpe ?? 0) + half)}`}
      />
      <Stat label="Return per year" value={pct(s.cagr, 1)} note={`${num(s.years, 1)} years, after costs`} />
      <Stat label="Worst drawdown" value={pct(s.max_drawdown, 0)} note={`Beta to SPY ${num(s.beta)}`} />
      <Stat
        label="Variations you've tried"
        value={trials.count}
        note={
          <>
            {trials.count > 1
              ? `Net of market exposure, luck alone would reach a Sharpe of about ${num(hurdle)}. Your best is ${num(trials.best)}.`
              : "The luck bar rises as this grows."}{" "}
            <button type="button" onClick={trials.reset} className="text-accent-ink hover:underline">
              Reset
            </button>
          </>
        }
      />
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="text-mute flex items-center justify-between">
      {label}
      {children}
    </div>
  );
}

function EquityChart({ data, log }: { data: BacktestResult["equity"]; log: boolean }) {
  const rows = data.map(([t, a, b, c]) => ({ t, strat: a, spy: b, ew: c }));
  return (
    <div className="h-[340px]">
      <ResponsiveContainer>
        <LineChart data={rows} margin={{ left: -5, right: 5 }}>
          <CartesianGrid stroke={gridStroke} vertical={false} />
          <XAxis dataKey="t" tick={axisTick} minTickGap={60} tickFormatter={dateTick} />
          <YAxis
            scale={log ? "log" : "auto"}
            domain={["auto", "auto"]}
            tick={axisTick}
            tickFormatter={(v: number) => `$${v > 0 && v < 2 ? v.toFixed(1) : v.toFixed(0)}`}
            width={44}
            allowDataOverflow
          />
          <Tooltip {...tooltipStyle} formatter={(v) => Number(v).toFixed(3)} />
          <ReferenceLine y={1} stroke="var(--line-2)" />
          <Line
            dataKey="strat"
            name="Strategy"
            stroke="var(--accent)"
            dot={false}
            strokeWidth={2}
            isAnimationActive={false}
          />
          <Line
            dataKey="spy"
            name="SPY"
            stroke="var(--series-2)"
            dot={false}
            strokeWidth={1}
            isAnimationActive={false}
          />
          <Line
            dataKey="ew"
            name="Equal weight"
            stroke="var(--placebo)"
            dot={false}
            strokeWidth={1}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

function StatsTable({ r }: { r: BacktestResult }) {
  const s = r.stats;
  const spy = r.benchmark_stats.spy;
  const ew = r.benchmark_stats.equal_weight;
  const rows: [string, string, (x: number | null | undefined) => string][] = [
    ["CAGR", "cagr", (x) => pct(x, 1)],
    ["Vol", "volatility", (x) => pct(x, 1, false)],
    ["Sharpe", "sharpe", (x) => num(x, 2)],
    ["Sortino", "sortino", (x) => num(x, 2)],
    ["Max DD", "max_drawdown", (x) => pct(x, 1)],
    ["Calmar", "calmar", (x) => num(x, 2)],
    ["Hit rate", "hit_rate", (x) => pct(x, 1, false)],
  ];
  const extra: [string, string][] = [
    ["Beta (SPY)", num(s.beta, 2)],
    ["Alpha (ann.)", pct(s.alpha, 1)],
    ["Info ratio", num(s.info_ratio, 2)],
    ["Gross Sharpe", num(r.gross_stats.sharpe, 2)],
    ["Turnover / yr", isNum(s.annual_turnover) ? `${(s.annual_turnover * 100).toFixed(0)}%` : "—"],
    ["Cost drag / yr", pct(s.cost_drag, 2, false)],
    ["Rebalances", String(s.rebalances ?? "—")],
  ];
  return (
    <table className="num w-full text-xs">
      <thead className="text-mute">
        <tr>
          <th className="px-3 py-1.5 text-left font-normal" />
          <th className="text-ink text-right font-normal">Strategy</th>
          <th className="text-right font-normal">SPY</th>
          <th className="px-3 text-right font-normal">Equal</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([label, k, f]) => (
          <tr key={k} className="border-line/70 border-t">
            <td className="text-mute px-3 py-1 font-sans">{label}</td>
            <td className="text-ink text-right">{f((s as Stats)[k])}</td>
            <td className="text-ink-2 text-right">{f(spy[k])}</td>
            <td className="text-ink-2 px-3 text-right">{f(ew[k])}</td>
          </tr>
        ))}
        {extra.map(([label, v], n) => (
          <tr key={label} className={clsx("border-t", n === 0 ? "border-line-2" : "border-line/70")}>
            <td className="text-mute px-3 py-1 font-sans">{label}</td>
            <td className="text-ink text-right">{v}</td>
            <td colSpan={2} />
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ICSummary({ r }: { r: BacktestResult }) {
  const s = r.ic.summary;
  return (
    <span className="num text-mute text-xs">
      mean <span className="text-ink">{signed(s.mean, 3)}</span> · t{" "}
      <span className={clsx(isNum(s.t_stat) && Math.abs(s.t_stat) >= 2 ? "text-warn" : "text-ink")}>
        {num(s.t_stat, 2)}
      </span>{" "}
      · icir {num(s.ir, 2)}
    </span>
  );
}

function ICChart({ r }: { r: BacktestResult }) {
  let cum = 0;
  const rows = r.ic.series.map(([t, v]) => ({ t, ic: v, cum: (cum += v) }));
  return (
    <div className="h-48">
      <ResponsiveContainer>
        <LineChart data={rows} margin={{ left: -10, right: 8, top: 8 }}>
          <CartesianGrid stroke={gridStroke} vertical={false} />
          <XAxis dataKey="t" tick={axisTick} minTickGap={60} tickFormatter={dateTick} />
          <YAxis tick={axisTick} />
          <Tooltip {...tooltipStyle} formatter={(v) => Number(v).toFixed(3)} />
          <ReferenceLine y={0} stroke="var(--line-2)" />
          <Line
            dataKey="cum"
            name="Cumulative IC"
            stroke="var(--accent)"
            strokeWidth={2}
            dot={false}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

function QuintileChart({ r }: { r: BacktestResult }) {
  const rows = r.quantiles.map((q) => ({ q: `Q${q.quantile}`, v: q.annualized * 100 }));
  return (
    <div className="h-48">
      <ResponsiveContainer>
        <BarChart data={rows} margin={{ left: -15, right: 5 }}>
          <CartesianGrid stroke={gridStroke} vertical={false} />
          <XAxis dataKey="q" tick={axisTick} />
          <YAxis tick={axisTick} tickFormatter={(v: number) => `${v.toFixed(0)}%`} />
          <Tooltip {...tooltipStyle} formatter={(v) => `${Number(v).toFixed(2)}%`} />
          <Bar
            dataKey="v"
            name="ann. return"
            fill="var(--accent)"
            maxBarSize={24}
            radius={[4, 4, 0, 0]}
            isAnimationActive={false}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function MonthlyTable({ r }: { r: BacktestResult }) {
  const years = [...new Set(r.monthly.map((m) => m.year))].sort();
  const get = (y: number, m: number) => r.monthly.find((x) => x.year === y && x.month === m)?.ret;
  return (
    <div className="overflow-x-auto p-2">
      <table className="num w-full text-[11px]">
        <thead>
          <tr className="text-mute">
            {["", ...MONTHS, "yr"].map((h) => (
              <th key={h} className="py-1 font-sans font-normal">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {years.map((y) => (
            <tr key={y}>
              <td className="text-mute pr-2">{y}</td>
              {[...Array(12).keys()].map((m) => {
                const v = get(y, m + 1);
                return (
                  <td
                    key={m}
                    className="border-bg border py-0.5 text-center text-white"
                    style={{ background: v === undefined ? "transparent" : retColor(v, 0.06) }}
                  >
                    {v === undefined ? "" : (v * 100).toFixed(1)}
                  </td>
                );
              })}
              <td
                className="border-bg border px-1 py-0.5 text-center text-white"
                style={{ background: retColor(get(y, 0), 0.25) }}
              >
                {pct(get(y, 0), 1)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FactorICTable({ rows }: { rows: BacktestResult["factor_ic"] }) {
  const meta = useFactors().data?.factors ?? [];
  const name = (k: string) => meta.find((f) => f.key === k)?.name ?? k;
  return (
    <table className="w-full text-xs">
      <thead className="text-mute">
        <tr>
          <th className="px-3 py-1.5 text-left font-normal" />
          <th className="text-right font-normal">mean</th>
          <th className="text-right font-normal">icir</th>
          <th className="text-right font-normal">t</th>
          <th className="px-3 text-right font-normal">&gt;0</th>
        </tr>
      </thead>
      <tbody className="num">
        {[...rows]
          .sort((a, b) => (b.t_stat ?? 0) - (a.t_stat ?? 0))
          .map((f) => (
            <tr key={f.factor} className="border-line/70 border-t">
              <td className="text-ink-2 px-3 py-1 font-sans">{name(f.factor)}</td>
              <td className={clsx("text-right", (f.mean ?? 0) >= 0 ? "text-up" : "text-down")}>
                {signed(f.mean, 3)}
              </td>
              <td className="text-right">{num(f.ir, 2)}</td>
              <td className={clsx("text-right", isNum(f.t_stat) && Math.abs(f.t_stat) >= 2 && "text-warn")}>
                {num(f.t_stat, 2)}
              </td>
              <td className="text-mute px-3 text-right">{pct(f.hit_rate, 0, false)}</td>
            </tr>
          ))}
      </tbody>
    </table>
  );
}

function WalkForward({
  wf,
  split,
  setSplit,
  onRun,
  onApply,
}: {
  wf: { data?: WalkForwardResult; isPending: boolean; error: Error | null };
  split: string;
  setSplit: (s: string) => void;
  onRun: () => void;
  onApply: (w: Record<string, number>) => void;
}) {
  const meta = useFactors().data?.factors ?? [];
  const d = wf.data;
  const cmp: [string, string, (x: number | null | undefined) => string][] = [
    ["CAGR", "cagr", (x) => pct(x, 1)],
    ["Sharpe", "sharpe", (x) => num(x, 2)],
    ["Max DD", "max_drawdown", (x) => pct(x, 1)],
    ["Vol", "volatility", (x) => pct(x, 1, false)],
    ["Beta", "beta", (x) => num(x, 2)],
  ];

  return (
    <Card title="Walk-forward: fit on the past, test on what came after">
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <span className="text-mute">Train before</span>
        <input
          type="date"
          value={split}
          onChange={(e) => setSplit(e.target.value)}
          className="num border-line bg-bg text-ink-2 border px-1.5 py-0.5"
        />
        <button
          onClick={onRun}
          disabled={wf.isPending}
          className="bg-ink text-panel rounded-md px-3 py-1 font-medium disabled:opacity-50"
        >
          {wf.isPending ? "Fitting…" : "Fit and test"}
        </button>
        <span className="text-mute">
          Weights each factor by its in-sample information ratio, and leaves a gap before the split so no
          training return overlaps the test.
        </span>
      </div>
      {wf.error && (
        <div className="mt-3">
          <ErrorBox error={wf.error} />
        </div>
      )}
      {d && (
        <div className="mt-4 grid gap-6 lg:grid-cols-[260px_240px_1fr]">
          <div>
            <table className="num w-full text-xs">
              <tbody>
                {Object.entries(d.fitted_weights).map(([k, w]) => (
                  <tr key={k} className={clsx(!w && "text-mute")}>
                    <td className="py-0.5 font-sans">{meta.find((f) => f.key === k)?.name ?? k}</td>
                    <td className="text-right">{signed(w, 2)}</td>
                    <td className="text-mute text-right">
                      t {num(d.train_ic.find((x) => x.factor === k)?.t_stat, 1)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <button
              onClick={() => onApply(d.fitted_weights)}
              className="text-accent mt-2 text-xs hover:underline"
            >
              Use these weights
            </button>
          </div>
          <table className="num w-full self-start text-xs">
            <thead className="text-mute">
              <tr>
                <th className="pb-1 text-left font-normal" />
                <th className="text-right font-normal">in</th>
                <th className="text-right font-normal">out</th>
              </tr>
            </thead>
            <tbody>
              {cmp.map(([l, k, f]) => (
                <tr key={k} className="border-line/70 border-t">
                  <td className="text-mute py-1 font-sans">{l}</td>
                  <td className="text-ink-2 text-right">{f(d.in_sample.stats[k])}</td>
                  <td className="text-right">{f(d.out_of_sample.stats[k])}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <EquityChart data={d.out_of_sample.equity} log={false} />
        </div>
      )}
    </Card>
  );
}

import clsx from "clsx";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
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
import { axisTick, Card, ErrorBox, gridStroke, Seg, Spinner, Toggle, tooltipStyle } from "../components/ui";
import { useDebounced, useFactors, useLiveStatus } from "../lib/hooks";
import { MONTHS, isNum, num, pct, retColor, signed } from "../lib/format";
import { useSettings } from "../lib/settings";

const PRICE_KEYS = ["mom_12_1", "mom_6_1", "high_52w", "trend", "reversal_1m", "rsi", "low_vol", "low_beta"];
const UP = "#4fae7d";
const DOWN = "#d9605a";

const dateTick = (t: string) => t.slice(0, 7);

export default function Backtest() {
  const { weights, setWeights, sectorNeutral, quantile, setQuantile } = useSettings();
  const { status } = useLiveStatus();
  const [rebalance, setRebalance] = useState(21);
  const [cost, setCost] = useState(5);
  const [lag, setLag] = useState(1);
  const [mode, setMode] = useState<"long_short" | "long_only">("long_short");
  const [betaNeutral, setBetaNeutral] = useState(true);
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [logScale, setLogScale] = useState(false);
  const [split, setSplit] = useState("2024-01-01");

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
    }),
    [weights, rebalance, quantile, cost, lag, mode, sectorNeutral, betaNeutral, start, end],
  );
  const debounced = useDebounced(params, 400);
  const hasPriceWeight = PRICE_KEYS.some((k) => (weights[k] ?? 0) !== 0);

  const q = useQuery({
    queryKey: ["backtest", debounced],
    queryFn: () => api.backtest(debounced),
    enabled: hasPriceWeight,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
  });
  const wf = useMutation({ mutationFn: () => api.walkForward({ ...params, split }) });
  const r = q.data;

  return (
    <div className="grid gap-4 lg:grid-cols-[240px_1fr]">
      <aside className="space-y-4 lg:sticky lg:top-15 lg:max-h-[calc(100vh-80px)] lg:self-start lg:overflow-auto">
        <Card title="Portfolio">
          <div className="space-y-2.5 text-xs">
            <Row label="side">
              <Seg
                value={mode}
                onChange={setMode}
                options={[
                  { value: "long_short", label: "L/S" },
                  { value: "long_only", label: "long" },
                ]}
              />
            </Row>
            {mode === "long_short" && (
              <Toggle checked={betaNeutral} onChange={setBetaNeutral} label="Match leg betas" />
            )}
            <Row label="rebalance">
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
            <Row label="bucket %">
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
            <Row label="fill">
              <Seg
                value={lag}
                onChange={setLag}
                options={[
                  { value: 0, label: "t" },
                  { value: 1, label: "t+1" },
                  { value: 2, label: "t+2" },
                ]}
              />
            </Row>
            <div>
              <div className="text-mute flex justify-between">
                cost <span className="num text-ink-2">{cost} bps</span>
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
                min={status?.history_start ?? undefined}
                onChange={(e) => setStart(e.target.value)}
                className="num border-line bg-bg text-ink-2 w-full border px-1 py-0.5 text-[11px]"
              />
              <input
                type="date"
                value={end}
                onChange={(e) => setEnd(e.target.value)}
                className="num border-line bg-bg text-ink-2 w-full border px-1 py-0.5 text-[11px]"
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
          <Spinner />
        ) : (
          <div className={clsx("space-y-4", q.isFetching && "opacity-60")}>
            {mode === "long_only" && (
              <p className="border-gold text-ink-2 border-l-2 pl-3 text-xs">
                Long-only numbers are inflated by survivorship bias (the universe is today's index members).
                The equal-weight column is the fairer comparison.
              </p>
            )}

            <div className="grid gap-4 xl:grid-cols-[1fr_300px]">
              <Card title="Equity" right={<Toggle checked={logScale} onChange={setLogScale} label="log" />}>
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
                        fillOpacity={0.15}
                        strokeWidth={1}
                        dot={false}
                        isAnimationActive={false}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </Card>
              <Card title="Rolling 126d Sharpe">
                <div className="h-44">
                  <ResponsiveContainer>
                    <LineChart
                      data={r.rolling_sharpe.map(([t, v]) => ({ t, v }))}
                      margin={{ left: -15, right: 5 }}
                    >
                      <CartesianGrid stroke={gridStroke} vertical={false} />
                      <XAxis dataKey="t" tick={axisTick} minTickGap={60} tickFormatter={dateTick} />
                      <YAxis tick={axisTick} />
                      <ReferenceLine y={0} stroke="#30343a" />
                      <Tooltip {...tooltipStyle} formatter={(v) => Number(v).toFixed(2)} />
                      <Line
                        dataKey="v"
                        name="sharpe"
                        stroke="#e4e4e1"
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
              <Card title="Rank IC per rebalance" right={<ICSummary r={r} />}>
                <ICChart r={r} />
              </Card>
              <Card title="Forward return by quintile (ann.)">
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
    <div className="h-72">
      <ResponsiveContainer>
        <LineChart data={rows} margin={{ left: -5, right: 5 }}>
          <CartesianGrid stroke={gridStroke} vertical={false} />
          <XAxis dataKey="t" tick={axisTick} minTickGap={60} tickFormatter={dateTick} />
          <YAxis
            scale={log ? "log" : "auto"}
            domain={["auto", "auto"]}
            tick={axisTick}
            tickFormatter={(v: number) => v.toFixed(2)}
            width={44}
            allowDataOverflow
          />
          <Tooltip {...tooltipStyle} formatter={(v) => Number(v).toFixed(3)} />
          <Legend verticalAlign="top" height={22} iconType="plainline" wrapperStyle={{ fontSize: 11 }} />
          <ReferenceLine y={1} stroke="#30343a" />
          <Line
            dataKey="strat"
            name="strategy"
            stroke="#d6a656"
            dot={false}
            strokeWidth={1.5}
            isAnimationActive={false}
          />
          <Line
            dataKey="spy"
            name="SPY"
            stroke="#a9aaa6"
            dot={false}
            strokeWidth={1}
            isAnimationActive={false}
          />
          <Line
            dataKey="ew"
            name="equal-weight"
            stroke="#5c5e62"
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
          <th className="text-ink text-right font-normal">strat</th>
          <th className="text-right font-normal">spy</th>
          <th className="px-3 text-right font-normal">ew</th>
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
      <span className={clsx(isNum(s.t_stat) && Math.abs(s.t_stat) >= 2 ? "text-gold" : "text-ink")}>
        {num(s.t_stat, 2)}
      </span>{" "}
      · icir {num(s.ir, 2)}
    </span>
  );
}

function ICChart({ r }: { r: BacktestResult }) {
  let cum = 0;
  const rows = r.ic.series.map(([t, v]) => {
    cum += v;
    return { t, ic: v, cum };
  });
  return (
    <div className="h-48">
      <ResponsiveContainer>
        <ComposedChart data={rows} margin={{ left: -15, right: -10 }}>
          <CartesianGrid stroke={gridStroke} vertical={false} />
          <XAxis dataKey="t" tick={axisTick} minTickGap={60} tickFormatter={dateTick} />
          <YAxis yAxisId="l" tick={axisTick} />
          <YAxis yAxisId="r" orientation="right" tick={axisTick} />
          <Tooltip {...tooltipStyle} formatter={(v) => Number(v).toFixed(3)} />
          <ReferenceLine yAxisId="l" y={0} stroke="#30343a" />
          <Bar yAxisId="l" dataKey="ic" name="ic" isAnimationActive={false}>
            {rows.map((d) => (
              <Cell key={d.t} fill={d.ic >= 0 ? UP : DOWN} fillOpacity={0.7} />
            ))}
          </Bar>
          <Line
            yAxisId="r"
            dataKey="cum"
            name="cumulative"
            stroke="#e4e4e1"
            dot={false}
            strokeWidth={1}
            isAnimationActive={false}
          />
        </ComposedChart>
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
          <Bar dataKey="v" name="ann. return" fill="#a9aaa6" isAnimationActive={false} />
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
                    className="border-bg border py-0.5 text-center text-[#f2f2ef]"
                    style={{ background: v === undefined ? "transparent" : retColor(v, 0.06) }}
                  >
                    {v === undefined ? "" : (v * 100).toFixed(1)}
                  </td>
                );
              })}
              <td
                className="border-bg border px-1 py-0.5 text-center text-[#f2f2ef]"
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
              <td className={clsx("text-right", isNum(f.t_stat) && Math.abs(f.t_stat) >= 2 && "text-gold")}>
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
    <Card title="Walk-forward">
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <span className="text-mute">train before</span>
        <input
          type="date"
          value={split}
          onChange={(e) => setSplit(e.target.value)}
          className="num border-line bg-bg text-ink-2 border px-1.5 py-0.5"
        />
        <button
          onClick={onRun}
          disabled={wf.isPending}
          className="border-line-2 text-ink hover:bg-panel-2 border px-3 py-0.5 disabled:opacity-50"
        >
          {wf.isPending ? "fitting…" : "fit and test"}
        </button>
        <span className="text-mute">
          weights ∝ in-sample ICIR for factors with |t| &gt; 1, one-period embargo before the split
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
              use these weights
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

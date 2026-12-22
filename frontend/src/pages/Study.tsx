import clsx from "clsx";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { api, type StrategySpec, type StudyParams, type StudyResult } from "../api";
import {
  axisTick,
  Card,
  ErrorBox,
  gridStroke,
  Key,
  Seg,
  Spinner,
  Stat,
  Toggle,
  tooltipStyle,
} from "../components/ui";
import { useLiveStatus } from "../lib/hooks";
import { niceTicks, num, pct } from "../lib/format";
import { cadence, describe } from "../lib/luck";
import { DEFAULT_WEIGHTS, useSettings } from "../lib/settings";

const PERIODS = {
  all: { label: "2010–now", start: null, end: null },
  early: { label: "2010–17", start: null, end: "2017-12-31" },
  late: { label: "2018–now", start: "2018-01-01", end: null },
} as const;

const share = (x: number) => (x < 0.01 ? "less than 1%" : `${Math.round(x * 100)}%`);

export default function Study() {
  const { status } = useLiveStatus();
  const [size, setSize] = useState(8);
  const [neutral, setNeutral] = useState(true);
  const [beta, setBeta] = useState(true);
  const [cost, setCost] = useState(5);
  const [period, setPeriod] = useState<keyof typeof PERIODS>("all");

  const isDefault = size === 8 && neutral && beta && cost === 5 && period === "all";
  const params: StudyParams = {
    max_factors: size,
    sector_neutral: neutral,
    beta_neutral: beta,
    cost_bps: cost,
    placebos: isDefault ? 500 : 200,
    start: PERIODS[period].start,
    end: PERIODS[period].end,
  };
  const q = useQuery({
    queryKey: ["study", params],
    queryFn: () => api.study(params),
    enabled: !!status?.research_ready,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
  });
  const d = q.data;

  if (q.error) return <ErrorBox error={q.error} />;
  if (!d)
    return (
      <Spinner
        label={
          status?.research_ready
            ? "Running 766,530 backtests. The first run takes about a minute."
            : "Loading 17 years of prices…"
        }
      />
    );

  return (
    <div className="space-y-5">
      <Headline d={d} />

      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <Control label="Combine up to">
          <Seg
            value={size}
            onChange={setSize}
            options={[
              { value: 1, label: "1 factor" },
              { value: 2, label: "2" },
              { value: 3, label: "3" },
              { value: 8, label: "all 8" },
            ]}
          />
        </Control>
        <Control label="Period">
          <Seg
            value={period}
            onChange={setPeriod}
            options={(Object.keys(PERIODS) as (keyof typeof PERIODS)[]).map((k) => ({
              value: k,
              label: PERIODS[k].label,
            }))}
          />
        </Control>
        <Control label="Cost">
          <Seg
            value={cost}
            onChange={setCost}
            options={[0, 5, 10].map((v) => ({ value: v, label: `${v} bps` }))}
          />
        </Control>
        <Toggle checked={neutral} onChange={setNeutral} label="Rank within sector" />
        <Toggle checked={beta} onChange={setBeta} label="Match leg betas" />
        <span className="text-mute num ml-auto text-xs" role="status">
          {q.isFetching
            ? "Running a new search…"
            : `${d.backtests.toLocaleString()} backtests in ${d.engine_seconds.toFixed(1)}s`}
        </span>
      </div>

      <div className={clsx("space-y-5 transition-opacity", q.isFetching && "opacity-50")}>
        <Card
          title="The more you try, the better your best result looks"
          right={
            <>
              <Key color="var(--accent)">Real market</Key>
              <Key color="var(--placebo)" band>
                Placebo markets, middle 90%
              </Key>
            </>
          }
        >
          <SearchCurve d={d} />
          <p className="text-ink-2 mt-3 max-w-3xl text-sm leading-relaxed">
            A placebo market keeps every price, cost and rebalance date, and only shuffles which stock gets
            which score. Those scores can't predict anything, yet the best of {d.trials.toLocaleString()}{" "}
            placebo strategies still typically reaches a Sharpe of {num(d.null_best.median)}. A real discovery
            would end above the band.
            {d.params.cost_bps > 0 && " Set the cost to 0 bps to see how much of the edge trading costs eat."}
          </p>
        </Card>

        <Verdicts d={d} />

        <div className="grid gap-5 xl:grid-cols-2">
          <Card
            title="Every strategy in the search"
            right={
              <>
                <Key color="var(--accent)" band>
                  Real
                </Key>
                <Key color="var(--placebo)">Placebo</Key>
              </>
            }
          >
            <Histogram d={d} />
            <p className="text-ink-2 mt-3 text-sm leading-relaxed">
              Share of strategies at each Sharpe ratio.{" "}
              {d.params.cost_bps > 0
                ? "Placebos center just below zero because they pay trading costs and earn nothing back."
                : "With no trading costs, placebos center on zero."}
            </p>
          </Card>
          <Card title="Does the past winner keep winning?">
            <Decay d={d} />
            <p className="text-ink-2 mt-3 text-sm leading-relaxed">
              Each dot splits the history in half, picks the winner on one half and scores it on the other.
              Winners average {num(d.cscv.mean_is)} where they were picked and {num(d.cscv.mean_oos)} where
              they weren't. In {share(d.tests.pbo)} of {d.tests.pbo_splits.toLocaleString()} splits the winner
              finished in the bottom half.
            </p>
          </Card>
        </div>

        <TopTable d={d} />
      </div>
    </div>
  );
}

function Control({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="text-ink-2 flex items-center gap-2 text-xs">
      {label}
      {children}
    </div>
  );
}

function Headline({ d }: { d: StudyResult }) {
  const p = d.tests.placebo_p;
  const beatsLuck = p < 0.05;
  return (
    <div className="grid gap-6 pt-2 xl:grid-cols-[1.25fr_1fr] xl:items-end">
      <div>
        <h1 className="text-ink text-[30px] leading-[1.15] font-semibold tracking-tight text-balance">
          The best of {d.trials.toLocaleString()} trading strategies{" "}
          {beatsLuck ? "beats what luck would produce." : "can’t be told apart from luck."}
        </h1>
        <p className="text-ink-2 mt-3 max-w-2xl text-[15px] leading-relaxed">
          Tested alone, the best one looks real: a Sharpe of {num(d.best.sharpe)} over {d.years.toFixed(0)}{" "}
          years, p = {num(d.best.p_naive, 3)}. But it was picked from {d.trials.toLocaleString()}, and{" "}
          {share(p)} of identical searches on scrambled data find something at least as good.
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat
          label="Best Sharpe found"
          value={num(d.best.sharpe)}
          note={`± ${num(1.96 * d.best.se)} (95% interval)`}
        />
        <Stat
          label="Needed to beat luck"
          value={num(d.null_best.q95)}
          note="95th percentile of placebo winners"
        />
        <Stat
          label="Smallest detectable edge"
          value={num(d.detectable)}
          note="True Sharpe found 80% of the time"
        />
      </div>
    </div>
  );
}

function SearchCurve({ d }: { d: StudyResult }) {
  const rows = d.curve.map((c) => ({ ...c, band: [c.lo, c.hi] as [number, number] }));
  const y = niceTicks(
    Math.min(...rows.map((r) => r.lo)),
    Math.max(...rows.map((r) => Math.max(r.hi, r.real))),
  );
  const ticks = [1, 3, 10, 30, 100, 300, 1000].filter((t) => t <= d.trials);
  return (
    <div className="h-80">
      <ResponsiveContainer>
        <ComposedChart data={rows} margin={{ left: 0, right: 12, top: 8, bottom: 18 }}>
          <CartesianGrid stroke={gridStroke} vertical={false} />
          <XAxis
            dataKey="n"
            type="number"
            scale="log"
            domain={[1, "dataMax"]}
            ticks={ticks}
            tick={axisTick}
            tickFormatter={(v: number) => v.toLocaleString()}
            label={{
              value: "Strategies tried (log scale)",
              position: "insideBottom",
              offset: -12,
              fill: "var(--mute)",
              fontSize: 12,
            }}
          />
          <YAxis
            tick={axisTick}
            width={44}
            domain={[y[0], y[y.length - 1]]}
            ticks={y}
            tickFormatter={(v: number) => v.toFixed(1)}
          />
          <ReferenceLine y={0} stroke="var(--line-2)" />
          <Tooltip
            {...tooltipStyle}
            labelFormatter={(n) => `Best of ${Number(n).toLocaleString()}`}
            formatter={(v) =>
              Array.isArray(v)
                ? `${Number(v[0]).toFixed(2)} to ${Number(v[1]).toFixed(2)}`
                : Number(v).toFixed(2)
            }
          />
          <Area
            dataKey="band"
            name="Placebo, middle 90%"
            stroke="none"
            fill="var(--placebo)"
            fillOpacity={0.25}
            isAnimationActive={false}
            activeDot={false}
          />
          <Line
            dataKey="mid"
            name="Placebo, median"
            stroke="var(--placebo)"
            strokeWidth={1.5}
            dot={false}
            isAnimationActive={false}
          />
          <Line
            dataKey="real"
            name="Real market"
            stroke="var(--accent)"
            strokeWidth={2.5}
            dot={false}
            isAnimationActive={false}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

function Verdicts({ d }: { d: StudyResult }) {
  const t = d.tests;
  const rows: { name: string; asks: string; value: string; pass: boolean; reads: string }[] = [
    {
      name: "Single-strategy test",
      asks: "Is the winner's Sharpe above zero, ignoring that it was picked?",
      value: `p = ${num(d.best.p_naive, 3)}`,
      pass: d.best.p_naive < 0.05,
      reads: "What most backtests report. It forgets the search.",
    },
    {
      name: "Placebo search",
      asks: "How often does the same search on shuffled scores do as well?",
      value: `p = ${num(t.placebo_p, 3)}`,
      pass: t.placebo_p < 0.05,
      reads: `${d.params.placebos} full searches, each on its own shuffled market.`,
    },
    {
      name: "Hansen's SPA",
      asks: "Does any strategy beat zero, allowing for how many were tried?",
      value: `p = ${num(t.spa_p, 3)}`,
      pass: t.spa_p < 0.05,
      reads: `Resamples blocks of days. White's Reality Check gives ${num(t.reality_check_p, 2)}.`,
    },
    {
      name: "Deflated Sharpe",
      asks: "Is it above the best you'd expect from that many tries?",
      value: `${pct(t.dsr_all.probability, 0, false)} to ${pct(t.dsr_eff.probability, 0, false)}`,
      pass: t.dsr_all.probability > 0.95,
      reads: `Depends on the trial count: ${d.trials.toLocaleString()} tried, but only about ${num(t.n_eff, 1)} independent.`,
    },
    {
      name: "Overfitting probability",
      asks: "How often does the in-sample winner end up below average?",
      value: pct(t.pbo, 0, false),
      pass: t.pbo < 0.1,
      reads: "50% means picking the winner tells you nothing.",
    },
  ];
  return (
    <Card title="Five ways to ask if it's real" pad={false}>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[760px] text-sm">
          <tbody>
            {rows.map((r) => (
              <tr key={r.name} className="border-line border-t align-top">
                <td className="text-ink w-48 px-4 py-3 font-medium">{r.name}</td>
                <td className="text-ink-2 py-3 pr-4">
                  {r.asks}
                  <div className="text-mute mt-0.5 text-[13px]">{r.reads}</div>
                </td>
                <td className="num text-ink py-3 pr-4 text-right whitespace-nowrap">{r.value}</td>
                <td className="w-40 px-4 py-3 text-right whitespace-nowrap">
                  <span className={clsx("text-[13px] font-medium", r.pass ? "text-up" : "text-down")}>
                    {r.pass ? "✓ Looks real" : "✕ Could be luck"}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function Histogram({ d }: { d: StudyResult }) {
  const e = d.histogram.edges;
  const xt = niceTicks(e[0], e[e.length - 1]);
  const rows = d.histogram.real.map((r, i) => ({
    x: (e[i] + e[i + 1]) / 2,
    real: r * 100,
    placebo: d.histogram.placebo[i] * 100,
  }));
  return (
    <div className="h-64">
      <ResponsiveContainer>
        <ComposedChart data={rows} margin={{ left: 0, right: 16, top: 8 }} barCategoryGap={1}>
          <CartesianGrid stroke={gridStroke} vertical={false} />
          <XAxis
            dataKey="x"
            type="number"
            domain={[xt[0], xt[xt.length - 1]]}
            ticks={xt}
            tick={axisTick}
            tickFormatter={(v: number) => v.toFixed(1)}
          />
          <YAxis tick={axisTick} width={40} tickFormatter={(v: number) => `${v}%`} />
          <Tooltip
            {...tooltipStyle}
            labelFormatter={(x) => `Sharpe ${Number(x).toFixed(2)}`}
            formatter={(v) => `${Number(v).toFixed(1)}%`}
          />
          <Bar dataKey="real" name="Real" fill="var(--accent)" fillOpacity={0.3} isAnimationActive={false} />
          <Line
            dataKey="placebo"
            name="Placebo"
            type="step"
            stroke="var(--placebo)"
            strokeWidth={2}
            dot={false}
            isAnimationActive={false}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

function Decay({ d }: { d: StudyResult }) {
  const pts = d.cscv.points.map(([x, y]) => ({ x, y }));
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const xt = niceTicks(Math.min(...xs), Math.max(...xs), 5);
  const yt = niceTicks(Math.min(...ys), Math.max(...ys), 5);
  const axis = (value: string, side: "insideBottom" | "insideLeft") => ({
    value,
    position: side,
    offset: side === "insideBottom" ? -10 : 12,
    angle: side === "insideLeft" ? -90 : 0,
    fill: "var(--mute)",
    fontSize: 12,
    style: { textAnchor: "middle" as const },
  });
  return (
    <div className="h-64">
      <ResponsiveContainer>
        <ScatterChart margin={{ left: 0, right: 16, top: 8, bottom: 14 }}>
          <CartesianGrid stroke={gridStroke} vertical={false} />
          <XAxis
            type="number"
            dataKey="x"
            name="Picked on"
            domain={[xt[0], xt[xt.length - 1]]}
            ticks={xt}
            tick={axisTick}
            tickFormatter={(v: number) => v.toFixed(1)}
            label={axis("Winner's Sharpe where it was picked", "insideBottom")}
          />
          <YAxis
            type="number"
            dataKey="y"
            name="Other half"
            domain={[yt[0], yt[yt.length - 1]]}
            ticks={yt}
            tick={axisTick}
            width={52}
            tickFormatter={(v: number) => v.toFixed(1)}
            label={axis("On the other half", "insideLeft")}
          />
          <ReferenceLine y={0} stroke="var(--line-2)" />
          <Tooltip {...tooltipStyle} formatter={(v) => Number(v).toFixed(2)} />
          <Scatter
            data={pts}
            fill="var(--accent)"
            fillOpacity={0.45}
            shape={(p: { cx?: number; cy?: number }) => (
              <circle cx={p.cx} cy={p.cy} r={3} fill="var(--accent)" fillOpacity={0.45} />
            )}
            isAnimationActive={false}
          />
        </ScatterChart>
      </ResponsiveContainer>
    </div>
  );
}

function TopTable({ d }: { d: StudyResult }) {
  const nav = useNavigate();
  const { setWeights, setQuantile, setSectorNeutral } = useSettings();
  const open = (s: StrategySpec) => {
    const zero = Object.fromEntries(Object.keys(DEFAULT_WEIGHTS).map((k) => [k, 0]));
    setWeights({ ...zero, ...Object.fromEntries(s.factors.map((f) => [f, 1])) });
    setQuantile(s.quantile);
    setSectorNeutral(d.params.sector_neutral);
    nav(`/backtest?rebalance=${s.rebalance_days}`);
  };
  return (
    <Card
      title="Top of the leaderboard"
      right={<span className="text-mute text-xs">Pick one to open its full backtest</span>}
      pad={false}
    >
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[560px] text-sm">
          <thead className="text-mute text-xs">
            <tr>
              <th className="px-4 py-1.5 text-left font-normal">Factors, equal weight</th>
              <th className="text-left font-normal">Rebalance</th>
              <th className="text-right font-normal">Each leg</th>
              <th className="px-4 text-right font-normal">Sharpe</th>
            </tr>
          </thead>
          <tbody>
            {d.top.slice(0, 8).map((s, i) => (
              <tr key={i} className="border-line hover:bg-panel-2 border-t">
                <td className="px-4 py-2">
                  <button
                    type="button"
                    onClick={() => open(s)}
                    className="text-accent-ink text-left hover:underline"
                  >
                    {describe(s)}
                  </button>
                </td>
                <td className="text-ink-2">{cadence(s.rebalance_days)}</td>
                <td className="num text-ink-2 text-right">{pct(s.quantile, 0, false)}</td>
                <td className="num text-ink px-4 text-right">{num(s.sharpe)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-mute border-line border-t px-4 py-3 text-[13px]">
        {d.start} to {d.end}, stocks that were in the S&P 500 on each date.{" "}
        <Link to="/methods" className="text-accent-ink hover:underline">
          How the tests work
        </Link>
      </p>
    </Card>
  );
}

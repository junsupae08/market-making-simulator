import { useQuery } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { api, type Mover } from "../api";
import Treemap, { Legend as HeatLegend } from "../components/Treemap";
import { axisTick, Card, Chg, ErrorBox, gridStroke, Seg, Spinner, tooltipStyle } from "../components/ui";
import { useScored } from "../lib/hooks";
import { num, pct, retColor, signed, usd } from "../lib/format";
import type { Scored } from "../lib/scoring";

type Metric = "chg_1d" | "chg_5d" | "chg_1m" | "chg_ytd" | "score";

export default function Overview() {
  const q = useQuery({ queryKey: ["overview"], queryFn: api.overview });
  const { scored } = useScored();
  const [metric, setMetric] = useState<Metric>("chg_1d");
  const scoreMap = useMemo(() => new Map(scored.map((r) => [r.ticker, r.score])), [scored]);

  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  const d = q.data!;
  const b = d.breadth;
  const ranked = scored.filter((r) => r.rank !== null).sort((x, y) => x.rank! - y.rank!);

  return (
    <div className="space-y-4">
      <div className="border-line flex flex-wrap items-baseline gap-x-8 gap-y-2 border-b pb-3">
        <h1 className="text-lg font-medium">S&P 500</h1>
        <Fig label="SPY">
          {usd(d.spy.price)} <Chg v={d.spy.chg_1d} />
        </Fig>
        <Fig label="YTD">
          <Chg v={d.spy.chg_ytd} d={1} />
        </Fig>
        <Fig label="adv / dec">
          <span className="text-up">{b.advancers}</span> / <span className="text-down">{b.decliners}</span>
        </Fig>
        <Fig label="> 50d">{pct(b.above_50, 0, false)}</Fig>
        <Fig label="> 200d">{pct(b.above_200, 0, false)}</Fig>
        <Fig label="52w hi / lo">
          {b.new_highs} / {b.new_lows}
        </Fig>
        <Fig label="median stock">
          <Chg v={b.median_chg} />
        </Fig>
        <span className="num text-mute ml-auto text-xs">{d.as_of}</span>
      </div>

      <Card
        title="Heatmap"
        right={
          <>
            <HeatLegend metric={metric} />
            <Seg<Metric>
              value={metric}
              onChange={setMetric}
              options={[
                { value: "chg_1d", label: "1d" },
                { value: "chg_5d", label: "1w" },
                { value: "chg_1m", label: "1m" },
                { value: "chg_ytd", label: "ytd" },
                { value: "score", label: "score" },
              ]}
            />
          </>
        }
        pad={false}
      >
        <div className="p-1">
          <Treemap tiles={d.tiles} metric={metric} scores={scoreMap} />
        </div>
      </Card>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card title="Sectors" className="xl:col-span-2" pad={false}>
          <table className="w-full text-[13px]">
            <thead>
              <tr className="text-mute text-xs">
                <th className="px-3 py-1.5 text-left font-normal">Sector</th>
                <th className="px-2 text-right font-normal">n</th>
                {["1d", "1w", "1m", "ytd"].map((h) => (
                  <th key={h} className="px-2 text-right font-normal">
                    {h}
                  </th>
                ))}
                <th className="px-3 text-right font-normal">&gt; 200d</th>
              </tr>
            </thead>
            <tbody>
              {d.sectors.map((s) => (
                <tr key={s.sector} className="border-line border-t">
                  <td className="text-ink-2 px-3 py-1">{s.sector}</td>
                  <td className="num text-mute px-2 text-right">{s.count}</td>
                  {(
                    [
                      ["chg_1d", 0.02],
                      ["chg_5d", 0.04],
                      ["chg_1m", 0.08],
                      ["chg_ytd", 0.3],
                    ] as const
                  ).map(([k, cap]) => (
                    <td key={k} className="px-0.5 py-0.5 text-right">
                      <span
                        className="num inline-block w-16 px-1.5 py-0.5 text-right text-[12px] text-[#f2f2ef]"
                        style={{ background: retColor(s[k], cap) }}
                      >
                        {pct(s[k], 1)}
                      </span>
                    </td>
                  ))}
                  <td className="num text-ink-2 px-3 text-right">{pct(s.breadth_200, 0, false)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>

        <Card
          title="Current signals"
          right={
            <Link to="/screener" className="text-mute hover:text-ink text-xs">
              all →
            </Link>
          }
          pad={false}
        >
          <div className="divide-line grid grid-cols-2 divide-x">
            <SignalList rows={ranked.slice(0, 12)} />
            <SignalList rows={ranked.slice(-12).reverse()} />
          </div>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <MoverCard title="Gainers" rows={d.gainers} />
        <MoverCard title="Losers" rows={d.losers} />
        <MoverCard title="Volume vs 20d avg" rows={d.unusual_volume} showVol />
      </div>

      <Card title="Breadth, 1y">
        <div className="h-64">
          <ResponsiveContainer>
            <ComposedChart
              data={d.breadth_history.map(([t, b200, ew, spy]) => ({
                t,
                b200: b200 === null ? null : b200 * 100,
                ew,
                spy,
              }))}
              margin={{ left: 0, right: 0, top: 5 }}
            >
              <CartesianGrid stroke={gridStroke} vertical={false} />
              <XAxis
                dataKey="t"
                tick={axisTick}
                minTickGap={60}
                tickFormatter={(t: string) => t.slice(0, 7)}
              />
              <YAxis
                yAxisId="l"
                domain={[0, 100]}
                tick={axisTick}
                tickFormatter={(v: number) => `${v}%`}
                width={40}
              />
              <YAxis
                yAxisId="r"
                orientation="right"
                domain={["auto", "auto"]}
                tick={axisTick}
                tickFormatter={(v: number) => num(v, 2)}
                width={40}
              />
              <Tooltip
                {...tooltipStyle}
                formatter={(v, n) => (n === "% above 200d" ? `${Number(v).toFixed(1)}%` : num(Number(v), 3))}
              />
              <Legend verticalAlign="top" height={24} iconType="plainline" wrapperStyle={{ fontSize: 11 }} />
              <Area
                yAxisId="l"
                dataKey="b200"
                name="% above 200d"
                stroke="#707276"
                fill="#707276"
                fillOpacity={0.12}
                strokeWidth={1}
                dot={false}
                isAnimationActive={false}
              />
              <Line
                yAxisId="r"
                dataKey="spy"
                name="SPY"
                stroke="#e4e4e1"
                strokeWidth={1.25}
                dot={false}
                isAnimationActive={false}
              />
              <Line
                yAxisId="r"
                dataKey="ew"
                name="equal-weight"
                stroke="#d6a656"
                strokeWidth={1.25}
                dot={false}
                isAnimationActive={false}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </Card>
    </div>
  );
}

function Fig({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="text-[13px]">
      <span className="text-mute mr-1.5 text-xs">{label}</span>
      <span className="num">{children}</span>
    </span>
  );
}

function SignalList({ rows }: { rows: Scored[] }) {
  return (
    <div className="py-1">
      {rows.map((r) => (
        <Link
          key={r.ticker}
          to={`/stock/${r.ticker}`}
          className="hover:bg-panel-2 flex items-center justify-between px-3 py-[3px] text-[13px]"
        >
          <span className="num">{r.ticker}</span>
          <span className={`num text-xs ${(r.score ?? 0) >= 0 ? "text-up" : "text-down"}`}>
            {signed(r.score, 2)}
          </span>
        </Link>
      ))}
    </div>
  );
}

function MoverCard({ title, rows, showVol }: { title: string; rows: Mover[]; showVol?: boolean }) {
  return (
    <Card title={title} pad={false}>
      {rows.map((r) => (
        <Link
          to={`/stock/${r.ticker}`}
          key={r.ticker}
          className="border-line hover:bg-panel-2 flex items-center gap-3 border-b px-3 py-1 text-[13px] last:border-b-0"
        >
          <span className="num w-12">{r.ticker}</span>
          <span className="text-mute flex-1 truncate text-xs">{r.name}</span>
          {showVol && <span className="num text-ink-2 w-12 text-right text-xs">{num(r.rel_volume, 1)}x</span>}
          <span className="num text-ink-2 w-16 text-right text-xs">{usd(r.price)}</span>
          <Chg v={r.chg_1d} className="w-14 text-right text-xs" />
        </Link>
      ))}
    </Card>
  );
}

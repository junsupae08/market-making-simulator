import { useQuery } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api, type Mover } from "../api";
import Treemap, { Legend as HeatLegend } from "../components/Treemap";
import { axisTick, Card, Chg, ErrorBox, gridStroke, Key, Seg, Spinner, tooltipStyle } from "../components/ui";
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
        <h1 className="text-[26px] font-semibold tracking-tight">S&P 500 today</h1>
        <Fig label="SPY">
          {usd(d.spy.price)} <Chg v={d.spy.chg_1d} />
        </Fig>
        <Fig label="YTD">
          <Chg v={d.spy.chg_ytd} d={1} />
        </Fig>
        <Fig label="up / down">
          <span className="text-up">{b.advancers}</span> / <span className="text-down">{b.decliners}</span>
        </Fig>
        <Fig label="Above 50-day avg">{pct(b.above_50, 0, false)}</Fig>
        <Fig label="Above 200-day avg">{pct(b.above_200, 0, false)}</Fig>
        <Fig label="52-week highs / lows">
          {b.new_highs} / {b.new_lows}
        </Fig>
        <Fig label="Median stock">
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
                        className="num inline-block w-16 px-1.5 py-0.5 text-right text-[12px] text-white"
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
            <Link to="/signals" className="text-mute hover:text-ink text-xs">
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

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Stocks above their 200-day average, 1y">
          <History
            data={d.breadth_history.map(([t, v]) => ({ t, a: v === null ? null : v * 100 }))}
            series={[["a", "% above", "var(--accent)"]]}
            unit="%"
          />
        </Card>
        <Card
          title="Average stock against the index, 1y"
          right={
            <>
              <Key color="var(--accent)">Equal weight</Key>
              <Key color="var(--series-2)">SPY</Key>
            </>
          }
        >
          <History
            data={d.breadth_history.map(([t, , ew, spy]) => ({
              t,
              a: ew === null ? null : (ew - 1) * 100,
              b: spy === null ? null : (spy - 1) * 100,
            }))}
            series={[
              ["a", "Equal weight", "var(--accent)"],
              ["b", "SPY", "var(--series-2)"],
            ]}
            unit="%"
          />
        </Card>
      </div>
    </div>
  );
}

function History({
  data,
  series,
  unit,
}: {
  data: { t: string; a: number | null; b?: number | null }[];
  series: ["a" | "b", string, string][];
  unit: string;
}) {
  return (
    <div className="h-56">
      <ResponsiveContainer>
        <LineChart data={data} margin={{ left: 0, right: 8, top: 8 }}>
          <CartesianGrid stroke={gridStroke} vertical={false} />
          <XAxis dataKey="t" tick={axisTick} minTickGap={60} tickFormatter={(t: string) => t.slice(0, 7)} />
          <YAxis tick={axisTick} width={44} tickFormatter={(v: number) => `${v}${unit}`} />
          <Tooltip {...tooltipStyle} formatter={(v) => `${Number(v).toFixed(1)}${unit}`} />
          {series.map(([k, name, color]) => (
            <Line
              key={k}
              dataKey={k}
              name={name}
              stroke={color}
              strokeWidth={2}
              dot={false}
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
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

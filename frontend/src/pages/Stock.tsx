import clsx from "clsx";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { api } from "../api";
import PriceChart, { IntradayChart, type Overlays } from "../components/PriceChart";
import {
  axisTick,
  Card,
  Chg,
  ErrorBox,
  gridStroke,
  Seg,
  SignalBadge,
  Spinner,
  Toggle,
  tooltipStyle,
  ZBar,
} from "../components/ui";
import { useFactors, useScored } from "../lib/hooks";
import { big, isNum, num, pct, signed, usd } from "../lib/format";
import { compositeScore } from "../lib/scoring";
import { useSettings } from "../lib/settings";

const OVERLAYS: [keyof Overlays, string, string][] = [
  ["sma20", "sma20", "#d6a656"],
  ["sma50", "sma50", "#7fa7d9"],
  ["sma200", "sma200", "#b48ad6"],
  ["bb", "bollinger", "#707276"],
  ["volume", "volume", "#707276"],
  ["rsi", "rsi", "#7fa7d9"],
  ["macd", "macd", "#d6a656"],
];

export default function Stock() {
  const { ticker = "" } = useParams();
  const sym = ticker.toUpperCase();
  const [range, setRange] = useState("1y");
  const [mode, setMode] = useState<"daily" | "intraday">("daily");
  const [ov, setOv] = useState<Overlays>({
    sma20: false,
    sma50: true,
    sma200: true,
    bb: false,
    volume: true,
    rsi: true,
    macd: false,
  });
  const q = useQuery({
    queryKey: ["stock", sym, range],
    queryFn: () => api.stock(sym, range),
    placeholderData: (prev) => (prev?.ticker === sym ? prev : undefined),
  });
  const intra = useQuery({
    queryKey: ["stock", sym, "intraday"],
    queryFn: () => api.intraday(sym),
    enabled: mode === "intraday",
    refetchInterval: 60_000,
  });
  const { scored } = useScored();
  const factors = useFactors().data?.factors ?? [];
  const { weights, sectorNeutral } = useSettings();
  const me = useMemo(() => scored.find((r) => r.ticker === sym), [scored, sym]);

  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;

  const d = q.data!;
  const i = d.info;
  const f = d.fundamentals;
  const z = sectorNeutral ? d.zn : d.z;
  const totalW =
    factors.reduce((a, fa) => a + (weights[fa.key] && isNum(z[fa.key]) ? Math.abs(weights[fa.key]) : 0), 0) ||
    1;
  const prevClose = d.bars.length > 1 ? d.bars[d.bars.length - 2].c : null;
  const upside = isNum(f.target_price) && isNum(i.price) ? (f.target_price as number) / i.price - 1 : null;
  const nRanked = scored.filter((r) => r.rank).length;

  const stats: [string, React.ReactNode][] = [
    ["Market cap", big(i.market_cap)],
    ["P/E", num(i.pe, 1)],
    ["Fwd P/E", num(i.forward_pe, 1)],
    ["P/B", num(f.pb as number, 1)],
    ["ROE", pct(f.roe as number, 1, false)],
    ["Net margin", pct(f.profit_margin as number, 1, false)],
    ["Rev growth", pct(f.revenue_growth as number, 1)],
    ["Div yield", isNum(i.dividend_yield) ? `${i.dividend_yield.toFixed(2)}%` : "—"],
    ["Beta 1y", num(d.risk.beta_1y, 2)],
    ["Vol 1y", pct(d.risk.vol_1y, 1, false)],
    ["Max DD 1y", pct(d.risk.max_dd_1y, 1)],
    ["RSI 14", num(i.rsi, 1)],
    ["Off 52w high", pct(i.pct_from_high, 1)],
    ["Short % float", pct(f.short_pct_float as number, 1, false)],
    [
      "Target",
      isNum(f.target_price) ? (
        <>
          {usd(f.target_price as number)} <Chg v={upside} d={0} />
        </>
      ) : (
        "—"
      ),
    ],
    ["Rel volume", isNum(i.rel_volume) ? `${i.rel_volume.toFixed(2)}x` : "—"],
  ];

  return (
    <div className="space-y-4">
      <div className="border-line flex flex-wrap items-end justify-between gap-4 border-b pb-3">
        <div>
          <div className="flex items-baseline gap-3">
            <h1 className="num text-2xl font-medium">{d.ticker}</h1>
            <span className="text-ink-2 text-sm">{i.name}</span>
            {me && <SignalBadge s={me.signal} />}
          </div>
          <div className="text-mute mt-0.5 text-xs">
            {i.sector} · {i.industry}
          </div>
        </div>
        <div className="num flex items-baseline gap-6 text-[13px]">
          {(
            [
              ["1w", i.chg_5d],
              ["1m", i.chg_1m],
              ["3m", i.chg_3m],
              ["ytd", i.chg_ytd],
              ["1y", i.chg_1y],
            ] as const
          ).map(([l, v]) => (
            <span key={l}>
              <span className="text-mute mr-1 text-xs">{l}</span>
              <Chg v={v} d={1} />
            </span>
          ))}
          <span className="text-2xl">{usd(i.price)}</span>
          <Chg v={i.chg_1d} className="text-sm" />
        </div>
      </div>

      <div className="grid gap-4 xl:grid-cols-[1fr_340px]">
        <Card
          title={
            <Seg
              value={mode}
              onChange={setMode}
              options={[
                { value: "daily", label: "daily" },
                { value: "intraday", label: "5m" },
              ]}
            />
          }
          right={
            mode === "daily" && (
              <Seg
                value={range}
                onChange={setRange}
                options={["6m", "1y", "2y", "5y", "max"].map((r) => ({ value: r, label: r }))}
              />
            )
          }
          pad={false}
        >
          {mode === "daily" ? (
            <>
              <div className="border-line flex flex-wrap gap-4 border-b px-3 py-1.5">
                {OVERLAYS.map(([k, label, color]) => (
                  <Toggle
                    key={k}
                    checked={ov[k]}
                    onChange={(b) => setOv({ ...ov, [k]: b })}
                    label={<span style={{ color: ov[k] ? color : undefined }}>{label}</span>}
                  />
                ))}
              </div>
              <PriceChart d={d} ov={ov} />
            </>
          ) : intra.isLoading ? (
            <Spinner />
          ) : intra.error ? (
            <ErrorBox error={intra.error} />
          ) : intra.data?.bars.length ? (
            <IntradayChart bars={intra.data.bars} prevClose={prevClose} height={560} />
          ) : (
            <div className="text-mute py-20 text-center text-sm">No intraday data.</div>
          )}
        </Card>

        <Card
          title="Score breakdown"
          right={<span className="text-mute text-xs">{sectorNeutral ? "vs sector" : "vs index"}</span>}
        >
          <table className="w-full text-xs">
            <thead className="text-mute">
              <tr>
                <th className="pb-1.5 text-left font-normal">factor</th>
                <th className="text-right font-normal">pctl</th>
                <th className="text-right font-normal">z</th>
                <th />
                <th className="text-right font-normal">contrib</th>
              </tr>
            </thead>
            <tbody>
              {factors.map((fa) => {
                const w = weights[fa.key] ?? 0;
                const zz = z[fa.key];
                const c = w && isNum(zz) ? (w * zz) / totalW : null;
                return (
                  <tr key={fa.key} title={fa.description} className={clsx(!w && "text-mute")}>
                    <td className="py-1">{fa.name}</td>
                    <td className="num text-mute text-right">
                      {isNum(d.percentiles[fa.key])
                        ? ((d.percentiles[fa.key] as number) * 100).toFixed(0)
                        : ""}
                    </td>
                    <td className="num pl-2 text-right">{signed(zz, 2)}</td>
                    <td className="pl-3">
                      <ZBar z={zz} width={60} />
                    </td>
                    <td className={clsx("num text-right", c && (c > 0 ? "text-up" : "text-down"))}>
                      {c === null ? "" : signed(c, 2)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="border-line border-t">
                <td className="text-ink-2 pt-2" colSpan={4}>
                  Composite
                  {me?.rank && (
                    <span className="num text-mute ml-2">
                      #{me.rank}/{nRanked}
                    </span>
                  )}
                </td>
                <td className="num pt-2 text-right text-sm">{signed(compositeScore(z, weights), 2)}</td>
              </tr>
            </tfoot>
          </table>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
        <Card title="Composite percentile, 2y">
          <div className="h-52">
            <ResponsiveContainer>
              <LineChart
                data={d.score_history.map(([t, v]) => ({ t, v: v * 100 }))}
                margin={{ left: -20, right: 5 }}
              >
                <CartesianGrid stroke={gridStroke} vertical={false} />
                <XAxis
                  dataKey="t"
                  tick={axisTick}
                  minTickGap={50}
                  tickFormatter={(t: string) => t.slice(0, 7)}
                />
                <YAxis domain={[0, 100]} ticks={[0, 10, 50, 90, 100]} tick={axisTick} />
                <ReferenceLine y={90} stroke="#4fae7d" strokeDasharray="2 3" />
                <ReferenceLine y={10} stroke="#d9605a" strokeDasharray="2 3" />
                <Tooltip {...tooltipStyle} formatter={(v) => Number(v).toFixed(0)} />
                <Line
                  dataKey="v"
                  name="pctl"
                  stroke="#e4e4e1"
                  strokeWidth={1}
                  dot={false}
                  isAnimationActive={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </Card>

        <Card title="vs SPY, 1y">
          <div className="h-52">
            <ResponsiveContainer>
              <LineChart
                data={d.relative.map(([t, a, b]) => ({ t, a: (a - 1) * 100, b: (b - 1) * 100 }))}
                margin={{ left: -20, right: 5 }}
              >
                <CartesianGrid stroke={gridStroke} vertical={false} />
                <XAxis
                  dataKey="t"
                  tick={axisTick}
                  minTickGap={50}
                  tickFormatter={(t: string) => t.slice(0, 7)}
                />
                <YAxis tick={axisTick} tickFormatter={(v: number) => `${v.toFixed(0)}%`} />
                <ReferenceLine y={0} stroke="#30343a" />
                <Tooltip {...tooltipStyle} formatter={(v) => `${Number(v).toFixed(1)}%`} />
                <Line
                  dataKey="a"
                  name={d.ticker}
                  stroke="#d6a656"
                  dot={false}
                  strokeWidth={1.25}
                  isAnimationActive={false}
                />
                <Line
                  dataKey="b"
                  name="SPY"
                  stroke="#707276"
                  dot={false}
                  strokeWidth={1}
                  isAnimationActive={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </Card>

        <Card title="Stats">
          <dl className="grid grid-cols-2 gap-x-6 text-[13px]">
            {stats.map(([k, v]) => (
              <div key={k} className="border-line/70 flex justify-between border-b py-[3px]">
                <dt className="text-mute">{k}</dt>
                <dd className="num">{v}</dd>
              </div>
            ))}
          </dl>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-[1fr_1.4fr]">
        {typeof f.summary === "string" && (
          <Card title="Business">
            <p className="text-ink-2 text-[13px] leading-relaxed">{f.summary}</p>
          </Card>
        )}
        <Card title={i.industry} pad={false}>
          <table className="w-full text-[13px]">
            <thead className="text-mute text-xs">
              <tr>
                <th className="px-3 py-1.5 text-left font-normal">peer</th>
                <th className="text-right font-normal">price</th>
                <th className="text-right font-normal">1d</th>
                <th className="text-right font-normal">1m</th>
                <th className="text-right font-normal">1y</th>
                <th className="text-right font-normal">cap</th>
                <th className="px-3 text-right font-normal">score</th>
              </tr>
            </thead>
            <tbody>
              {d.peers.map((p) => (
                <tr key={p.ticker} className="border-line/70 hover:bg-panel-2 border-t">
                  <td className="px-3 py-1">
                    <Link to={`/stock/${p.ticker}`} className="num hover:text-accent">
                      {p.ticker}
                    </Link>
                    <span className="text-mute ml-2 text-xs">{p.name}</span>
                  </td>
                  <td className="num text-right">{usd(p.price)}</td>
                  <td className="text-right">
                    <Chg v={p.chg_1d} />
                  </td>
                  <td className="text-right">
                    <Chg v={p.chg_1m} d={1} />
                  </td>
                  <td className="text-right">
                    <Chg v={p.chg_1y} d={0} />
                  </td>
                  <td className="num text-ink-2 text-right">{big(p.market_cap)}</td>
                  <td className="num px-3 text-right">
                    {signed(compositeScore(sectorNeutral ? p.zn : p.z, weights), 2)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>
    </div>
  );
}

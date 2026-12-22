import { useQuery } from "@tanstack/react-query";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { api } from "../api";
import {
  axisTick,
  Card,
  ErrorBox,
  gridStroke,
  Key,
  PageHeader,
  Spinner,
  Stat,
  tooltipStyle,
} from "../components/ui";
import { useLiveStatus } from "../lib/hooks";
import { num, pct } from "../lib/format";

export default function Data() {
  const { status } = useLiveStatus();
  const q = useQuery({
    queryKey: ["data"],
    queryFn: api.data,
    enabled: !!status?.research_ready,
    staleTime: Infinity,
  });
  if (q.error) return <ErrorBox error={q.error} />;
  if (!q.data) return <Spinner label="Loading 17 years of prices…" />;
  const d = q.data;
  const mom = d.bias.rows.find((r) => r.name.startsWith("Momentum"))!;
  const first = d.years[0];
  const last = d.years[d.years.length - 1];

  return (
    <div className="space-y-5">
      <PageHeader
        title={`Using today's index list nearly doubles momentum's return, from ${pct(mom.pit.cagr, 0, false)} to ${pct(mom.today.cagr, 0, false)} a year`}
      >
        Most backtests take the current S&P 500 and run it backwards, which quietly removes the companies that
        shrank, failed or were bought. This one rebuilds who was in the index on each date from{" "}
        {(d.events_ok + d.events_bad).toLocaleString()} recorded additions and removals.
      </PageHeader>

      <div className="grid gap-5 xl:grid-cols-[1fr_1fr]">
        <Card title="Same strategies, two stock lists" pad={false}>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full min-w-[480px] text-sm">
              <thead className="text-mute text-xs">
                <tr>
                  <th className="px-4 py-1.5 text-left font-normal">Long only, monthly</th>
                  <th className="text-right font-normal">Members on each date</th>
                  <th className="text-right font-normal">Today's list</th>
                  <th className="px-4 text-right font-normal">Bias per year</th>
                </tr>
              </thead>
              <tbody>
                {d.bias.rows.map((r) => (
                  <tr key={r.name} className="border-line border-t">
                    <td className="text-ink px-4 py-2.5">{r.name}</td>
                    <td className="num text-right">{pct(r.pit.cagr, 1)}</td>
                    <td className="num text-right">{pct(r.today.cagr, 1)}</td>
                    <td className="num text-ink px-4 text-right font-medium">
                      {pct(r.today.cagr - r.pit.cagr, 1)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-ink-2 border-line border-t px-4 py-3 text-sm leading-relaxed">
            Momentum suffers most because it buys recent winners, and stocks that joined the index later are
            mostly there because they had just gone up.
          </p>
        </Card>
        <Card
          title="Growth of $1, equal weight"
          right={
            <>
              <Key color="var(--accent)">Members on each date</Key>
              <Key color="var(--series-2)">Today's list</Key>
              <Key color="var(--placebo)">SPY</Key>
            </>
          }
        >
          <div className="h-72">
            <ResponsiveContainer>
              <LineChart
                data={d.bias.curve.map(([t, pit, today, spy]) => ({ t, pit, today, spy }))}
                margin={{ left: 0, right: 8, top: 8 }}
              >
                <CartesianGrid stroke={gridStroke} vertical={false} />
                <XAxis
                  dataKey="t"
                  tick={axisTick}
                  minTickGap={60}
                  tickFormatter={(t: string) => t.slice(0, 4)}
                />
                <YAxis tick={axisTick} width={40} tickFormatter={(v: number) => `$${v}`} />
                <Tooltip {...tooltipStyle} formatter={(v) => `$${num(Number(v))}`} />
                {(
                  [
                    ["pit", "Members on each date", "var(--accent)"],
                    ["today", "Today's list", "var(--series-2)"],
                    ["spy", "SPY", "var(--placebo)"],
                  ] as const
                ).map(([k, name, color]) => (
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
        </Card>
      </div>

      <h2 className="text-ink pt-2 text-lg font-semibold">What's still missing</h2>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat
          label="Companies in the index since 2010"
          value={d.ever_members}
          note={`${d.still_members} of them are members today`}
        />
        <Stat
          label="Index changes reconciled"
          value={pct(d.events_ok / (d.events_ok + d.events_bad), 1, false)}
          note={`${d.events_bad} of ${d.events_ok + d.events_bad} contradict the rest of the log`}
        />
        <Stat
          label={`Members with prices, ${first.year}`}
          value={pct(first.covered / first.members, 0, false)}
          note={`Rising to ${pct(last.covered / last.members, 0, false)} in ${last.year}`}
        />
        <Stat
          label="Reused tickers blocked"
          value={d.recycled.length}
          note={`${d.recycled.join(", ")}: prices that belong to a different company`}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-[1fr_1fr]">
        <Card
          title="Index members with usable prices"
          right={
            <>
              <Key color="var(--accent)" band>
                Have prices
              </Key>
              <Key color="var(--placebo)" band>
                Missing
              </Key>
            </>
          }
        >
          <div className="h-64">
            <ResponsiveContainer>
              <BarChart
                data={d.years.map((y) => ({ year: y.year, have: y.covered, gap: y.members - y.covered }))}
                margin={{ left: 0, right: 8, top: 8 }}
              >
                <CartesianGrid stroke={gridStroke} vertical={false} />
                <XAxis dataKey="year" tick={axisTick} />
                <YAxis tick={axisTick} width={40} />
                <Tooltip
                  {...tooltipStyle}
                  formatter={(v) => Number(v).toFixed(0)}
                  cursor={{ fill: "var(--panel-2)" }}
                />
                <Bar
                  dataKey="have"
                  name="Have prices"
                  stackId="a"
                  fill="var(--accent)"
                  stroke="var(--panel)"
                  maxBarSize={24}
                  isAnimationActive={false}
                />
                <Bar
                  dataKey="gap"
                  name="Missing"
                  stackId="a"
                  fill="var(--placebo)"
                  fillOpacity={0.4}
                  stroke="var(--panel)"
                  radius={[4, 4, 0, 0]}
                  maxBarSize={24}
                  isAnimationActive={false}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card title="The gap that's left">
          <div className="text-ink-2 space-y-3 text-sm leading-relaxed">
            <p>
              Yahoo deletes most companies once they stop trading, so {d.missing.length} former members have
              no usable history here. The panel removes much of the survivorship bias, not all of it, and the
              early years are the weakest.
            </p>
            <p>
              The direction of what remains isn't obvious. Failures like SVB are missing, which flatters
              returns. So are many more companies that were bought out, usually at a premium, which does the
              opposite.
            </p>
            <p>
              A paid source such as CRSP would close the gap, including the final return of delisted stocks.
              In this data a delisted holding is frozen at its last price until the next rebalance.
            </p>
          </div>
          <details className="mt-4 text-sm">
            <summary className="text-accent-ink cursor-pointer">
              Show the {d.missing.length} missing companies and {d.events_bad} unresolved events
            </summary>
            <p className="num text-ink-2 mt-2 text-xs leading-relaxed">{d.missing.join(" ")}</p>
            <ul className="num text-ink-2 mt-2 text-xs leading-relaxed">
              {d.unreconciled.map((u, i) => (
                <li key={i}>
                  {u.date} {u.ticker} {u.event}
                </li>
              ))}
            </ul>
          </details>
        </Card>
      </div>
    </div>
  );
}

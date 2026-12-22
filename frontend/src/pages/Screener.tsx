import clsx from "clsx";
import { useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Bar, BarChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { FactorMeta } from "../api";
import WeightPanel from "../components/WeightPanel";
import {
  axisTick,
  Card,
  Chg,
  ErrorBox,
  PageHeader,
  Seg,
  SignalBadge,
  Spinner,
  tooltipStyle,
} from "../components/ui";
import { useFactors, useScored } from "../lib/hooks";
import { big, isNum, pct, SECTOR_SHORT, signed, usd, zColor } from "../lib/format";
import type { Scored, Signal } from "../lib/scoring";
import { useSettings } from "../lib/settings";

const SHORT_LABEL: Record<string, string> = {
  mom_12_1: "mom12",
  mom_6_1: "mom6",
  high_52w: "52wh",
  trend: "trend",
  reversal_1m: "rev1m",
  rsi: "rsi",
  low_vol: "lovol",
  low_beta: "lobeta",
  value: "value",
  quality: "qual",
};

type SortKey = "rank" | "ticker" | "price" | "chg_1d" | "chg_1m" | "chg_1y" | "market_cap" | `f:${string}`;

type Sort = { key: SortKey; dir: 1 | -1 };

export default function Screener() {
  const { scored, isLoading, error, data } = useScored();
  const factors = useFactors().data?.factors ?? [];
  const { quantile, setQuantile, sectorNeutral } = useSettings();
  const [view, setView] = useState<"table" | "book">("table");
  const [search, setSearch] = useState("");
  const [sector, setSector] = useState("All");
  const [sig, setSig] = useState<"ALL" | Signal>("ALL");
  const [sort, setSort] = useState<Sort>({ key: "rank", dir: 1 });

  const sectors = useMemo(() => ["All", ...new Set(scored.map((r) => r.sector))].sort(), [scored]);

  const rows = useMemo(() => {
    const s = search.trim().toUpperCase();
    const get = (r: Scored) =>
      sort.key.startsWith("f:")
        ? (sectorNeutral ? r.zn : r.z)[sort.key.slice(2)]
        : (r[sort.key as keyof Scored] as number | string | null);
    return scored
      .filter(
        (r) =>
          (sector === "All" || r.sector === sector) &&
          (sig === "ALL" || r.signal === sig) &&
          (!s || r.ticker.includes(s) || r.name.toUpperCase().includes(s)),
      )
      .sort((a, b) => {
        const va = get(a);
        const vb = get(b);
        if (va == null) return 1;
        if (vb == null) return -1;
        if (typeof va === "string") return va.localeCompare(vb as string) * sort.dir;
        return (va - (vb as number)) * sort.dir;
      });
  }, [scored, search, sector, sig, sort, sectorNeutral]);

  if (isLoading) return <Spinner />;
  if (error) return <ErrorBox error={error} />;

  const exportCsv = () => {
    const keys = factors.map((f) => f.key);
    const header = [
      "rank",
      "ticker",
      "name",
      "sector",
      "price",
      "chg_1d",
      "chg_1m",
      "chg_1y",
      "market_cap",
      "score",
      "signal",
      ...keys,
    ];
    const lines = rows.map((r) => {
      const z = sectorNeutral ? r.zn : r.z;
      return [
        r.rank,
        r.ticker,
        `"${r.name}"`,
        `"${r.sector}"`,
        r.price,
        r.chg_1d,
        r.chg_1m,
        r.chg_1y,
        r.market_cap,
        r.score,
        r.signal,
        ...keys.map((k) => z[k]),
      ].join(",");
    });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([[header.join(","), ...lines].join("\n")], { type: "text/csv" }));
    a.download = `signals_${data?.as_of}.csv`;
    a.click();
  };

  return (
    <div className="space-y-4">
      <PageHeader title="Signals">
        Today's ranking of the S&P 500 under your weights. A description of where stocks stand on each factor,
        not a prediction: the{" "}
        <Link to="/" className="text-accent-ink hover:underline">
          luck test
        </Link>{" "}
        explains why.
      </PageHeader>
      <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
        <aside className="lg:sticky lg:top-18 lg:self-start">
          <Card title="Weights">
            <WeightPanel />
            <div className="border-line text-mute mt-3 flex items-center justify-between border-t pt-2 text-xs">
              bucket
              <Seg
                value={quantile}
                onChange={setQuantile}
                options={[
                  { value: 0.05, label: "5%" },
                  { value: 0.1, label: "10%" },
                  { value: 0.2, label: "20%" },
                ]}
              />
            </div>
          </Card>
        </aside>

        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Seg
              value={view}
              onChange={setView}
              options={[
                { value: "table", label: "Ranking" },
                { value: "book", label: "Book" },
              ]}
            />
            {view === "table" && (
              <>
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="filter"
                  className="border-line-2 bg-panel placeholder:text-mute w-36 rounded-md border px-2 py-1 text-xs"
                />
                <select
                  value={sector}
                  onChange={(e) => setSector(e.target.value)}
                  className="border-line-2 bg-panel text-ink-2 rounded-md border px-1.5 py-1 text-xs"
                >
                  {sectors.map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
                <Seg
                  value={sig}
                  onChange={setSig}
                  options={[
                    { value: "ALL", label: "all" },
                    { value: "LONG", label: "long" },
                    { value: "SHORT", label: "short" },
                  ]}
                />
              </>
            )}
            <span className="num text-mute ml-auto text-xs">
              {rows.length} of {scored.length} · {data?.as_of}
            </span>
            {view === "table" && (
              <button onClick={exportCsv} className="text-mute hover:text-ink text-xs">
                Download CSV
              </button>
            )}
          </div>

          {view === "table" ? (
            <RankTable rows={rows} factors={factors} sort={sort} setSort={setSort} neutral={sectorNeutral} />
          ) : (
            <Book scored={scored} factors={factors} neutral={sectorNeutral} />
          )}
        </div>
      </div>
    </div>
  );
}

function RankTable({
  rows,
  factors,
  sort,
  setSort,
  neutral,
}: {
  rows: Scored[];
  factors: FactorMeta[];
  sort: Sort;
  setSort: (s: Sort) => void;
  neutral: boolean;
}) {
  const nav = useNavigate();
  const [limit, setLimit] = useState(100);

  const Th = ({
    k,
    children,
    className,
    title,
  }: {
    k: SortKey;
    children: ReactNode;
    className?: string;
    title?: string;
  }) => (
    <th
      title={title}
      onClick={() =>
        setSort({
          key: k,
          dir: sort.key === k ? (-sort.dir as 1 | -1) : k === "rank" || k === "ticker" ? 1 : -1,
        })
      }
      className={clsx(
        "bg-panel hover:text-ink sticky top-0 cursor-pointer px-2 py-1.5 font-normal whitespace-nowrap select-none",
        sort.key === k && "text-ink",
        className,
      )}
    >
      {children}
    </th>
  );

  return (
    <div className="border-line bg-panel overflow-hidden rounded-lg border">
      <div className="max-h-[calc(100vh-150px)] overflow-auto">
        <table className="w-full text-[13px]">
          <thead className="text-mute text-xs">
            <tr className="border-line border-b">
              <Th k="rank" className="pl-3 text-right">
                #
              </Th>
              <Th k="ticker" className="text-left">
                ticker
              </Th>
              <th className="bg-panel sticky top-0 px-2 text-left font-normal">sector</th>
              <Th k="price" className="text-right">
                price
              </Th>
              <Th k="chg_1d" className="text-right">
                1d
              </Th>
              <Th k="chg_1m" className="text-right">
                1m
              </Th>
              <Th k="chg_1y" className="text-right">
                1y
              </Th>
              <Th k="market_cap" className="text-right">
                cap
              </Th>
              {factors.map((f) => (
                <Th key={f.key} k={`f:${f.key}`} className="text-center" title={f.name}>
                  {SHORT_LABEL[f.key] ?? f.key}
                </Th>
              ))}
              <Th k="rank" className="text-right">
                score
              </Th>
              <th className="bg-panel sticky top-0 px-3 font-normal" />
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, limit).map((r) => {
              const z = neutral ? r.zn : r.z;
              return (
                <tr
                  key={r.ticker}
                  onClick={() => nav(`/stock/${r.ticker}`)}
                  className="border-line/70 hover:bg-panel-2 cursor-pointer border-b"
                >
                  <td className="num text-mute py-1 pl-3 text-right">{r.rank ?? ""}</td>
                  <td className="px-2" title={r.name}>
                    <span className="num">{r.ticker}</span>
                    <span className="text-mute ml-2 hidden max-w-[130px] truncate align-bottom text-xs 2xl:inline-block">
                      {r.name}
                    </span>
                  </td>
                  <td className="text-mute px-2 text-xs whitespace-nowrap">
                    {SECTOR_SHORT[r.sector] ?? r.sector}
                  </td>
                  <td className="num px-2 text-right">{usd(r.price)}</td>
                  <td className="px-2 text-right">
                    <Chg v={r.chg_1d} />
                  </td>
                  <td className="px-2 text-right">
                    <Chg v={r.chg_1m} d={1} />
                  </td>
                  <td className="px-2 text-right">
                    <Chg v={r.chg_1y} d={0} />
                  </td>
                  <td className="num text-ink-2 px-2 text-right">{big(r.market_cap)}</td>
                  {factors.map((f) => (
                    <td
                      key={f.key}
                      className="num px-1.5 text-center text-xs"
                      style={{ background: zColor(z[f.key]) }}
                    >
                      {isNum(z[f.key]) ? signed(z[f.key], 1) : ""}
                    </td>
                  ))}
                  <td className="num px-2 text-right">{signed(r.score, 2)}</td>
                  <td className="px-3">
                    <SignalBadge s={r.signal} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length > limit && (
          <button
            onClick={() => setLimit((l) => l + 200)}
            className="text-mute hover:text-ink w-full py-2 text-xs"
          >
            {rows.length - limit} more
          </button>
        )}
      </div>
    </div>
  );
}

function Book({ scored, factors, neutral }: { scored: Scored[]; factors: FactorMeta[]; neutral: boolean }) {
  const nav = useNavigate();
  const longs = scored.filter((r) => r.signal === "LONG").sort((a, b) => a.rank! - b.rank!);
  const shorts = scored.filter((r) => r.signal === "SHORT").sort((a, b) => b.rank! - a.rank!);

  const sectorExp = useMemo(() => {
    const m = new Map<string, { long: number; short: number }>();
    for (const r of longs) {
      const e = m.get(r.sector) ?? { long: 0, short: 0 };
      e.long += 100 / longs.length;
      m.set(r.sector, e);
    }
    for (const r of shorts) {
      const e = m.get(r.sector) ?? { long: 0, short: 0 };
      e.short -= 100 / shorts.length;
      m.set(r.sector, e);
    }
    return [...m]
      .map(([s, e]) => ({ sector: SECTOR_SHORT[s] ?? s, ...e }))
      .sort((a, b) => b.long + b.short - (a.long + a.short));
  }, [longs, shorts]);

  const profile = useMemo(() => {
    const avg = (rs: Scored[], k: string) => {
      const v = rs.map((r) => (neutral ? r.zn : r.z)[k]).filter(isNum);
      return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0;
    };
    return factors.map((f) => ({
      factor: SHORT_LABEL[f.key],
      long: avg(longs, f.key),
      short: avg(shorts, f.key),
    }));
  }, [factors, longs, shorts, neutral]);

  const mean = (rs: Scored[], k: "volatility" | "chg_1m" | "chg_1y") => {
    const v = rs.map((r) => r[k]).filter(isNum);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  };

  const Leg = ({ title, rows }: { title: string; rows: Scored[] }) => (
    <Card
      title={`${title} (${rows.length})`}
      right={
        <span className="num text-mute text-xs">
          vol {pct(mean(rows, "volatility"), 0, false)} · 1y {pct(mean(rows, "chg_1y"), 0)}
        </span>
      }
      pad={false}
    >
      <div className="max-h-[480px] overflow-auto">
        {rows.map((r) => (
          <div
            key={r.ticker}
            onClick={() => nav(`/stock/${r.ticker}`)}
            className="border-line/70 hover:bg-panel-2 flex cursor-pointer items-center gap-3 border-b px-3 py-1 text-[13px]"
          >
            <span className="num text-mute w-8 text-right text-xs">{r.rank}</span>
            <span className="num w-12">{r.ticker}</span>
            <span className="text-mute flex-1 truncate text-xs">{r.name}</span>
            <span className="text-mute w-20 truncate text-xs">{SECTOR_SHORT[r.sector]}</span>
            <span className="num w-12 text-right text-xs">{signed(r.score, 2)}</span>
          </div>
        ))}
      </div>
    </Card>
  );

  return (
    <div className="space-y-4">
      <div className="grid gap-4 xl:grid-cols-2">
        <Leg title="Long" rows={longs} />
        <Leg title="Short" rows={shorts} />
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Sector weight by leg (%)">
          <div className="h-72">
            <ResponsiveContainer>
              <BarChart data={sectorExp} layout="vertical" stackOffset="sign" margin={{ left: 10 }}>
                <XAxis type="number" tick={axisTick} />
                <YAxis type="category" dataKey="sector" tick={axisTick} width={76} />
                <Tooltip {...tooltipStyle} formatter={(v) => `${Number(v).toFixed(1)}%`} />
                <ReferenceLine x={0} stroke="var(--line-2)" />
                <Bar dataKey="long" name="long" stackId="a" fill="var(--up)" />
                <Bar dataKey="short" name="short" stackId="a" fill="var(--down)" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card title="Average factor z-score by leg">
          <div className="h-72">
            <ResponsiveContainer>
              <BarChart data={profile} margin={{ left: -15 }}>
                <XAxis dataKey="factor" tick={axisTick} interval={0} />
                <YAxis tick={axisTick} />
                <Tooltip {...tooltipStyle} formatter={(v) => Number(v).toFixed(2)} />
                <ReferenceLine y={0} stroke="var(--line-2)" />
                <Bar dataKey="long" name="long" fill="var(--up)" />
                <Bar dataKey="short" name="short" fill="var(--down)" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
      </div>
    </div>
  );
}

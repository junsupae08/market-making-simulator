import clsx from "clsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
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
import { api, type ForwardStrategy } from "../api";
import { axisTick, Card, ErrorBox, gridStroke, PageHeader, Spinner, tooltipStyle } from "../components/ui";
import { num, pct } from "../lib/format";
import { cadence, capitalize, FACTOR_NAMES } from "../lib/luck";
import { useSettings } from "../lib/settings";

export default function Forward() {
  const q = useQuery({ queryKey: ["forward"], queryFn: api.forward, refetchInterval: 60_000 });
  if (q.error) return <ErrorBox error={q.error} />;
  if (!q.data) return <Spinner />;
  const { strategies, chain } = q.data;

  return (
    <div className="space-y-5">
      <PageHeader title="Predictions written down before the results">
        The one test that can't be tuned. Each strategy is registered with its rules and a hypothesis, and its
        holdings are recorded after the close, before they trade at the next one. Performance only counts from
        that point.
      </PageHeader>

      <div
        className={clsx(
          "bg-panel flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border px-4 py-3 text-sm",
          chain.ok ? "border-line" : "border-down",
        )}
      >
        <span className={clsx("font-medium", chain.ok ? "text-up" : "text-down")}>
          {chain.ok ? "✓ Ledger intact" : `✕ Ledger fails at record ${chain.bad_seq}: ${chain.why}`}
        </span>
        <span className="text-ink-2">
          {chain.records} records, each containing the hash of the one before it
        </span>
        {chain.head && (
          <code className="num text-mute min-w-0 truncate text-xs" title={chain.head}>
            head {chain.head.slice(0, 16)}…
          </code>
        )}
      </div>

      {strategies.map((s) => (
        <Strategy key={s.id} s={s} />
      ))}

      <Register />
    </div>
  );
}

function Strategy({ s }: { s: ForwardStrategy }) {
  const factors = Object.entries(s.weights)
    .filter(([, w]) => w)
    .map(([k, w]) => `${FACTOR_NAMES[k] ?? k}${Math.abs(w) === 1 ? (w < 0 ? " (short)" : "") : ` ×${w}`}`)
    .join(", ");
  const last = s.books[s.books.length - 1];
  return (
    <Card
      title={s.name}
      right={<span className="text-mute text-xs">Registered {s.registered.slice(0, 10)}</span>}
    >
      <div className="grid gap-6 lg:grid-cols-[1.1fr_1fr]">
        <div className="space-y-3 text-sm">
          <p className="text-ink leading-relaxed">“{s.hypothesis}”</p>
          <dl className="text-ink-2 grid grid-cols-[88px_1fr] gap-x-3 gap-y-1.5 text-[13px]">
            <dt className="text-mute">Factors</dt>
            <dd>{capitalize(factors)}</dd>
            <dt className="text-mute">Rules</dt>
            <dd>
              {capitalize(cadence(s.rebalance_days))}, top and bottom {pct(s.quantile, 0, false)}
              {s.sector_neutral && ", ranked within sector"}
              {s.beta_neutral && ", betas matched"}, {s.cost_bps} bps
              {s.shuffle_seed != null && ", scores shuffled"}
            </dd>
            {last && (
              <>
                <dt className="text-mute">Latest book</dt>
                <dd>
                  <span className="num">#{last.seq}</span>, from the {last.signal_date} close
                </dd>
                <dt className="text-mute">Long</dt>
                <dd className="num text-xs leading-relaxed">{preview(s.long)}</dd>
                <dt className="text-mute">Short</dt>
                <dd className="num text-xs leading-relaxed">{preview(s.short)}</dd>
              </>
            )}
          </dl>
        </div>
        <div>
          {s.days < 1 ? (
            <div className="border-line-2 text-ink-2 flex h-full min-h-32 items-center justify-center rounded-lg border border-dashed p-6 text-center text-sm">
              {s.books.length
                ? "No results yet. The first trade fills at the next market close."
                : "The first book is recorded after the next market close."}
            </div>
          ) : (
            <>
              <div className="text-ink-2 flex gap-6 text-sm">
                <span>
                  Return <strong className="num text-ink font-medium">{pct(s.total_return)}</strong>
                </span>
                <span>
                  Days <strong className="num text-ink font-medium">{s.days}</strong>
                </span>
                <span>
                  Sharpe{" "}
                  <strong className="num text-ink font-medium">
                    {s.sharpe === null
                      ? "too early"
                      : `${num(s.sharpe)} ± ${num(1.96 * (s.sharpe_se ?? 0), 1)}`}
                  </strong>
                </span>
              </div>
              <div className="mt-2 h-44">
                <ResponsiveContainer>
                  <LineChart
                    data={s.equity.map(([t, v]) => ({ t, v: (v - 1) * 100 }))}
                    margin={{ left: 0, right: 8, top: 8 }}
                  >
                    <CartesianGrid stroke={gridStroke} vertical={false} />
                    <XAxis dataKey="t" tick={axisTick} minTickGap={50} />
                    <YAxis tick={axisTick} width={44} tickFormatter={(v: number) => `${v}%`} />
                    <ReferenceLine y={0} stroke="var(--line-2)" />
                    <Tooltip {...tooltipStyle} formatter={(v) => `${Number(v).toFixed(2)}%`} />
                    <Line
                      dataKey="v"
                      name="Return"
                      stroke="var(--accent)"
                      strokeWidth={2}
                      dot={false}
                      isAnimationActive={false}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </>
          )}
        </div>
      </div>
    </Card>
  );
}

const preview = (t: string[]) =>
  t.slice(0, 14).join(" ") + (t.length > 14 ? ` and ${t.length - 14} more` : "");

function Register() {
  const qc = useQueryClient();
  const { weights, quantile, sectorNeutral } = useSettings();
  const [name, setName] = useState("");
  const [hypothesis, setHypothesis] = useState("");
  const m = useMutation({
    mutationFn: () =>
      api.register({
        name,
        hypothesis,
        weights: Object.fromEntries(Object.entries(weights).filter(([, w]) => w)),
        rebalance_days: 21,
        quantile,
        cost_bps: 5,
        sector_neutral: sectorNeutral,
        beta_neutral: true,
      }),
    onSuccess: (d) => {
      qc.setQueryData(["forward"], d);
      setName("");
      setHypothesis("");
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    m.mutate();
  };
  const field =
    "border-line-2 bg-bg text-ink placeholder:text-mute w-full rounded-md border px-3 py-2 text-sm";
  return (
    <Card title="Register your current weights">
      <form onSubmit={submit} className="max-w-2xl space-y-3">
        <p className="text-ink-2 text-sm leading-relaxed">
          Uses the weights set on the Signals page, rebalanced monthly. Value and quality can be tested here
          even though they can't be backtested. Once registered, a strategy can't be edited or removed.
        </p>
        <input
          className={field}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Name"
          aria-label="Name"
          minLength={3}
          maxLength={60}
          required
        />
        <textarea
          className={field}
          value={hypothesis}
          onChange={(e) => setHypothesis(e.target.value)}
          placeholder="What do you expect to happen, and why?"
          aria-label="Hypothesis"
          rows={2}
          minLength={10}
          maxLength={400}
          required
        />
        {m.error && <ErrorBox error={m.error} />}
        <button
          type="submit"
          disabled={m.isPending}
          className="bg-ink text-panel rounded-md px-4 py-2 text-sm font-medium disabled:opacity-50"
        >
          {m.isPending ? "Registering…" : "Register permanently"}
        </button>
      </form>
    </Card>
  );
}

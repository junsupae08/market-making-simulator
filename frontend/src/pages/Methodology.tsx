import type { ReactNode } from "react";
import { useFactors, useLiveStatus } from "../lib/hooks";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-line border-t pt-4">
      <h2 className="text-ink mb-2 text-sm font-medium">{title}</h2>
      <div className="space-y-3">{children}</div>
    </section>
  );
}

export default function Methodology() {
  const factors = useFactors().data?.factors ?? [];
  const { status } = useLiveStatus();

  return (
    <article className="text-ink-2 mx-auto max-w-2xl space-y-6 pb-10 text-[14px] leading-relaxed">
      <h1 className="text-ink text-lg font-medium">Notes</h1>

      <Section title="Data">
        <p>
          The universe is the current S&P 500 list from Wikipedia ({status?.universe_size ?? "~503"} names).
          Daily adjusted OHLCV comes from Yahoo Finance starting {status?.history_start ?? "—"} and is cached
          locally as Parquet. During market hours the server re-downloads the latest daily bar for every
          ticker about once a minute, recomputes the factors, and notifies open pages over server-sent events.
        </p>
      </Section>

      <Section title="Scoring">
        <p>
          Each factor is computed as a date × ticker panel using only prices up to that date. On each date the
          raw values are winsorized at the 1st/99th percentile, z-scored across stocks and clipped to ±3. With
          "rank within sector" on, the sector mean is subtracted so a stock is compared only with its GICS
          peers.
        </p>
        <p>
          The composite is the weighted mean of whichever factor scores a stock has. A stock missing more than
          half of the total weight gets no score. The top and bottom buckets are the long and short lists. The
          browser does this step itself, which is why moving a slider re-ranks the table immediately.
        </p>
      </Section>

      <Section title="Factors">
        <table className="w-full text-[13px]">
          <tbody>
            {factors.map((f) => (
              <tr key={f.key} className="border-line/70 border-b align-top">
                <td className="text-ink w-36 py-2 pr-4">{f.name}</td>
                <td className="py-2">{f.description}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Section title="Backtest">
        <p>
          On each rebalance date the score is formed at the close and positions are entered at the close one
          day later by default. Positions are held without re-weighting until the next rebalance, and turnover
          is measured against those drifted weights. Costs are a flat number of basis points on turnover.
        </p>
        <p>
          The long/short book is 100% long and 100% short, equal-weighted within each leg. With leg betas
          matched, the short leg is scaled (between 0.5x and 2x) so its trailing one-year beta equals the long
          leg's.
        </p>
        <p>
          Rank IC is the Spearman correlation between the score and the next holding-period return, measured
          only on rebalance dates so the observations don't overlap. Walk-forward fits weights proportional to
          each factor's ICIR on the training window, ends that window one holding period early, and reports
          results on the test window only.
        </p>
      </Section>

      <Section title="Caveats">
        <p>
          The biggest one is survivorship: backtests run on today's constituents, so companies that were
          dropped or went under are missing. That mostly inflates long-only results. Fixing it properly needs
          point-in-time membership data, which isn't freely available.
        </p>
        <p>
          Value and quality use current fundamentals, so they only affect live rankings and are excluded from
          backtests. Borrow costs, market impact and capacity aren't modeled. Yahoo data is unofficial and
          sometimes wrong around corporate actions.
        </p>
        <p>
          Finally, every slider adjustment is another trial. If you try enough weight combinations, one will
          look good by chance.
        </p>
      </Section>
    </article>
  );
}

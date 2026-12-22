import type { ReactNode } from "react";
import { PageHeader } from "../components/ui";
import { useFactors } from "../lib/hooks";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-line border-t pt-6">
      <h2 className="text-ink mb-3 text-lg font-semibold">{title}</h2>
      <div className="space-y-3">{children}</div>
    </section>
  );
}

const B = ({ children }: { children: ReactNode }) => (
  <strong className="text-ink font-semibold">{children}</strong>
);

export default function Methods() {
  const factors = useFactors().data?.factors ?? [];

  return (
    <article className="text-ink-2 max-w-3xl space-y-7 pb-10 text-[15px] leading-relaxed">
      <PageHeader title="Methods">How each number is made, and where it could be wrong.</PageHeader>

      <Section title="The placebo search">
        <p>
          The question is what the best of many strategies looks like when none of them work. Formulas for
          this exist, but they need the number of <em>independent</em> strategies, and these are heavily
          correlated. So the app measures it: run the identical search on a market where scores carry no
          information, keep the best Sharpe, and repeat a few hundred times.
        </p>
        <p>
          Each placebo draws one random relabelling of stocks inside each sector and gives every stock
          another's entire score history. Prices, cost rates and rebalance dates are untouched, and all
          strategies in one placebo share the same relabelling. Only the link between a score and its own
          stock is broken.
        </p>
        <p>
          Index changes complicate this, because a fixed relabelling can point at a company that isn't in the
          index that day. In that case the relabelling is applied again until it reaches one that is. The
          result is still one-to-one, and it shifts only slightly when a company joins or leaves, so placebos
          don't trade more than the real strategies do.
        </p>
        <p>
          Costs need care. A shuffled book is better diversified, so it is less volatile, and the same trading
          cost takes a bigger bite out of its Sharpe. Letting placebos pay their own costs would set the bar
          too low. Instead they run without costs, and each strategy's real cost drag is then subtracted from
          its placebos. The null is a strategy with no skill that pays what the real one pays.
        </p>
        <p>
          The result should lean cautious. Real strategies often share a bet, such as avoiding volatile
          stocks, and shuffling spreads that bet out, so placebo strategies are less alike than real ones and
          their best is a little higher. SPA keeps the real correlations and serves as a cross-check.
        </p>
        <p>
          <B>p-value:</B> the share of placebo winners that match or beat the real winner, counting the real
          one as a member of its own null: (1 + matches) / (1 + placebos).
        </p>
      </Section>

      <Section title="The other tests">
        <p>
          <B>SPA and Reality Check</B> (Hansen 2005, White 2000). Resamples blocks of days with the stationary
          bootstrap, averaging 21 days a block, to keep autocorrelation. Every strategy is recentred to have
          no edge, and the best of each resample forms the null.
        </p>
        <p>
          <B>Deflated Sharpe</B> (Bailey & López de Prado 2014). Compares the winner with the expected maximum
          of N zero-skill trials, adjusting the standard error for skew and fat tails. The answer depends on
          N, so both ends are shown: every trial counted, and the effective number from the eigenvalues of the
          strategies' correlation matrix.
        </p>
        <p>
          <B>Probability of overfitting</B> (Bailey et al. 2015). Cuts the history into 14 blocks and takes
          all 3,432 ways of using half to choose a winner. PBO is how often that winner lands in the bottom
          half on the remaining blocks.
        </p>
        <p>
          The placebo search and SPA are checked by simulation in the test suite. On pure noise a 5% placebo
          test rejects about 5% of the time and a 10% SPA test about 10%, and both find an edge when one is
          planted.
        </p>
      </Section>

      <Section title="Backtest">
        <p>
          Scores use closes up to the rebalance date, and trades fill at the next close. Positions then drift
          until the next rebalance. Turnover is measured against the drifted book, and costs are a flat number
          of basis points on it.
        </p>
        <p>
          The book is equal-weighted, 100% long and 100% short. With leg betas matched, the short leg is
          scaled between 0.5x and 2x so its trailing beta equals the long leg's.
        </p>
        <p>
          The simulator exists twice. A pandas version is written to be read, and a multithreaded C++20 kernel
          does the work. Tests run both on random markets with gaps, late listings and delistings, and require
          every daily return to match to 1e-12.
        </p>
      </Section>

      <Section title="Data">
        <p>
          Membership is rebuilt by walking the published change log backwards from today's list, with tickers
          mapped through renames. Prices are Yahoo Finance adjusted closes from 2009. A stock is tradable only
          while it is an index member and its trailing dollar volume looks like one, which filters out dead
          tickers that now belong to someone else.
        </p>
        <p>
          On each date raw factors are winsorized at the 1st and 99th percentiles, z-scored across index
          members, and optionally demeaned by sector. A stock missing more than half of a blend's weight gets
          no score.
        </p>
      </Section>

      <Section title="Factors">
        <table className="w-full text-sm">
          <tbody>
            {factors.map((f) => (
              <tr key={f.key} className="border-line border-b align-top">
                <td className="text-ink w-40 py-2.5 pr-4">{f.name}</td>
                <td className="py-2.5">{f.description}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Section title="What this can't tell you">
        <ul className="list-disc space-y-2 pl-5">
          <li>
            Failing these tests doesn't prove the factors are worthless. Seventeen years is short, and only
            fairly large edges would be detected. The home page shows how large.
          </li>
          <li>
            The factors were chosen because papers said they work, so the search started before this app did.
            The true number of trials is higher than the one tested here.
          </li>
          <li>
            Delisted companies are only partly covered, and sectors for former members come from Yahoo's
            categories instead of GICS.
          </li>
          <li>
            Borrow fees, financing, market impact and taxes aren't modeled. Matching betas leaves low-beta
            strategies net long in dollars, and charging interest on that would lower their returns.
          </li>
        </ul>
      </Section>
    </article>
  );
}

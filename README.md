# factorlab

A stock-strategy backtester that tries to prove its own results wrong.

If you test enough trading strategies, the best one always looks good. factorlab tests 1,530 of them on 17 years of S&P 500 data, then runs the same search on hundreds of scrambled markets where no strategy can work. If the scrambled searches find winners just as good, the real winner is not evidence of anything.

They do. The best real strategy has a Sharpe ratio of 0.48 and a p-value of 0.023 on its own. But 45% of scrambled searches do at least as well.

![The best of 1,530 strategies against placebo searches](docs/study.jpg)

## Results

January 2010 to 21 December 2026. Long the top-ranked stocks, short the bottom-ranked, ranked within sector, leg betas matched, 5 bps trading cost.

| Test of the best strategy | Result | Reads as |
|---|---:|---|
| On its own, ignoring the search | p = 0.023 | looks real |
| Placebo search, 500 scrambled markets | p = 0.45 | could be luck |
| Hansen's SPA test | p = 0.41 | could be luck |
| Deflated Sharpe ratio | 59% to 95% | depends on how trials are counted |
| Probability of backtest overfitting | 57% | picking the winner doesn't help |

- **Trading costs matter most.** With costs set to zero, the best Sharpe rises to 0.80. SPA then gives p = 0.02 and the placebo search p = 0.075, so there may be a small effect that costs consume.
- **This isn't proof that nothing works.** With this much history, a strategy needs a true Sharpe near 0.95 to be detected 80% of the time.
- **Using today's index list inflates returns.** Long-only momentum returns 25.3% a year on today's S&P 500 members, and 13.8% on the companies that were members at the time.

![The same strategies on two stock lists](docs/data.jpg)

## What's in the app

- **Luck test:** the study above, with controls for period, cost and search size.
- **Backtest:** build a strategy with sliders. The page counts how many variations you've tried and shows what luck alone would have reached by then.
- **Forward test:** strategies registered in advance, with holdings recorded before they trade. Each record contains the hash of the one before it, so editing an old one breaks the chain.
- **Signals, Market and stock pages:** today's rankings, a heatmap, charts and score breakdowns, updated about once a minute while the market is open.
- **Data:** what the survivorship bias is worth, and which companies are still missing.
- **Methods:** how each number is calculated.

## How it works

**Index membership.** The S&P 500 is rebuilt for each date by walking the published change log backwards from today's list, following ticker renames. 700 of 709 changes reconcile.

**C++ kernel** (`backend/native`). The study needs 768,060 seventeen-year backtests, which take about 50 seconds on a 10-core M5. The same simulator also exists in pandas, written to be readable. The tests require every daily return to match to 1e-12 on random markets with gaps and delistings. On real data one backtest takes about 2 s in pandas on one thread and about 0.5 ms in C++ on all cores (`backend/benchmarks/speed.py`).

**Placebo markets.** Each one gives every stock another stock's whole score history, within its sector. All strategies see the same shuffle. My first version charged placebos their own trading costs, which was wrong: shuffled books are less volatile, so costs hurt their Sharpe more and the bar came out too low. The corrected version is checked by simulation in `backend/tests/test_null.py`.

**Stack.** FastAPI, pandas, C++20 with pybind11, React, TypeScript.

## Running it

Needs Python 3.11+, Node 20+ and a C++20 compiler (on a Mac, `xcode-select --install`).

```
make setup   # Python and npm dependencies, builds the C++ kernel
make serve   # everything on http://localhost:8765
make test
```

The first start downloads prices back to 2009 and takes a few minutes. The first luck test takes about a minute, then its result is cached. `make dev` runs the API and Vite with auto-reload.

There is also a `Dockerfile` and `render.yaml`. Hosted copies are read-only, so visitors can't add to the forward test.

**Keeping the forward test going.** Books are recorded only while the app is running after a market close. The hash chain shows that records weren't edited one by one, but whoever holds the file could rebuild the whole chain. Pushing `ledger/ledger.jsonl` to GitHub regularly gives outside evidence of when each record existed.

On a Mac, `make autostart` keeps the app running in the background, restarts it at login, and commits and pushes the ledger hourly when it has changed. `make autostart-off` undoes it.

## Limitations

- Prices are from Yahoo Finance, which drops most delisted companies. 216 former index members have no usable prices. Coverage is 68% of the index in 2010 and 99% in 2026, so some survivorship bias remains.
- Borrow fees, financing, market impact and taxes aren't modeled.
- Value and quality scores use current fundamentals, so they're left out of backtests.
- The factors came from published research, so the real search started long before this one. The true bar is higher than the one shown.

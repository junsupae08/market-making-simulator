# factorlab

A web app for ranking S&P 500 stocks with price and fundamental factors and testing whether those rankings would actually have made money.

It pulls daily data for the ~500 current constituents from Yahoo Finance, computes ten cross-sectional factor scores, and serves them to a React frontend. You can change factor weights and watch the rankings update. You can also run a long/short backtest of any weighting and check it with a walk-forward split.

![market page](docs/market.png)

## Running it

Needs Python 3.11+ and Node 20+.

```
make setup   # venv + npm install
make dev     # API on :8765, Vite on :5173
make test
```

The first start downloads about seven years of prices and caches them under `data/`, which takes around a minute. Later starts only fetch the last few days. While the market is open the server refreshes prices about once a minute and pushes an update to open tabs over server-sent events.

`make serve` builds the frontend and serves everything from one process. There's also a Dockerfile and a `render.yaml`.

## What's in it

- **Market:** a treemap of the index colored by return or by signal score, plus sector returns, breadth and movers.
- **Signals:** every stock ranked by a weighted composite of factor z-scores. The weights are sliders, and scoring runs in the browser, so re-ranking is immediate. There's also a "book" view showing sector and factor exposure of the long and short buckets.
- **Stock page:** price chart with the usual indicators, a per-factor breakdown of the score, fundamentals and peers.
- **Backtest:** long/short or long-only, configurable rebalance frequency, bucket size, costs and execution lag. It reports the usual return stats plus rank IC, quintile returns and per-factor IC. A walk-forward option fits weights on one period and tests them on the next.

`backend/app/factors.py` has the factor definitions and `backend/app/backtest.py` the simulation. Signals are formed at the close and traded at the next close by default. Positions drift between rebalances, and costs are charged on turnover against the drifted book. Value and quality are built from current fundamentals, so they're excluded from backtests.

## Results

Monthly rebalance, top/bottom 10% within sector, leg betas matched, 5 bps costs, Sep 2020 to Dec 2026:

| factor | CAGR | Sharpe | max DD | rank IC | t |
|---|---:|---:|---:|---:|---:|
| momentum 6-1 | 4.2% | 0.29 | -41% | 0.004 | 0.22 |
| momentum 12-1 | 1.2% | 0.19 | -58% | 0.012 | 0.59 |
| RSI oversold | 0.4% | 0.12 | -42% | 0.008 | 0.50 |
| trend 200d | -2.1% | 0.06 | -41% | -0.007 | -0.32 |
| 52w high | -4.1% | -0.14 | -43% | -0.009 | -0.44 |
| 1m reversal | -5.8% | -0.20 | -54% | -0.003 | -0.24 |
| low beta | -6.4% | -0.28 | -56% | -0.027 | -1.07 |
| low vol | -13.7% | -0.74 | -71% | -0.024 | -1.20 |

None of these are statistically distinguishable from zero over this window. That isn't surprising for liquid large caps over six years, but it was still more negative than I expected. Low-vol was the worst. Before I added beta matching it lost 28% a year, mostly because the book was carrying a beta of about -0.7 through a strong market.

![backtest page](docs/backtest.png)

Long-only versions look much better (momentum is around 27% a year against 14% for SPY), but the universe is today's constituents, so that number is mostly survivorship bias. The walk-forward check makes a similar point: weights fit on 2020–23 returned +9.6% a year in-sample and -13.2% a year from 2024 on.

## Known issues

- Survivorship bias, as above. Point-in-time index membership would fix it, but I don't have a free source for it.
- No borrow costs, market impact or capacity limits.
- Yahoo's data is unofficial. Adjustments around splits are occasionally off.
- The tests (`backend/tests`) cover look-ahead, cost accounting, execution timing and a few sanity checks against hand-computed returns, but not the data layer.

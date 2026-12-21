# Market-Making Simulator

A limit order book matching engine and an agent-based market simulator in Python, used to compare market-making strategies, including **Avellaneda–Stoikov** optimal quoting, under different amounts of informed ("toxic") order flow.

![One simulated day](results/example_day.png)

## What's in here

| Part | File | What it does |
|---|---|---|
| Matching engine | `mmsim/orderbook.py` | Limit, market, cancel and modify orders with price-time priority. O(1) cancels, O(log n) new price levels. |
| Market simulator | `mmsim/simulator.py` | A hidden true value, slow liquidity providers, noise traders and informed traders, all trading through the order book. |
| Strategies | `mmsim/strategies.py` | Naive symmetric quoting, linear inventory skew, and Avellaneda–Stoikov (2008). |
| Metrics | `mmsim/metrics.py` | PnL, drawdown, markouts (adverse selection), inventory statistics. |
| Benchmarks | `benchmarks/` | Throughput and latency vs. a naive sorted-list order book. |
| Experiments | `experiments/run_experiments.py` | Runs every experiment below and writes `results/`. |
| Tests | `tests/` | 34 pytest tests, including a 20,000-operation randomized invariant test. |

## Quick start

```bash
pip install -r requirements.txt
pytest                                   # run the test suite
python benchmarks/bench_orderbook.py     # order book benchmark (~40s)
python experiments/run_experiments.py    # all experiments + plots (~90s)
```

## How the market works

Each step is one second, and a session is 23,400 steps (a 6.5-hour trading day). Prices are integer ticks ($0.01).

- **True value** V follows a random walk (0.5 ticks per √step). Nobody sees it except the informed traders.
- **Liquidity providers** post limit orders 2+ ticks around their *estimate* of V. That estimate is an exponential moving average, so it lags. Their orders expire after 40 steps.
- **Noise traders** send random buy and sell market orders. They carry no information.
- **Informed traders** know V. When the book is mispriced by at least 1 tick, they trade against it.
- **The market maker** sees only the order book. Every step it cancels and re-posts a 5-share bid and ask, according to its strategy, with a hard inventory limit of ±50 shares.

## Strategies

**Symmetric (naive):** quote mid ± 1.5 ticks and ignore inventory.

**Linear skew:** shift both quotes against inventory by 0.5 ticks per lot held.

**Avellaneda–Stoikov:** maximizes expected CARA utility. With inventory q (in lots), risk aversion γ, volatility σ (estimated online with an EWMA), order-arrival decay k, and horizon τ:

```
reservation price   r = mid − q·γ·σ²·τ
total spread        δ = γ·σ²·τ + (2/γ)·ln(1 + γ/k)
bid = r − δ/2       ask = r + δ/2
```

I use a rolling horizon (τ = 100 steps) instead of a fixed end of day, with γ = 0.1 and k = 1.5.

## Results

20 simulated days per configuration. PnL is in dollars per day with 5-share quotes. Full tables are in `results/`.

| informed rate | strategy | mean PnL | std PnL | mean / std | max drawdown | mean \|inventory\| | 60-step markout (ticks/share) |
|---|---|---|---|---|---|---|---|
| 0 | Symmetric | $53.12 | $23.35 | 2.3 | $12.95 | 23.7 | 1.63 |
| 0 | Linear skew | $34.21 | $2.24 | 15.3 | $0.73 | 2.2 | 1.60 |
| 0 | Avellaneda–Stoikov | $69.07 | $2.87 | 24.1 | $0.56 | 2.3 | 1.08 |
| 2.0 | Symmetric | $1.22 | $25.53 | 0.05 | $28.97 | 29.1 | 0.08 |
| 2.0 | Linear skew | $50.79 | $2.97 | 17.1 | $0.83 | 2.8 | 0.96 |
| 2.0 | Avellaneda–Stoikov | $91.78 | $3.34 | 27.5 | $0.81 | 2.7 | 0.78 |

![PnL distribution](results/pnl_distribution.png)

**1. Inventory control is most of the game.** The naive maker regularly runs into its ±50-share limit. Its daily PnL swings by ±$23 and its drawdowns are 15–35× larger than the skewing strategies'. Skewing quotes against inventory cuts mean |inventory| by about 10×.

**2. Informed flow kills the naive maker.** As the informed arrival rate goes from 0 to 2 per step, the naive maker's 60-step markout falls from +1.63 to +0.08 ticks per share and its mean PnL goes to about zero. Informed traders trade in one direction, so a maker that doesn't skew keeps buying from them as the price drops (and selling as it rises).

![Markouts](results/markouts.png)

**3. Skewing also protects against adverse selection.** Avellaneda–Stoikov's markouts also fall with informed flow (1.08 → 0.78), but it stays profitable. After a couple of one-sided fills, its quotes move away from the informed side. In this model it even earns more with more informed flow, because informed trading creates volume and pulls the book toward the true value.

![Quotes up close](results/quotes_zoom.png)

**4. Risk aversion has a sweet spot.** Low γ holds too much inventory; high γ quotes too wide and barely trades.

| γ | 0.01 | 0.03 | 0.1 | 0.3 | 1.0 |
|---|---|---|---|---|---|
| mean PnL | $51.92 | $92.52 | $82.66 | $39.06 | $4.29 |
| std PnL | $10.86 | $6.38 | $2.21 | $1.82 | $0.83 |
| mean \|inventory\| | 14.3 | 6.6 | 2.4 | 1.2 | 0.3 |

![Gamma sweep](results/gamma_sweep.png)

## Order book performance

Same random stream of 20,000 operations (55% new limit orders, 35% cancels, 10% market orders) replayed into a book pre-filled with N resting orders. Measured in Python 3.13 on a 2-core cloud VM.

| resting orders | this book (ops/sec) | p99 latency | naive book (ops/sec) | p99 latency | speedup |
|---|---|---|---|---|---|
| 1,000 | 738,000 | 4.6 µs | 66,000 | 103 µs | 11× |
| 10,000 | 675,000 | 4.7 µs | 10,000 | 712 µs | 68× |
| 100,000 | 450,000 | 6.8 µs | 616 | 10,670 µs | 730× |

The naive book keeps each side as one sorted list, so inserting shifts the list (O(N)) and cancelling searches it (O(N)). This book keeps a dict of price levels, each an `OrderedDict` (FIFO order plus O(1) delete), plus a heap per side with lazy deletion for the best price, and an order-id index. Cancels are O(1) and adds are O(log levels).

## Limitations and next steps

- The maker cancels and re-posts every step, so it never builds queue priority. Real makers keep resting orders when the price doesn't change.
- Avellaneda–Stoikov quotes tighter than the fixed 1.5-tick strategies at these parameters, so part of its PnL edge comes from extra volume, not only from inventory control.
- No latency or fees: every agent acts within the same step, and there are no exchange fees or rebates.
- k is set by hand. A next step is to estimate it from the simulator's own fill rates at each distance from the mid.
- Possible extensions: multiple competing market makers, price jumps (news), and order-flow-imbalance signals.

## References

- M. Avellaneda and S. Stoikov, "High-frequency trading in a limit order book," *Quantitative Finance* 8(3), 2008.
- O. Guéant, C.-A. Lehalle, J. Fernandez-Tapia, "Dealing with the inventory risk," 2013.

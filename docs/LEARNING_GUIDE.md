# Learning guide

How to study this project until you can explain every line and every result. Work through it in order. Each part says which file to read, what to understand, and something to try yourself.

---

## Part 1: The order book (`mmsim/orderbook.py`)

### Concepts
- **Limit order:** "buy up to 10 shares at $100.00 or better." If it can't fill right away, it *rests* on the book.
- **Market order:** "buy 10 shares now at whatever price." It never rests.
- **Best bid / best ask:** the highest resting buy price and the lowest resting sell price. Mid = their average. Spread = ask − bid.
- **Price-time priority:** better price fills first; at the same price, the earlier order fills first.
- **Maker / taker:** the resting order is the maker, the incoming order is the taker. **Trades always happen at the maker's price.**
- **Ticks:** prices are stored as integers (10000 = $100.00) so float rounding can never make two equal prices compare unequal.

### The data structures (know these cold)
```
_bids / _asks : dict  price -> OrderedDict(order_id -> Order)
_bid_heap     : heap of NEGATED bid prices (Python only has a min-heap)
_ask_heap     : heap of ask prices
_orders       : dict  order_id -> Order
```
- Why `OrderedDict` per level? It keeps insertion order (time priority) **and** deletes any key in O(1). A plain list would need O(n) to remove an order from the middle.
- Why a heap? It gives the best price fast. Bids are negated so the smallest heap value is the highest bid.
- **Lazy deletion:** when a level empties, we delete it from the dict but leave its price in the heap. `best_bid()` pops heap entries whose price is no longer in the dict. That way cancel stays O(1) (removing an arbitrary heap element would be O(n)).
- Why `_orders`? A cancel request only gives an id. This dict finds the order's side and price in O(1).

### Walk through `_match` by hand
Set up asks of 5 @ 101 (order A) and 5 @ 101 (order B), then send a market buy for 7. Trace it on paper: A fills 5 at 101, then B fills 2 at 101, and B has 3 left. Then check your answer against `test_time_priority_within_level`.

### `modify`
Reducing quantity keeps your place in line. Raising quantity or changing the price sends you to the back (cancel + new order). Real exchanges work this way, so you can't jump the queue by editing an order.

### Try it yourself
1. Add `test_modify_reduce_then_fill` in `tests/test_orderbook.py`.
2. Add **self-trade prevention**: if an incoming order would match a resting order with the same `owner`, cancel the resting one instead. Write the test first.

---

## Part 2: Benchmarks (`benchmarks/`)
- `naive_book.py` keeps each side as one sorted list. Insert = O(N) shifting, cancel = O(N) search.
- Our book: add = O(log L) only when a new price level appears (L = number of levels), cancel = O(1).
- **Why the gap grows with book size:** the naive costs scale with the number of orders N, ours barely do. At 100k resting orders a naive cancel scans tens of thousands of entries.
- **p50 vs p99:** the median vs the slow tail. Trading firms care about the tail, because the slow moments are when you get picked off.
- Numbers depend on the machine. Rerun it on your laptop and use your own numbers when you talk about it.

---

## Part 3: The simulated market (`mmsim/simulator.py`)
Read the module docstring first. The order of events within one step matters:

1. True value V moves (random walk).
2. LPs update their estimate (EMA: `est += 0.05 * (V - est)`), expired LP orders are cancelled, and new LP orders are placed.
3. The market maker cancels its old quotes, reads the mid, asks the strategy for new quotes, and posts them. Quotes are clamped so they never cross the spread.
4. Noise and informed traders arrive (Poisson counts, shuffled together).

Key ideas:
- **Why a hidden true value?** It lets us *define* informed traders as people who know V. Without it, nobody would have an information advantage.
- **Why do the LPs lag?** That lag is what creates mispricing for informed traders to exploit.
- **Fill routing:** every `Trade` records `maker_owner` and `taker_owner`, so the simulator knows when the maker was on one side, and updates inventory and cash.
- **PnL** = cash + inventory × mid (marked to market).
- **Volatility estimate:** an EWMA of squared mid changes, the same idea as RiskMetrics.

### Try it yourself
- Set `informed_rate=0` and `noise_rate=0`. What happens to the maker's PnL, and why?
- Add a "news jump" to V (rare large jumps) and see which strategy survives.

---

## Part 4: The strategies (`mmsim/strategies.py`)

### The market maker's problem
You earn the spread on round trips, but while you hold inventory you're exposed to price moves. Two risks:
1. **Inventory risk:** you're long and the price drops.
2. **Adverse selection:** the people trading with you know something. You buy right before the price falls.

### Avellaneda–Stoikov intuition (be able to explain without formulas)
- **Reservation price** r = mid − q·γ·σ²·τ. This is "what the stock is worth *to me*, given what I'm holding." If I'm long (q > 0), I value more shares less, so r < mid. Both quotes move down, so I'm more likely to sell and less likely to buy, and inventory heads back toward zero.
- Each term makes sense: more inventory (q), more risk aversion (γ), more volatility (σ²), or more time left to be exposed (τ) all mean a bigger skew.
- **Spread** δ = γσ²τ + (2/γ)ln(1 + γ/k). The first part pays for risk. The second depends on k, how quickly fill probability drops as you quote farther from the mid. If fills drop off quickly (large k), you have to quote tight to trade at all.
- **Rolling horizon:** the original paper has a fixed end time T, so the skew shrinks to zero at the close. We hold τ at 100 steps, which suits a market that keeps going.
- Inventory is measured in **lots** so γ doesn't depend on quote size.

### Try it yourself
- Implement the original fixed-horizon version (`rolling_horizon=None` already supports it) and plot its quotes near the end of the day.
- Estimate k from the data: for each fill, record its distance from the mid, then fit fill rate ∝ exp(−k·distance).

---

## Part 5: Metrics (`mmsim/metrics.py`)
- **Markout(h)** = side × (mid h steps later − fill price), averaged per share. At h = 0 it's the half-spread you captured. If it *decreases* as h grows, the price tends to move against you after you trade: adverse selection. This is the most important number a real market-making desk watches.
- **Max drawdown:** the largest drop from a running peak.
- **Mean / std of daily PnL across seeds:** a simple Sharpe-like consistency measure.

---

## Part 6: Results (`results/`, `experiments/run_experiments.py`)
Be able to explain each finding in the README in your own words:
1. Why the naive maker's PnL is so noisy (it hits ±50 inventory and is effectively making directional bets).
2. Why its markouts collapse with informed flow (informed trades are one-directional, and it keeps taking the other side).
3. Why skewing helps against adverse selection too (one-sided fills → inventory builds → quotes move away from the informed side).
4. Why γ has a sweet spot (too low = inventory risk, too high = quotes so wide that nothing trades).
5. **The caveat:** A–S quotes tighter at these settings, so some of its advantage is just volume. Bringing this up yourself shows maturity.

---

## Likely interview questions (practice answering out loud)
1. Walk me through your order book's data structures. Why not a sorted list? Why a heap and not a balanced tree? *(A tree, e.g. `sortedcontainers`, also works and makes depth queries easier. The heap is simpler and gives O(1) best price.)*
2. What's the complexity of add, cancel and match?
3. What's lazy deletion and what does it cost? *(Stale heap entries take memory until they reach the top.)*
4. How do you know your matching engine is correct? *(Unit tests for each rule, plus a randomized invariant test: book never crossed, quantity conserved.)*
5. What's adverse selection, and how did you measure it?
6. Derive or explain the reservation price. What does γ do? What does k do?
7. Your naive strategy made money with no informed traders. Why, and why is it still bad? *(Positive mean but huge variance and drawdowns: it's directional gambling.)*
8. What would change in a real market? *(Latency, queue position, fees and rebates, other market makers, non-random-walk prices.)*
9. If you had another week, what would you add?
10. What would you do differently in C++ for speed? *(Fixed price-level arrays indexed by tick, preallocated order pools, no per-order heap allocation, intrusive linked lists.)*

---

## Suggested study plan (about 1 week)
| Day | Do |
|---|---|
| 1 | Part 1. Trace `_match` on paper and read every order book test. |
| 2 | Write the self-trade prevention feature + test yourself. |
| 3 | Parts 2–3. Rerun the benchmark on your machine and read the simulator. |
| 4 | Part 4. Read the A–S paper sections 2–3, and match each formula to the code. |
| 5 | Parts 5–6. Change one parameter and predict the result before running. |
| 6 | Build one extension (estimate k, or two competing makers). |
| 7 | Answer the interview questions out loud with no notes. |

"""
Agent-based market simulation built on top of the OrderBook.

The world
---------
* A hidden "true value" V follows a random walk.
* Liquidity providers (LPs) post limit orders around their *estimate* of V,
  which updates slowly (an exponential moving average). Their orders expire
  after a while. They are what give the book its depth.
* Noise traders send market orders in random directions. They are the
  market maker's best customers: their trades carry no information.
* Informed traders know V exactly. When the book is mispriced relative to V
  they trade against it. Whoever they trade with loses on average; this is
  "adverse selection".
* One market maker (MM) runs a Strategy, quoting a bid and an ask every step.
  It only sees the order book, not V.

Each step, in order: V moves -> LPs update -> expired LP orders cancel ->
new LP orders -> MM re-quotes -> noise and informed traders arrive (shuffled).
"""

from __future__ import annotations

import math
from collections import deque
from dataclasses import dataclass, field
from typing import Optional

import numpy as np

from .orderbook import OrderBook, Side, Trade
from .strategies import QuoteState, Strategy

MM = "mm"


@dataclass
class MarketConfig:
    steps: int = 23_400            # one 6.5h trading day at 1 step = 1 second
    start_price: int = 10_000      # ticks (= $100.00 at $0.01 ticks)
    sigma: float = 0.5             # true-value volatility, ticks per sqrt(step)

    # liquidity providers
    lp_rate: float = 2.0           # new LP orders per step (Poisson mean)
    lp_lag: float = 0.05           # how fast LPs update their estimate of V (0..1)
    lp_min_offset: int = 2         # closest LP quote to their estimate, in ticks
    lp_offset_p: float = 0.35      # extra offset ~ Geometric(p) ticks
    lp_lifetime: int = 40          # steps before an LP order is cancelled
    lp_max_size: int = 10

    # noise traders
    noise_rate: float = 0.25       # market orders per step
    noise_max_size: int = 8

    # informed traders
    informed_rate: float = 0.0     # orders per step (0 = no informed flow)
    informed_edge: float = 1.0     # only trade if at least this many ticks of edge
    informed_max_size: int = 8


@dataclass
class MakerConfig:
    lot_size: int = 5              # shares per quote
    max_inventory: int = 50        # hard limit: stop quoting the side that adds risk
    vol_halflife: int = 500        # steps, for the EWMA volatility estimate
    sigma_init: float = 0.5        # starting volatility estimate


@dataclass
class Fill:
    t: int
    side: int          # +1 MM bought, -1 MM sold
    price: int
    qty: int
    mid: float         # mid just before the step's trading
    counterparty: str  # "noise" | "informed" | "lp"


@dataclass
class RunResult:
    strategy: str
    config: MarketConfig
    mid: np.ndarray          # mid each step
    true_value: np.ndarray
    inventory: np.ndarray    # end of each step
    cash: np.ndarray
    pnl: np.ndarray          # mark-to-mid PnL, in ticks * shares
    bid_quote: np.ndarray    # MM bid each step (nan if not quoting)
    ask_quote: np.ndarray
    fills: list[Fill] = field(default_factory=list)


class Simulation:
    def __init__(self, strategy: Strategy, market: MarketConfig | None = None,
                 maker: MakerConfig | None = None, seed: int = 0) -> None:
        self.strategy = strategy
        self.mc = market or MarketConfig()
        self.mk = maker or MakerConfig()
        self.rng = np.random.default_rng(seed)
        self.book = OrderBook()

        self.true_value = float(self.mc.start_price)
        self.lp_estimate = float(self.mc.start_price)
        self.lp_orders: deque[tuple[int, int]] = deque()   # (expiry step, order_id)

        self.inventory = 0
        self.cash = 0.0
        self.mm_orders: list[int] = []
        self.fills: list[Fill] = []

        self.sigma_est = self.mk.sigma_init
        self._var_alpha = 1 - 0.5 ** (1 / self.mk.vol_halflife)
        self._last_mid: Optional[float] = None
        self._last_trade_price = float(self.mc.start_price)

        self._warm_up()

    # ------------------------------------------------------------------ #
    def run(self) -> RunResult:
        n = self.mc.steps
        mid = np.empty(n)
        tv = np.empty(n)
        inv = np.empty(n)
        cash = np.empty(n)
        bidq = np.full(n, np.nan)
        askq = np.full(n, np.nan)

        for t in range(n):
            self._step_true_value()
            self._step_liquidity_providers(t)

            m = self._reference_mid()
            self._update_vol(m)
            bidq[t], askq[t] = self._requote(t, m)

            self._step_takers(t, m)

            mid[t] = self._reference_mid()
            tv[t] = self.true_value
            inv[t] = self.inventory
            cash[t] = self.cash

        pnl = cash + inv * mid
        return RunResult(self.strategy.name, self.mc, mid, tv, inv, cash, pnl,
                         bidq, askq, self.fills)

    # ------------------------------------------------------------------ #
    # World dynamics
    # ------------------------------------------------------------------ #
    def _warm_up(self) -> None:
        # Seed the book with some LP liquidity so the first steps have a mid.
        for _ in range(int(self.mc.lp_rate * self.mc.lp_lifetime)):
            self._place_lp_order(expiry=int(self.rng.integers(1, self.mc.lp_lifetime + 1)))

    def _step_true_value(self) -> None:
        self.true_value += self.mc.sigma * self.rng.standard_normal()
        self.lp_estimate += self.mc.lp_lag * (self.true_value - self.lp_estimate)

    def _step_liquidity_providers(self, t: int) -> None:
        while self.lp_orders and self.lp_orders[0][0] <= t:
            _, oid = self.lp_orders.popleft()
            self.book.cancel(oid)
        for _ in range(self.rng.poisson(self.mc.lp_rate)):
            self._place_lp_order(expiry=t + self.mc.lp_lifetime)

    def _place_lp_order(self, expiry: int) -> None:
        side = Side.BUY if self.rng.random() < 0.5 else Side.SELL
        offset = self.mc.lp_min_offset + self.rng.geometric(self.mc.lp_offset_p) - 1
        anchor = self.lp_estimate
        price = math.floor(anchor - offset) if side is Side.BUY else math.ceil(anchor + offset)
        qty = int(self.rng.integers(1, self.mc.lp_max_size + 1))
        oid, trades = self.book.add_limit(side, price, qty, owner="lp")
        self._handle_trades(trades, t=-1, mid=anchor)
        if self.book.get_order(oid) is not None:
            self.lp_orders.append((expiry, oid))

    def _step_takers(self, t: int, mid: float) -> None:
        n_noise = self.rng.poisson(self.mc.noise_rate)
        n_inf = self.rng.poisson(self.mc.informed_rate) if self.mc.informed_rate > 0 else 0
        arrivals = ["noise"] * n_noise + ["informed"] * n_inf
        self.rng.shuffle(arrivals)
        for who in arrivals:
            if who == "noise":
                side = Side.BUY if self.rng.random() < 0.5 else Side.SELL
                qty = int(self.rng.integers(1, self.mc.noise_max_size + 1))
                _, trades = self.book.add_market(side, qty, owner="noise")
            else:
                trades = self._informed_order()
            self._handle_trades(trades, t, mid)

    def _informed_order(self) -> list[Trade]:
        """Buy everything priced below V - edge, or sell everything above
        V + edge. Sent as an immediate-or-cancel limit order."""
        v, edge = self.true_value, self.mc.informed_edge
        ask, bid = self.book.best_ask(), self.book.best_bid()
        qty = int(self.rng.integers(1, self.mc.informed_max_size + 1))
        if ask is not None and ask <= v - edge:
            oid, trades = self.book.add_limit(Side.BUY, math.floor(v - edge), qty, owner="informed")
        elif bid is not None and bid >= v + edge:
            oid, trades = self.book.add_limit(Side.SELL, math.ceil(v + edge), qty, owner="informed")
        else:
            return []
        self.book.cancel(oid)  # IOC: don't leave the remainder resting
        return trades

    # ------------------------------------------------------------------ #
    # Market maker
    # ------------------------------------------------------------------ #
    def _reference_mid(self) -> float:
        m = self.book.mid()
        if m is None:
            return self._last_trade_price
        return m

    def _update_vol(self, m: float) -> None:
        if self._last_mid is not None:
            d = m - self._last_mid
            self.sigma_est = math.sqrt((1 - self._var_alpha) * self.sigma_est ** 2
                                       + self._var_alpha * d * d)
        self._last_mid = m

    def _requote(self, t: int, mid_before: float) -> tuple[float, float]:
        # Pull old quotes first so the strategy sees the market without us.
        for oid in self.mm_orders:
            self.book.cancel(oid)
        self.mm_orders.clear()

        m = self._reference_mid()
        state = QuoteState(t, self.mc.steps, m, self.inventory, self.mk.lot_size, self.sigma_est)
        q = self.strategy.quote(state)

        best_bid, best_ask = self.book.best_bid(), self.book.best_ask()
        bid_px = ask_px = math.nan
        lot = self.mk.lot_size

        if q.bid is not None and self.inventory + lot <= self.mk.max_inventory:
            bid_px = math.floor(q.bid)
            if best_ask is not None:
                bid_px = min(bid_px, best_ask - 1)   # stay passive, never cross
            oid, trades = self.book.add_limit(Side.BUY, bid_px, lot, owner=MM)
            self._handle_trades(trades, t, m)
            self.mm_orders.append(oid)
        if q.ask is not None and self.inventory - lot >= -self.mk.max_inventory:
            ask_px = math.ceil(q.ask)
            if best_bid is not None:
                ask_px = max(ask_px, best_bid + 1)
            oid, trades = self.book.add_limit(Side.SELL, ask_px, lot, owner=MM)
            self._handle_trades(trades, t, m)
            self.mm_orders.append(oid)
        return bid_px, ask_px

    def _handle_trades(self, trades: list[Trade], t: int, mid: float) -> None:
        for tr in trades:
            self._last_trade_price = tr.price
            if tr.maker_owner == MM:
                # Our resting order was hit. Aggressor BUY means we sold.
                side = -1 if tr.aggressor_side is Side.BUY else 1
                counterparty = tr.taker_owner
            elif tr.taker_owner == MM:
                side = 1 if tr.aggressor_side is Side.BUY else -1
                counterparty = tr.maker_owner
            else:
                continue
            self.inventory += side * tr.qty
            self.cash -= side * tr.qty * tr.price
            self.fills.append(Fill(t, side, tr.price, tr.qty, mid, counterparty))


def run(strategy: Strategy, market: MarketConfig | None = None,
        maker: MakerConfig | None = None, seed: int = 0) -> RunResult:
    return Simulation(strategy, market, maker, seed).run()

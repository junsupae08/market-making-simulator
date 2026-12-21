"""
Market-making quoting strategies.

A strategy only decides *where* to quote. The simulator handles placing the
orders, tracking fills and inventory, and enforcing inventory limits.

All prices are in ticks, inventory is in shares, time is in simulation steps.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Optional, Protocol


@dataclass
class QuoteState:
    """What the market maker can see when it quotes."""
    t: int                 # current step
    horizon: int           # total steps in the session (T)
    mid: float             # current book mid (ticks), excluding our own quotes
    inventory: int         # shares held (negative = short)
    lot_size: int          # shares per quote
    sigma: float           # estimated volatility, ticks per sqrt(step)


@dataclass
class Quote:
    bid: Optional[float]   # desired bid price (ticks, may be fractional)
    ask: Optional[float]
    reservation: float     # the strategy's "fair value" after inventory skew


class Strategy(Protocol):
    name: str

    def quote(self, s: QuoteState) -> Quote: ...


@dataclass
class SymmetricStrategy:
    """Naive market maker: quote a fixed distance either side of the mid.
    Ignores inventory completely (apart from the simulator's hard limit)."""
    half_spread: float = 2.0
    name: str = "symmetric"

    def quote(self, s: QuoteState) -> Quote:
        return Quote(s.mid - self.half_spread, s.mid + self.half_spread, s.mid)


@dataclass
class LinearSkewStrategy:
    """Symmetric quotes shifted against inventory by a fixed amount per lot.
    A simple, common heuristic between 'naive' and Avellaneda-Stoikov."""
    half_spread: float = 2.0
    skew_per_lot: float = 0.5
    name: str = "linear_skew"

    def quote(self, s: QuoteState) -> Quote:
        r = s.mid - self.skew_per_lot * s.inventory / s.lot_size
        return Quote(r - self.half_spread, r + self.half_spread, r)


@dataclass
class AvellanedaStoikovStrategy:
    """Avellaneda & Stoikov (2008), "High-frequency trading in a limit order book".

    The market maker maximizes expected exponential (CARA) utility of final
    wealth. With mid-price s following a random walk with volatility sigma and
    fill intensity at distance d from the mid  lambda(d) = A * exp(-k d), the
    approximate optimal quotes are:

        reservation price   r = s - q * gamma * sigma^2 * tau
        total spread        delta = gamma * sigma^2 * tau + (2/gamma) * ln(1 + gamma/k)
        bid = r - delta/2,  ask = r + delta/2

    q      inventory (here measured in lots)
    gamma  risk aversion: higher -> skew harder against inventory, wider spread
    k      how fast fill probability decays with distance from the mid
    tau    time remaining (T - t)

    With `rolling_horizon` set, tau is fixed at that many steps instead of
    shrinking to zero at the end of the session. This is the common practical
    variant for markets that don't have a hard "end of day" for the strategy.
    """
    gamma: float = 0.1
    k: float = 1.5
    rolling_horizon: Optional[int] = 100
    name: str = "avellaneda_stoikov"

    def quote(self, s: QuoteState) -> Quote:
        tau = self.rolling_horizon if self.rolling_horizon else max(s.horizon - s.t, 0)
        q = s.inventory / s.lot_size
        var_tau = s.sigma ** 2 * tau
        r = s.mid - q * self.gamma * var_tau
        delta = self.gamma * var_tau + (2.0 / self.gamma) * math.log(1.0 + self.gamma / self.k)
        return Quote(r - delta / 2, r + delta / 2, r)

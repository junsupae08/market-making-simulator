"""Performance and risk metrics for a simulation run."""

from __future__ import annotations

from collections import Counter

import numpy as np

from .simulator import RunResult


def max_drawdown(pnl: np.ndarray) -> float:
    """Largest peak-to-trough drop in the PnL curve (a positive number)."""
    peak = np.maximum.accumulate(pnl)
    return float(np.max(peak - pnl))


def markouts(result: RunResult, horizons=(1, 5, 10, 30, 60, 120)) -> dict[int, float]:
    """Average PnL per share of our fills, measured `h` steps after each fill:

        markout(h) = side * (mid[t + h] - fill_price)

    At h=0 this is the half-spread we captured. If it falls as h grows, the
    price tends to move against us after we trade: that's adverse selection.
    """
    mid = result.mid
    n = len(mid)
    out = {}
    for h in (0, *horizons):
        num = den = 0.0
        for f in result.fills:
            if f.t < 0:
                continue
            ref = f.mid if h == 0 else mid[min(f.t + h, n - 1)]
            num += f.side * (ref - f.price) * f.qty
            den += f.qty
        out[h] = num / den if den else float("nan")
    return out


def summarize(result: RunResult) -> dict:
    pnl = result.pnl
    step_pnl = np.diff(pnl, prepend=0.0)
    volume = sum(f.qty for f in result.fills)
    by_cp = Counter()
    for f in result.fills:
        by_cp[f.counterparty] += f.qty
    mk = markouts(result, horizons=(60,))
    # Sharpe of per-minute PnL changes (60 steps), scaled to a daily figure.
    minute = pnl[59::60]
    minute_ret = np.diff(minute, prepend=0.0)
    sharpe = (minute_ret.mean() / minute_ret.std() * np.sqrt(len(minute_ret))
              if minute_ret.std() > 0 else float("nan"))
    return {
        "strategy": result.strategy,
        "final_pnl": float(pnl[-1]),
        "max_drawdown": max_drawdown(pnl),
        "daily_sharpe": float(sharpe),
        "volume": volume,
        "pnl_per_share": float(pnl[-1] / volume) if volume else float("nan"),
        "spread_capture": mk[0],
        "markout_60": mk[60],
        "mean_abs_inventory": float(np.mean(np.abs(result.inventory))),
        "max_abs_inventory": float(np.max(np.abs(result.inventory))),
        "informed_share": by_cp["informed"] / volume if volume else 0.0,
        "pnl_std_per_step": float(step_pnl.std()),
    }

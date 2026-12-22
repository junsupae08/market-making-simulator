"""Time the C++ kernel against the pandas reference on the same real strategies.

Run from backend/ after the app has downloaded prices once:
    ../.venv/bin/python benchmarks/speed.py
"""

import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import backtest as bt
from app.factors import composite
from app.research import RESEARCH, search_grid
from app.universe import load_universe

COST, LAG, PYTHON_RUNS = 5.0, 1, 18


def main() -> None:
    RESEARCH.initialize(load_universe())
    z, ok, engine = RESEARCH.panel("pit", True)
    first, last = RESEARCH.signal_range(None, None, LAG)
    _, w, reb, q = search_grid(8)
    names = list(z)
    idx = RESEARCH.close.index
    betas = RESEARCH.beta

    pick = np.random.default_rng(0).choice(len(w), PYTHON_RUNS, replace=False)
    fast = engine.sweep(w[pick], reb[pick], q[pick], COST, LAG, True, True, first, last)
    py = []
    for j, i in enumerate(pick):
        p = bt.BacktestParams(
            weights={},
            rebalance_days=int(reb[i]),
            quantile=float(q[i]),
            cost_bps=COST,
            lag=LAG,
            beta_neutral=True,
            start=str(idx[first].date()),
            end=str(idx[last].date()),
        )
        t0 = time.perf_counter()
        score = composite(z, dict(zip(names, w[i], strict=True))).where(ok)
        want = bt.run_portfolio(score, RESEARCH.close, p, betas=betas)["returns"]
        py.append(time.perf_counter() - t0)
        gap = (pd.Series(fast[:, j], idx).loc[want.index] - want).abs().max()
        assert gap < 1e-9, f"the two versions disagree by {gap:.1e}"
        print(f"python {py[-1]:6.2f}s  every {reb[i]:>2}d  largest daily difference {gap:.1e}")

    native = []
    for _ in range(5):
        t0 = time.perf_counter()
        engine.sweep(w, reb, q, COST, LAG, True, True, first, last)
        native.append(time.perf_counter() - t0)
    each = np.median(native) / len(w)
    print(f"python  {np.mean(py):.2f} s per backtest, one thread")
    print(f"c++     {each * 1e3:.2f} ms per backtest, all cores, {len(w)} strategies per sweep")
    print(f"ratio   {np.mean(py) / each:,.0f}x")


if __name__ == "__main__":
    main()

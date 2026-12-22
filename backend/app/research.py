"""Long-history research panel and the overfitting study.

This is separate from the live engine on purpose. The live side tracks today's
constituents and refreshes every minute. This side covers 2009 onwards, includes
companies that have since left the index, and changes once a day.
"""

from __future__ import annotations

import logging
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass
from itertools import combinations
from pathlib import Path

import factorlab_native as native
import numpy as np
import pandas as pd

from . import inference as inf
from .config import BENCHMARK, DATA_DIR
from .data import _download, splice
from .factors import PRICE_FACTORS, compute_price_factors, cross_sectional_z, sector_neutralize
from .membership import Membership, load_changes, rebuild

log = logging.getLogger(__name__)

START = "2009-01-01"  # one year of warm-up before the first signal
FIRST_SIGNAL = "2010-01-04"
FIELDS = ("Close", "Volume")
FORMER_SECTORS = Path(__file__).parent / "static" / "former_sectors.csv"

# Yahoo reuses the tickers of dead companies: its "CPWR" is not Compuware but an
# unrelated penny stock. Real index members trade far more than this, so a stock is
# only tradable while its trailing median dollar volume clears the bar. The check is
# per day because some tickers change hands partway through (SW became Smurfit
# Westrock in 2024).
MIN_DOLLAR_VOLUME = 3e6

# Adjusted-price errors found by checking every member move over 50% by hand.
# Real ones (e.g. MRNA +177% on 2026-08-19, on 199M shares) are left alone.
BAD_RETURNS = [("DHR", "2016-07-05")]  # Fortive spin-off not adjusted

REBALANCE_GRID = (5, 21, 63)
QUANTILE_GRID = (0.1, 0.2)


@dataclass(frozen=True)
class StudyParams:
    max_factors: int = 8
    sector_neutral: bool = True
    beta_neutral: bool = True
    cost_bps: float = 5.0
    lag: int = 1
    placebos: int = 500
    start: str | None = None
    end: str | None = None


def search_grid(max_factors: int) -> tuple[list[dict], np.ndarray, np.ndarray, np.ndarray]:
    """Every equal-weighted combination of up to ``max_factors`` price factors, at
    each rebalance period and bucket size: the search a researcher might run."""
    specs, w, reb, q = [], [], [], []
    for size in range(1, min(max_factors, len(PRICE_FACTORS)) + 1):
        for combo in combinations(range(len(PRICE_FACTORS)), size):
            row = np.zeros(len(PRICE_FACTORS))
            row[list(combo)] = 1.0
            for r in REBALANCE_GRID:
                for quant in QUANTILE_GRID:
                    specs.append(
                        {
                            "factors": [PRICE_FACTORS[i] for i in combo],
                            "rebalance_days": r,
                            "quantile": quant,
                        }
                    )
                    w.append(row)
                    reb.append(r)
                    q.append(quant)
    return specs, np.array(w), np.array(reb, dtype=np.int32), np.array(q)


def search_with_null(
    engine, w, reb, q, cost_bps, p: StudyParams, first: int, last: int, seed: int = 20100104
) -> tuple[np.ndarray, np.ndarray]:
    """Daily returns of every strategy, and their Sharpe ratios on each placebo market.

    The null is "no skill before costs, but the same costs as the real strategy".
    Charging placebos their own costs would be wrong: a shuffled book is better
    diversified, so its volatility is lower and the same cost in dollars takes a much
    bigger bite out of its Sharpe ratio (0.28 against 0.10 here). That pushes the null
    down and makes real strategies look better than they are. So placebos are run
    gross, and each strategy's own cost drag is subtracted from its null.
    """

    def args(cost):
        return (w, reb, q, cost, p.lag, True, p.beta_neutral, first, last)

    window = slice(first + p.lag, last + p.lag + 1)
    net = engine.sweep(*args(cost_bps))[window]
    null = engine.placebo_sharpes(*args(0.0), placebos=p.placebos, seed=seed)
    if cost_bps:
        gross = engine.sweep(*args(0.0))[window]
        null = null - (inf.sharpe(gross) - inf.sharpe(net)) * inf.ANN
    return net, null


class Research:
    def __init__(self):
        self.ready = False
        self.lock = threading.RLock()
        self.close: pd.DataFrame | None = None
        self.bench: pd.Series | None = None
        self.members: Membership | None = None
        self.sectors: pd.Series | None = None
        self.quarantined: list[str] = []
        self.missing: list[str] = []
        self._panels: OrderedDict = OrderedDict()
        self._studies: OrderedDict = OrderedDict()

    # --- data -----------------------------------------------------------------

    def initialize(self, universe: pd.DataFrame) -> None:
        t0 = time.time()
        members = rebuild(set(universe["ticker"]), load_changes(), START)
        prices = self._load_prices(members.tickers())
        self.assemble(prices, members, universe)
        log.info(
            "Research panel: %d days x %d stocks in %.1fs", *self.close.shape, time.time() - t0
        )

    def _load_prices(self, tickers: list[str]) -> dict[str, pd.DataFrame]:
        paths = {f: DATA_DIR / f"research_{f.lower()}.parquet" for f in FIELDS}
        want = [*tickers, BENCHMARK]
        if all(p.exists() for p in paths.values()):
            old = {f: pd.read_parquet(p) for f, p in paths.items()}
            last = old["Close"].index.max()
            if time.time() - paths["Close"].stat().st_mtime < 12 * 3600:
                return old
            start = (last - pd.Timedelta(days=10)).strftime("%Y-%m-%d")
            alive = [
                t for t in want if t in old["Close"] and pd.notna(old["Close"][t].iloc[-5:]).any()
            ]
            new = _download(alive, start=start, interval="1d")
            prices = splice(old, {f: new[f] for f in FIELDS}) if new else old
            added = [t for t in want if t not in old["Close"]]
            if added:
                extra = _download(added, start=START, interval="1d")
                if extra:
                    prices = {f: extra[f].combine_first(prices[f]) for f in FIELDS}
        else:
            got = _download(want, start=START, interval="1d")
            prices = {f: got[f] for f in FIELDS}
        for f, p in paths.items():
            prices[f].to_parquet(p)
        return prices

    def assemble(
        self, prices: dict[str, pd.DataFrame], members: Membership, universe: pd.DataFrame
    ) -> None:
        close, volume = prices["Close"].copy(), prices["Volume"]
        close = close.loc[close[BENCHMARK].notna()]
        bench = close.pop(BENCHMARK)
        close = close.reindex(columns=[t for t in members.tickers() if t in close])
        for t, d in BAD_RETURNS:
            if t in close and pd.Timestamp(d) in close.index:
                i = close.index.get_loc(pd.Timestamp(d))
                j = close.columns.get_loc(t)
                close.iloc[:i, j] *= close.iloc[i, j] / close.iloc[i - 1, j]

        mask = members.mask(close.index, close.columns)
        dollars = (close * volume.reindex_like(close)).rolling(63, min_periods=20).median()
        liquid = dollars >= MIN_DOLLAR_VOLUME
        seen = mask & close.notna() & dollars.notna()
        tradable = seen & liquid
        self.quarantined = sorted(seen.columns[seen.any() & (tradable.sum() < 0.5 * seen.sum())])
        usable = tradable.any()
        close = close.loc[:, usable]

        sectors = universe.set_index("ticker")["sector"]
        former = pd.read_csv(FORMER_SECTORS).set_index("ticker")["sector"]
        sectors = pd.concat([sectors, former[~former.index.isin(sectors.index)]])
        with self.lock:
            self.close, self.bench, self.members = close, bench, members
            self.mask = mask[close.columns]
            self.liquid = liquid[close.columns]
            self.current = close.columns.isin(universe["ticker"])
            self.sectors = sectors.reindex(close.columns).fillna("Unknown")
            self.missing = [t for t in members.tickers() if t not in close.columns]
            self.raw = compute_price_factors(close, bench)
            rets = close.pct_change(fill_method=None).fillna(0.0)
            self.growth = np.ascontiguousarray((1 + rets).cumprod().to_numpy().T)
            self.beta = (-self.raw["low_beta"]).astype(np.float32)
            self._panels.clear()
            self._studies.clear()
            self.ready = True

    def eligible(self, universe: str) -> pd.DataFrame:
        """Which stocks may be traded each day.

        "pit" is the honest answer: index members on that day. "today" applies the
        current constituent list to the whole history, the usual shortcut, and is
        kept so the cost of that shortcut can be measured.
        """
        have = self.close.notna() & self.liquid
        return have & self.mask if universe == "pit" else have & self.current

    def panel(self, universe: str, neutral: bool):
        """(z-scores by factor, eligibility, native engine) for one universe."""
        key = (universe, neutral)
        with self.lock:
            if key in self._panels:
                self._panels.move_to_end(key)
                return self._panels[key]
            ok = self.eligible(universe)
            zs = {}
            for k in PRICE_FACTORS:
                z = cross_sectional_z(self.raw[k].where(ok))
                if neutral:
                    z = sector_neutralize(z, self.sectors)
                zs[k] = z.astype(np.float32)
            cube = np.stack([zs[k].to_numpy() for k in PRICE_FACTORS])
            group = pd.factorize(self.sectors)[0] if neutral else np.zeros(len(self.sectors))
            engine = native.Engine(
                self.growth,
                cube,
                self.beta.to_numpy(),
                ok.to_numpy(np.uint8),
                group.astype(np.int32),
            )
            self._panels[key] = (zs, ok, engine)
            while len(self._panels) > 3:
                self._panels.popitem(last=False)
            return self._panels[key]

    # --- the study ------------------------------------------------------------

    def signal_range(self, start: str | None, end: str | None, lag: int) -> tuple[int, int]:
        idx = self.close.index
        first = int(
            idx.searchsorted(max(pd.Timestamp(start or FIRST_SIGNAL), pd.Timestamp(FIRST_SIGNAL)))
        )
        last = len(idx) - 1 - lag
        if end:
            last = min(last, int(idx.searchsorted(pd.Timestamp(end), side="right")) - 1)
        if last - first < 504:
            raise ValueError("the study needs at least two years of data")
        return first, last

    def study(self, p: StudyParams) -> dict:
        """Run a strategy search, then ask how good its winner would look by luck."""
        with self.lock:
            if p in self._studies:
                return self._studies[p]
        _, _, engine = self.panel("pit", p.sector_neutral)
        specs, w, reb, q = search_grid(p.max_factors)
        first, last = self.signal_range(p.start, p.end, p.lag)
        t0 = time.perf_counter()
        r, placebo = search_with_null(engine, w, reb, q, p.cost_bps, p, first, last)
        engine_s = time.perf_counter() - t0

        window = slice(first + p.lag, last + p.lag + 1)
        sr_daily = inf.sharpe(r)
        sr = sr_daily * inf.ANN
        n = len(specs)
        best = int(sr.argmax())
        rb = r[:, best]
        sizes = np.unique(np.geomspace(1, n, 40).round().astype(int))
        null_curve = inf.expected_best_of(placebo, sizes)
        null_best = placebo.max(axis=1)
        n_eff = inf.effective_trials(r)
        years = len(r) / 252
        bar = float(np.quantile(null_best, 0.95))
        cv = inf.pbo(r)
        dates = self.close.index[window]
        equity = np.cumprod(1 + rb)
        median_placebo = float(np.median(null_best))
        top = np.argsort(-sr)[:12]
        hist_lo = float(min(sr.min(), placebo.min())) - 0.05
        hist_hi = float(max(sr.max(), placebo.max())) + 0.05
        edges = np.linspace(hist_lo, hist_hi, 49)
        out = {
            "params": p.__dict__,
            "start": dates[0],
            "end": dates[-1],
            "years": years,
            "trials": n,
            "backtests": n * (p.placebos + (2 if p.cost_bps else 1)),
            "engine_seconds": engine_s,
            "best": {
                **specs[best],
                "sharpe": sr[best],
                "cagr": float(equity[-1] ** (1 / years) - 1),
                "t_naive": inf.newey_west_t(rb),
                "p_naive": 1 - inf.probabilistic_sharpe(rb),
                "se": inf.sharpe_se(rb) * inf.ANN,
            },
            "top": [{**specs[i], "sharpe": sr[i]} for i in top],
            "curve": [
                {
                    "n": int(s),
                    "real": float(a),
                    "lo": float(lo),
                    "mid": float(mid),
                    "hi": float(hi),
                }
                for s, a, lo, mid, hi in zip(
                    sizes,
                    inf.expected_best_of(sr, sizes),
                    *np.quantile(null_curve, [0.05, 0.5, 0.95], axis=0),
                    strict=True,
                )
            ],
            "histogram": {
                "edges": edges,
                "real": np.histogram(sr, edges)[0] / n,
                "placebo": np.histogram(placebo, edges)[0] / placebo.size,
            },
            "null_best": {
                "values": np.sort(null_best),
                "median": median_placebo,
                "q95": bar,
            },
            "tests": {
                "placebo_p": float((1 + (null_best >= sr[best]).sum()) / (1 + p.placebos)),
                "n_eff": n_eff,
                "dsr_all": inf.deflated_sharpe(rb, n, sr_daily.std(ddof=1)),
                "dsr_eff": inf.deflated_sharpe(rb, n_eff, sr_daily.std(ddof=1)),
                **inf.spa(r),
                "pbo": cv["pbo"],
                "pbo_splits": cv["splits"],
                "prob_oos_loss": cv["prob_oos_loss"],
            },
            "cscv": {
                "slope": cv["slope"],
                "intercept": cv["intercept"],
                "mean_is": float(cv["is_sharpe"].mean()),
                "mean_oos": float(cv["oos_sharpe"].mean()),
                "rank_hist": np.histogram(cv["rank"], np.linspace(0, 1, 21))[0] / cv["splits"],
                "points": np.column_stack([cv["is_sharpe"], cv["oos_sharpe"]])[
                    :: max(1, cv["splits"] // 400)
                ],
            },
            # A true Sharpe this high would clear the 5% bar 80% of the time.
            "detectable": bar + 0.84 / np.sqrt(years),
        }
        with self.lock:
            self._studies[p] = out
            while len(self._studies) > 24:
                self._studies.popitem(last=False)
        return out


RESEARCH = Research()

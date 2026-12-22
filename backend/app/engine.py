"""Application state: data loading, live refresh loop, and analytics on top."""

from __future__ import annotations

import hashlib
import json
import logging
import re
import threading
import time
from dataclasses import replace
from datetime import UTC, datetime

import numpy as np
import pandas as pd

from . import backtest as bt
from . import inference as inf
from .config import BENCHMARK, DATA_DIR, IDLE_REFRESH_SECONDS, LIVE_REFRESH_SECONDS
from .data import PriceStore, intraday
from .factors import (
    DEFAULT_WEIGHTS,
    FACTOR_KEYS,
    PRICE_FACTORS,
    composite,
    compute_price_factors,
    cross_sectional_z,
    fundamental_factors,
    rsi,
    sector_neutralize,
)
from .fundamentals import Fundamentals
from .ledger import Ledger, performance, session_close, shuffle_within
from .market import market_status
from .research import FIRST_SIGNAL, RESEARCH, StudyParams
from .universe import load_universe

log = logging.getLogger(__name__)

STUDY_VERSION = 2  # bump when the study's method changes, to drop cached results


def _clean(x):
    """Recursively convert numpy/pandas scalars and NaN to JSON-safe values."""
    if isinstance(x, dict):
        return {k: _clean(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [_clean(v) for v in x]
    if isinstance(x, (np.floating, float)):
        f = float(x)
        return f if np.isfinite(f) else None
    if isinstance(x, (np.integer,)):
        return int(x)
    if isinstance(x, (np.bool_,)):
        return bool(x)
    if isinstance(x, np.ndarray):
        return _clean(x.tolist())
    if isinstance(x, pd.Timestamp):
        return x.strftime("%Y-%m-%d")
    return x


def _series_points(s: pd.Series, digits: int = 6) -> list:
    s = s.dropna()
    return [[d.strftime("%Y-%m-%d"), round(float(v), digits)] for d, v in s.items()]


class Engine:
    def __init__(self):
        self.status = "starting"
        self.message = "Starting up"
        self.version = 0
        self.updated_at: str | None = None
        self.error: str | None = None
        self.universe: pd.DataFrame | None = None
        self.store: PriceStore | None = None
        self.fund = Fundamentals()
        self.lock = threading.RLock()
        self._stop = threading.Event()
        # computed state
        self.close = None
        self.bench = None
        self.raw: dict[str, pd.DataFrame] = {}
        self.z: dict[bool, dict[str, pd.DataFrame]] = {}
        self.fund_raw: dict[str, pd.Series] = {}
        self.fund_z: dict[bool, dict[str, pd.Series]] = {}
        self.snapshot_rows: list[dict] = []
        self.overview: dict = {}
        self.score_pct: pd.DataFrame | None = None
        self._factor_ic_cache: dict = {}
        self._bias: tuple | None = None
        self._study_lock = threading.Lock()
        self.ledger = Ledger()

    def start(self) -> None:
        threading.Thread(target=self._run, name="engine", daemon=True).start()

    @property
    def stopping(self) -> bool:
        return self._stop.is_set()

    def stop(self) -> None:
        self._stop.set()

    def _run(self) -> None:
        try:
            self.message = "Loading S&P 500 constituents"
            self.universe = load_universe()
            self.status = "loading"
            self.message = (
                f"Loading price history for {len(self.universe)} stocks (first run takes ~1-2 min)"
            )
            self.store = PriceStore(self.universe["ticker"].tolist())
            self.store.initialize()
            self.message = "Computing factors"
            self.recompute()
            self.status = "ready"
            self.message = "Live"
            self.record_books()
            for name, target in (
                ("fundamentals", self._fundamentals_loop),
                ("research", self._research_loop),
            ):
                threading.Thread(target=target, name=name, daemon=True).start()
        except Exception as exc:  # pragma: no cover
            log.exception("Startup failed")
            self.status = "error"
            self.error = str(exc)
            self.message = f"Startup failed: {exc}"
            return
        self._live_loop()

    def _live_loop(self) -> None:
        last_persist = time.time()
        while not self._stop.is_set():
            ms = market_status()
            delay = (
                LIVE_REFRESH_SECONDS
                if ms["state"] in ("open", "pre", "post")
                else IDLE_REFRESH_SECONDS
            )
            if self._stop.wait(delay):
                return
            try:
                self.store.refresh_live()
                self.recompute()
                self.record_books()
                if time.time() - last_persist > 600:
                    self.store.persist()
                    last_persist = time.time()
            except Exception:
                log.exception("Live refresh failed")

    def _fundamentals_loop(self) -> None:
        while not self._stop.is_set():
            if self.fund.stale or len(self.fund.data) < 0.9 * len(self.universe):

                def prog(done, total):
                    self.message = f"Live · fetching fundamentals {done}/{total}"

                try:
                    self.fund.refresh(self.universe["ticker"].tolist(), on_progress=prog)
                    self.message = "Live"
                    self.recompute()
                except Exception:
                    log.exception("Fundamentals refresh failed")
            if self._stop.wait(3600):
                return

    def _research_loop(self) -> None:
        while not self._stop.is_set():
            try:
                RESEARCH.initialize(self.universe)
                self._factor_ic_cache = {}
                self.study(StudyParams())  # warm the page people open first
            except Exception:
                log.exception("Research panel failed")
            if self._stop.wait(12 * 3600):
                return

    @property
    def sectors(self) -> pd.Series:
        return self.universe.set_index("ticker")["sector"]

    def recompute(self) -> None:
        t0 = time.time()
        snap = self.store.snapshot()
        tickers = [t for t in self.universe["ticker"] if t in snap["Close"].columns]
        close = snap["Close"][tickers]
        close = close.loc[:, close.notna().sum() > 30]
        tickers = list(close.columns)
        bench = snap["Close"][BENCHMARK].reindex(close.index)
        raw = compute_price_factors(close, bench)
        sectors = self.sectors.reindex(tickers)
        z_raw = {k: cross_sectional_z(v) for k, v in raw.items()}
        z_neu = {k: sector_neutralize(v, sectors) for k, v in z_raw.items()}
        fund_raw = fundamental_factors(self.fund.data, tickers)
        fz_raw = {k: _zs(v) for k, v in fund_raw.items()}
        fz_neu = {k: _sector_neutral_series(v, sectors) for k, v in fz_raw.items()}

        # default-weight composite percentile history (price factors only)
        pw = {k: DEFAULT_WEIGHTS[k] for k in PRICE_FACTORS}
        comp = composite(z_neu, pw)
        score_pct = comp.rank(axis=1, pct=True)

        with self.lock:
            self.close = close
            self.bench = bench
            self.ohlcv = {f: snap[f] for f in snap}
            self.raw = raw
            self.z = {False: z_raw, True: z_neu}
            self.fund_raw = fund_raw
            self.fund_z = {False: fz_raw, True: fz_neu}
            self.score_pct = score_pct
            self._build_snapshot(snap, tickers)
            self.version += 1
            self.updated_at = datetime.now(UTC).isoformat(timespec="seconds")
        log.info("Recomputed factors for %d tickers in %.1fs", len(tickers), time.time() - t0)

    def _build_snapshot(self, snap: dict, tickers: list[str]) -> None:
        close, vol = self.close, snap["Volume"][tickers].reindex(self.close.index)
        last = close.iloc[-1]
        prev = close.iloc[-2]

        def ret_n(n):
            return last / close.iloc[-1 - n] - 1 if len(close) > n else last * np.nan

        ytd_base = close[close.index.year < close.index[-1].year]
        ytd = last / ytd_base.iloc[-1] - 1 if len(ytd_base) else last * np.nan
        sma50 = close.iloc[-50:].mean()
        sma200 = close.iloc[-200:].mean()
        hi52 = close.iloc[-252:].max()
        lo52 = close.iloc[-252:].min()
        vol20 = vol.iloc[-21:-1].mean()
        rsi14 = rsi(close.iloc[-300:]).iloc[-1]
        logret = np.log(close.iloc[-64:]).diff()
        rvol = logret.std() * np.sqrt(252)
        u = self.universe.set_index("ticker")

        rows = []
        for t in tickers:
            f = self.fund.get(t)
            raw_vals = {k: _f(self.raw[k][t].iloc[-1]) for k in PRICE_FACTORS}
            raw_vals.update({k: _f(self.fund_raw[k].get(t)) for k in self.fund_raw})
            z_r = {k: _f(self.z[False][k][t].iloc[-1]) for k in PRICE_FACTORS}
            z_r.update({k: _f(self.fund_z[False][k].get(t)) for k in self.fund_z[False]})
            z_n = {k: _f(self.z[True][k][t].iloc[-1]) for k in PRICE_FACTORS}
            z_n.update({k: _f(self.fund_z[True][k].get(t)) for k in self.fund_z[True]})
            mc = _f(f.get("market_cap"))
            rows.append(
                {
                    "ticker": t,
                    "name": u.at[t, "name"],
                    "sector": u.at[t, "sector"],
                    "industry": u.at[t, "industry"],
                    "price": _f(last[t]),
                    "chg_1d": _f(last[t] / prev[t] - 1),
                    "chg_5d": _f(ret_n(5)[t]),
                    "chg_1m": _f(ret_n(21)[t]),
                    "chg_3m": _f(ret_n(63)[t]),
                    "chg_ytd": _f(ytd[t]),
                    "chg_1y": _f(ret_n(252)[t]),
                    "volume": _f(vol[t].iloc[-1]),
                    "rel_volume": _f(vol[t].iloc[-1] / vol20[t]) if vol20[t] else None,
                    "dollar_volume": _f(vol20[t] * last[t]),
                    "market_cap": mc,
                    "pe": _f(f.get("pe")),
                    "forward_pe": _f(f.get("forward_pe")),
                    "dividend_yield": _f(f.get("dividend_yield")),
                    "rsi": _f(rsi14[t]),
                    "volatility": _f(rvol[t]),
                    "above_50": bool(last[t] > sma50[t]),
                    "above_200": bool(last[t] > sma200[t]),
                    "pct_from_high": _f(last[t] / hi52[t] - 1),
                    "pct_from_low": _f(last[t] / lo52[t] - 1),
                    "raw": raw_vals,
                    "z": z_r,
                    "zn": z_n,
                }
            )
        self.snapshot_rows = rows
        df = pd.DataFrame(rows)
        n = len(df)
        bench_last = self.bench.dropna()
        spy = {
            "price": _f(bench_last.iloc[-1]),
            "chg_1d": _f(bench_last.iloc[-1] / bench_last.iloc[-2] - 1),
            "chg_ytd": _f(
                bench_last.iloc[-1]
                / bench_last[bench_last.index.year < bench_last.index[-1].year].iloc[-1]
                - 1
            )
            if (bench_last.index.year < bench_last.index[-1].year).any()
            else None,
        }
        weights = df["market_cap"].fillna(df["dollar_volume"] * 50)
        df["_w"] = weights
        sectors = []
        for s, g in df.groupby("sector"):
            w = g["_w"].fillna(0)
            ws = w.sum() or 1
            sectors.append(
                {
                    "sector": s,
                    "count": len(g),
                    "market_cap": _f(g["market_cap"].sum()),
                    **{
                        k: _f((g[k].fillna(0) * w).sum() / ws)
                        for k in ("chg_1d", "chg_5d", "chg_1m", "chg_ytd")
                    },
                    "breadth_200": _f(g["above_200"].mean()),
                }
            )
        movers = df.dropna(subset=["chg_1d"]).sort_values("chg_1d")
        cols = ["ticker", "name", "sector", "price", "chg_1d", "rel_volume"]
        self.overview = _clean(
            {
                "as_of": close.index[-1].strftime("%Y-%m-%d"),
                "count": n,
                "spy": spy,
                "breadth": {
                    "advancers": int((df["chg_1d"] > 0).sum()),
                    "decliners": int((df["chg_1d"] < 0).sum()),
                    "above_50": _f(df["above_50"].mean()),
                    "above_200": _f(df["above_200"].mean()),
                    "new_highs": int((df["pct_from_high"] >= -0.005).sum()),
                    "new_lows": int((df["pct_from_low"] <= 0.005).sum()),
                    "median_chg": _f(df["chg_1d"].median()),
                    "ew_chg": _f(df["chg_1d"].mean()),
                },
                "sectors": sorted(sectors, key=lambda s: -(s["market_cap"] or 0)),
                "gainers": movers.tail(10).iloc[::-1][cols].to_dict("records"),
                "losers": movers.head(10)[cols].to_dict("records"),
                "unusual_volume": df.dropna(subset=["rel_volume"])
                .sort_values("rel_volume")
                .tail(10)
                .iloc[::-1][cols]
                .to_dict("records"),
                "tiles": df[
                    [
                        "ticker",
                        "name",
                        "sector",
                        "industry",
                        "price",
                        "chg_1d",
                        "chg_5d",
                        "chg_1m",
                        "chg_ytd",
                        "_w",
                    ]
                ]
                .rename(columns={"_w": "weight"})
                .to_dict("records"),
                "breadth_history": self._breadth_history(),
            }
        )

    def _breadth_history(self) -> list:
        c = self.close.iloc[-260:]
        full = self.close.iloc[-460:]
        sma = full.rolling(200, min_periods=180).mean().iloc[-260:]
        pct = (c > sma).where(sma.notna()).mean(axis=1)
        ew = c.pct_change(fill_method=None).mean(axis=1).fillna(0)
        ew_eq = (1 + ew).cumprod()
        b = self.bench.reindex(c.index)
        b = b / b.iloc[0]
        return [[d.strftime("%Y-%m-%d"), _f(pct[d]), _f(ew_eq[d]), _f(b[d])] for d in c.index]

    def status_dict(self) -> dict:
        ms = market_status()
        return _clean(
            {
                "status": self.status,
                "message": self.message,
                "error": self.error,
                "version": self.version,
                "updated_at": self.updated_at,
                "market": ms,
                "as_of": self.close.index[-1].strftime("%Y-%m-%d")
                if self.close is not None
                else None,
                "universe_size": len(self.close.columns) if self.close is not None else None,
                "fundamentals_coverage": len(self.fund.data),
                "research_ready": RESEARCH.ready,
                "history_start": self.close.index[0].strftime("%Y-%m-%d")
                if self.close is not None
                else None,
            }
        )

    def screener(self) -> dict:
        return _clean(
            {
                "as_of": self.overview.get("as_of"),
                "version": self.version,
                "rows": self.snapshot_rows,
            }
        )

    def stock(self, ticker: str, rng: str = "2y") -> dict | None:
        ticker = ticker.upper()
        with self.lock:
            if ticker not in self.close.columns:
                return None
            o = self.ohlcv
            df = pd.DataFrame(
                {
                    "open": o["Open"][ticker],
                    "high": o["High"][ticker],
                    "low": o["Low"][ticker],
                    "close": o["Close"][ticker],
                    "volume": o["Volume"][ticker],
                }
            ).dropna(subset=["close"])
            pct_hist = self.score_pct[ticker]
            row = next(r for r in self.snapshot_rows if r["ticker"] == ticker)
            sector = row["sector"]
            peers = [
                r
                for r in self.snapshot_rows
                if r["industry"] == row["industry"] and r["ticker"] != ticker
            ]
            if len(peers) < 4:
                peers = [
                    r for r in self.snapshot_rows if r["sector"] == sector and r["ticker"] != ticker
                ]
            pct_tbl = {}
            for k in PRICE_FACTORS:
                pct_tbl[k] = _f(self.raw[k].iloc[-1].rank(pct=True).get(ticker))
            for k, s in self.fund_raw.items():
                pct_tbl[k] = _f(s.rank(pct=True).get(ticker))
            bench = self.bench
        c = df["close"]
        ind = pd.DataFrame(
            {
                "sma20": c.rolling(20).mean(),
                "sma50": c.rolling(50).mean(),
                "sma200": c.rolling(200).mean(),
                "bb_up": c.rolling(20).mean() + 2 * c.rolling(20).std(),
                "bb_dn": c.rolling(20).mean() - 2 * c.rolling(20).std(),
                "rsi": rsi(c),
            }
        )
        ema12, ema26 = c.ewm(span=12, adjust=False).mean(), c.ewm(span=26, adjust=False).mean()
        ind["macd"] = ema12 - ema26
        ind["macd_signal"] = ind["macd"].ewm(span=9, adjust=False).mean()
        ind["macd_hist"] = ind["macd"] - ind["macd_signal"]
        years = {"6m": 0.5, "1y": 1, "2y": 2, "5y": 5, "max": 100}.get(rng, 2)
        cutoff = df.index[-1] - pd.DateOffset(months=int(years * 12))
        sel = df.index >= cutoff
        bars = [
            {
                "t": d.strftime("%Y-%m-%d"),
                "o": _f(r.open),
                "h": _f(r.high),
                "l": _f(r.low),
                "c": _f(r.close),
                "v": _f(r.volume),
            }
            for d, r in df[sel].iterrows()
        ]
        indicators = {k: _series_points(ind[k][sel], 4) for k in ind.columns}
        # relative performance vs SPY over 1y
        r1 = c.iloc[-253:] / c.iloc[-253]
        b1 = bench.reindex(r1.index) / bench.reindex(r1.index).iloc[0]
        rets = c.pct_change(fill_method=None).iloc[-252:]
        br = bench.pct_change(fill_method=None).reindex(rets.index)
        beta = (
            float(np.cov(rets.fillna(0), br.fillna(0))[0, 1] / br.var()) if br.var() > 0 else None
        )
        corr = float(rets.corr(br))
        fund = self.fund.get(ticker)
        return _clean(
            {
                "ticker": ticker,
                "info": {k: v for k, v in row.items() if k not in ("raw", "z", "zn")},
                "raw": row["raw"],
                "z": row["z"],
                "zn": row["zn"],
                "percentiles": pct_tbl,
                "fundamentals": fund,
                "bars": bars,
                "indicators": indicators,
                "score_history": _series_points(pct_hist.iloc[-504:], 4),
                "relative": [[d.strftime("%Y-%m-%d"), _f(r1[d]), _f(b1[d])] for d in r1.index],
                "risk": {
                    "beta_1y": beta,
                    "corr_spy_1y": corr,
                    "vol_1y": _f(rets.std() * np.sqrt(252)),
                    "max_dd_1y": _f((c.iloc[-252:] / c.iloc[-252:].cummax() - 1).min()),
                },
                "peers": [
                    {
                        k: p[k]
                        for k in (
                            "ticker",
                            "name",
                            "price",
                            "chg_1d",
                            "chg_1m",
                            "chg_1y",
                            "market_cap",
                        )
                    }
                    | {"z": p["z"], "zn": p["zn"]}
                    for p in peers[:15]
                ],
            }
        )

    def intraday(self, ticker: str) -> dict:
        df = intraday(ticker.upper())
        pts = (
            [
                {
                    "t": int(ts.tz_localize(None).timestamp()),
                    "o": _f(r["Open"]),
                    "h": _f(r["High"]),
                    "l": _f(r["Low"]),
                    "c": _f(r["Close"]),
                    "v": _f(r["Volume"]),
                }
                for ts, r in df.iterrows()
            ]
            if not df.empty
            else []
        )
        return {"ticker": ticker.upper(), "bars": pts}

    def _bt_inputs(self, p: bt.BacktestParams):
        w = {k: float(v) for k, v in p.weights.items() if k in PRICE_FACTORS and v}
        if not w:
            raise ValueError(
                "Give at least one price-based factor a non-zero weight "
                "(value and quality can't be backtested)."
            )
        if not RESEARCH.ready:
            raise ValueError("The research panel is still loading; try again in a minute.")
        zs, ok, kernel = RESEARCH.panel(p.universe, p.sector_neutral)
        return w, zs, ok, kernel

    def run_backtest(self, p: bt.BacktestParams) -> dict:
        w, zs, ok, kernel = self._bt_inputs(p)
        close, bench = RESEARCH.close, RESEARCH.bench
        p = replace(p, weights=w, start=max(p.start or FIRST_SIGNAL, FIRST_SIGNAL))
        score = composite(zs, w).where(ok)
        res = bt.run_native(kernel, score.notna(), PRICE_FACTORS, p)
        r = res["returns"]
        spy_r = bench.pct_change(fill_method=None).reindex(r.index).fillna(0)
        ew_r = close.pct_change(fill_method=None).where(ok.shift(1, fill_value=False))
        ew_r = ew_r.mean(axis=1).reindex(r.index).fillna(0)
        ppy = 252 / p.rebalance_days
        fwd = bt.forward_returns(close, p.rebalance_days, p.lag)
        rd = [d for d in res["rebalance_dates"] if d in fwd.index]
        rd_ic = [d for d in rd if fwd.loc[d].notna().sum() >= 20]
        ic = bt.rank_ic(score, fwd, rd_ic)
        quant = bt.quantile_returns(score, fwd, rd_ic, 5, ppy)
        turnover = res["turnover"]
        stats = bt.perf_stats(r, spy_r)
        stats["avg_turnover"] = float(turnover["turnover"].mean()) if len(turnover) else None
        stats["annual_turnover"] = (
            float(turnover["turnover"].mean() * ppy) if len(turnover) else None
        )
        stats["cost_drag"] = float((res["gross_returns"] - r).sum() / max(len(r) / 252, 1e-9))
        x = r.to_numpy()
        stats["sharpe_se"] = inf.sharpe_se(x) * inf.ANN
        stats["t_stat"] = inf.newey_west_t(x)
        stats["years"] = len(r) / 252
        stats["rebalances"] = len(res["rebalance_dates"])
        last_h = res["holdings"][-1] if res["holdings"] else {"long": [], "short": [], "date": None}
        out = {
            "params": {**p.__dict__, "weights": w},
            "stats": stats,
            "gross_stats": bt.perf_stats(res["gross_returns"]),
            "benchmark_stats": {"spy": bt.perf_stats(spy_r), "equal_weight": bt.perf_stats(ew_r)},
            "equity": [
                [d.strftime("%Y-%m-%d"), round(a, 5), round(b, 5), round(c, 5)]
                for d, a, b, c in zip(
                    r.index,
                    (1 + r).cumprod(),
                    (1 + spy_r).cumprod(),
                    (1 + ew_r).cumprod(),
                    strict=True,
                )
            ],
            "drawdown": _series_points(bt.drawdown_series(r), 5),
            "rolling_sharpe": _series_points(bt.rolling_sharpe(r), 3),
            "monthly": bt.monthly_table(r),
            "ic": {"series": _series_points(ic, 4), "summary": bt.ic_summary(ic, ppy)},
            "quantiles": quant,
            "factor_ic": self.factor_ic_table(p),
            "last_holdings": {
                "date": last_h["date"],
                "long": last_h["long"],
                "short": last_h["short"],
            },
            "turnover": [
                [d.strftime("%Y-%m-%d"), round(float(t), 4)]
                for d, t in zip(turnover.get("date", []), turnover.get("turnover", []), strict=True)
            ],
        }
        return _clean(out)

    def factor_ic_table(self, p: bt.BacktestParams) -> list[dict]:
        key = (p.universe, p.sector_neutral, p.rebalance_days, p.lag, p.start, p.end)
        if key in self._factor_ic_cache:
            return self._factor_ic_cache[key]
        zs, _, _ = RESEARCH.panel(p.universe, p.sector_neutral)
        fwd = bt.forward_returns(RESEARCH.close, p.rebalance_days, p.lag)
        valid = fwd.notna().sum(axis=1) >= 20
        if p.start:
            valid &= fwd.index >= pd.Timestamp(p.start)
        if p.end:
            valid &= fwd.index <= pd.Timestamp(p.end)
        dates = fwd.index[valid][:: p.rebalance_days]
        ppy = 252 / p.rebalance_days
        rows = []
        for k in PRICE_FACTORS:
            ic = bt.rank_ic(zs[k], fwd, dates)
            s = bt.ic_summary(ic, ppy)
            rows.append({"factor": k, **s})
        self._factor_ic_cache[key] = rows
        return rows

    def walk_forward(self, p: bt.BacktestParams, split: str) -> dict:
        """Fit factor weights by in-sample IC information ratio, test out of sample."""
        # Embargo: the last training signal's forward-return window must end
        # before the test period starts, or the fit sees test-period returns.
        idx = RESEARCH.close.index
        pos = int(idx.searchsorted(pd.Timestamp(split))) - (p.rebalance_days + p.lag)
        if pos < 500:
            raise ValueError("split date leaves too little training history")
        train_end = idx[pos].strftime("%Y-%m-%d")
        train = bt.BacktestParams(**{**p.__dict__, "start": p.start, "end": train_end})
        table = self.factor_ic_table(train)
        irs = {r["factor"]: (r["ir"] or 0.0) for r in table}
        # keep factors with |t| > 1 in-sample; weight ∝ IC IR (sign preserved)
        tstats = {r["factor"]: (r["t_stat"] or 0.0) for r in table}
        raw_w = {k: v for k, v in irs.items() if abs(tstats[k]) > 1.0}
        if not raw_w:
            best = max(irs, key=lambda k: abs(irs[k]))
            raw_w = {best: irs[best]}
        scale = max(abs(v) for v in raw_w.values()) or 1.0
        fitted = {k: round(v / scale, 2) for k, v in raw_w.items()}
        ins = self.run_backtest(
            bt.BacktestParams(**{**p.__dict__, "weights": fitted, "end": split})
        )
        oos = self.run_backtest(
            bt.BacktestParams(**{**p.__dict__, "weights": fitted, "start": split})
        )
        return _clean(
            {
                "split": split,
                "fitted_weights": {k: fitted.get(k, 0.0) for k in PRICE_FACTORS},
                "train_ic": table,
                "in_sample": {"stats": ins["stats"], "equity": ins["equity"]},
                "out_of_sample": oos,
            }
        )

    # --- research -------------------------------------------------------------

    def study(self, p: StudyParams) -> dict:
        if not RESEARCH.ready:
            raise ValueError("The research panel is still loading; try again in a minute.")
        close = RESEARCH.close
        key = hashlib.sha256(
            f"{STUDY_VERSION}|{p}|{close.index[-1]}|{close.shape}".encode()
        ).hexdigest()[:16]
        path = DATA_DIR / "studies" / f"{key}.json"
        with self._study_lock:  # one at a time: a study already uses every core
            if path.exists():
                return json.loads(path.read_text())
            out = _clean(RESEARCH.study(p))
            path.parent.mkdir(exist_ok=True)
            path.write_text(json.dumps(out))
            return out

    def survivorship(self) -> dict:
        """The same strategies on the real index and on today's list applied to the past."""
        if not RESEARCH.ready:
            raise ValueError("The research panel is still loading; try again in a minute.")
        if self._bias and self._bias[0] is RESEARCH.close:
            return self._bias[1]
        books = [
            ("Equal weight, all members", None),
            ("Momentum 12-1", {"mom_12_1": 1.0}),
            ("52-week high", {"high_52w": 1.0}),
            ("1-month reversal", {"reversal_1m": 1.0}),
            ("Low volatility", {"low_vol": 1.0}),
        ]
        rows, curves = [], {}
        rets = RESEARCH.close.pct_change(fill_method=None)
        for name, w in books:
            row = {"name": name}
            for u in ("pit", "today"):
                zs, ok, kernel = RESEARCH.panel(u, False)
                if w is None:
                    r = rets.where(ok.shift(1, fill_value=False)).mean(axis=1)[FIRST_SIGNAL:]
                    curves[u] = (1 + r).cumprod()
                else:
                    p = bt.BacktestParams(
                        weights=w, mode="long_only", sector_neutral=False, start=FIRST_SIGNAL
                    )
                    can_score = composite(zs, w).where(ok).notna()
                    r = bt.run_native(kernel, can_score, PRICE_FACTORS, p)["returns"]
                st = bt.perf_stats(r)
                row[u] = {"cagr": st["cagr"], "sharpe": st["sharpe"]}
            rows.append(row)
        spy = (1 + RESEARCH.bench.pct_change(fill_method=None)[FIRST_SIGNAL:]).cumprod()
        weekly = curves["pit"].index[::5]
        out = _clean(
            {
                "rows": rows,
                "curve": [[d, curves["pit"][d], curves["today"][d], spy[d]] for d in weekly],
            }
        )
        self._bias = (RESEARCH.close, out)
        return out

    def data_quality(self) -> dict:
        """What the point-in-time panel covers and, more usefully, what it doesn't."""
        if not RESEARCH.ready:
            raise ValueError("The research panel is still loading; try again in a minute.")
        m, ok = RESEARCH.members, RESEARCH.eligible("pit")
        iv = m.intervals
        years = []
        for y, days in ok.groupby(ok.index.year):
            if y < 2010:
                continue
            members = np.mean([len(m.on(d)) for d in days.index[::21]])
            start, end = pd.Timestamp(y, 1, 1), pd.Timestamp(y + 1, 1, 1)
            years.append(
                {
                    "year": y,
                    "members": members,
                    "covered": days.sum(axis=1).mean(),
                    "joined": int(((iv["start"] >= start) & (iv["start"] < end)).sum()),
                    "left": int(((iv["end"] >= start) & (iv["end"] < end)).sum()),
                }
            )
        ever = iv[iv["end"] > pd.Timestamp(FIRST_SIGNAL)]["ticker"].unique()
        now = set(self.universe["ticker"])
        return _clean(
            {
                "years": years,
                "ever_members": len(ever),
                "still_members": len([t for t in ever if t in now]),
                "events_ok": m.reconciled,
                "events_bad": len(m.unreconciled),
                "unreconciled": m.unreconciled,
                "recycled": RESEARCH.quarantined,
                "missing": [t for t in RESEARCH.missing if t in set(ever)],
                "days": len(ok),
                "stocks": ok.shape[1],
                "price_points": int(RESEARCH.close.notna().sum().sum()),
            }
        )

    # --- forward test ---------------------------------------------------------

    def live_score(self, spec: dict) -> pd.Series:
        """Scores for today, using every factor: value and quality have no history to
        backtest on, which makes a forward test the only fair way to judge them."""
        with self.lock:
            zs = {k: v.iloc[[-1]] for k, v in self.z[spec["sector_neutral"]].items()}
            day = self.close.index[-1]
            for k, v in self.fund_z[spec["sector_neutral"]].items():
                zs[k] = v.to_frame(day).T.reindex(columns=self.close.columns)
        score = composite(zs, spec["weights"]).iloc[0]
        if spec.get("shuffle_seed") is not None:
            score = shuffle_within(score, self.sectors, spec["shuffle_seed"])
        return score

    def register(self, spec: dict) -> dict:
        weights = {k: float(v) for k, v in spec["weights"].items() if v and k in FACTOR_KEYS}
        if not weights:
            raise ValueError("Give at least one factor a non-zero weight.")
        sid = re.sub(r"[^a-z0-9]+", "-", spec["name"].lower()).strip("-")
        if not sid:
            raise ValueError("The name needs at least one letter or digit.")
        self.ledger.register({**spec, "id": sid, "weights": weights})
        self.record_books()
        return self.forward()

    def record_books(self) -> int:
        """Write any book that is due, but only from a finished session."""
        with self.lock:
            sessions = self.close.index
            betas = -self.raw["low_beta"].iloc[-1]
        day = sessions[-1]
        if datetime.now(UTC) < session_close(day) + pd.Timedelta(minutes=20):
            return 0
        n = 0
        for sid, spec in self.ledger.strategies().items():
            needs_fundamentals = any(spec["weights"].get(k) for k in ("value", "quality"))
            if needs_fundamentals and len(self.fund.data) < 0.9 * len(self.universe):
                continue
            if not self.ledger.due(sid, spec, sessions):
                continue
            w = bt.target_weights(
                self.live_score(spec),
                spec["quantile"],
                "long_short",
                betas if spec["beta_neutral"] else None,
            )
            self.ledger.append(
                "book",
                {
                    "id": sid,
                    "signal_date": day.strftime("%Y-%m-%d"),
                    "weights": {t: round(float(v), 6) for t, v in w.sort_index().items()},
                },
            )
            n += 1
        return n

    def forward(self) -> dict:
        with self.lock:
            close, bench = self.close, self.bench
        rows = []
        for sid, spec in self.ledger.strategies().items():
            books = self.ledger.books(sid)
            r = performance(books, close, spec["cost_bps"])
            eq = (1 + r).cumprod()
            last = books[-1] if books else None
            enough = len(r) >= 20
            rows.append(
                {
                    **spec,
                    "books": [
                        {k: b[k] for k in ("signal_date", "time", "seq", "hash")} for b in books
                    ],
                    "days": max(len(r) - 1, 0),
                    "total_return": eq.iloc[-1] - 1 if len(r) else None,
                    "sharpe": bt.perf_stats(r)["sharpe"] if enough else None,
                    "sharpe_se": inf.sharpe_se(r.to_numpy()) * inf.ANN if enough else None,
                    "equity": _series_points(eq, 5),
                    "long": _top(last, 1),
                    "short": _top(last, -1),
                }
            )
        return _clean({"strategies": rows, "chain": self.ledger.verify(), "as_of": bench.index[-1]})


def _top(book: dict | None, side: int) -> list[str]:
    if not book:
        return []
    return [t for t, w in book["weights"].items() if w * side > 0]


def _f(x):
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if np.isfinite(v) else None


def _zs(s: pd.Series) -> pd.Series:
    from .factors import _z_series

    return _z_series(s)


def _sector_neutral_series(s: pd.Series, sectors: pd.Series) -> pd.Series:
    return s - s.groupby(sectors.reindex(s.index)).transform("mean")


ENGINE = Engine()
__all__ = ["ENGINE", "Engine", "FACTOR_KEYS"]

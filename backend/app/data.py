"""Price store: daily OHLCV panels for the universe, cached as parquet.

Panels are wide DataFrames (index = trading dates, columns = tickers).
Prices are split/dividend adjusted (yfinance ``auto_adjust=True``).
During market hours Yahoo's daily bar for "today" updates in real time,
so a live refresh just re-downloads the last few daily bars and merges them.
"""

from __future__ import annotations

import logging
import threading
from datetime import UTC, datetime, timedelta

import numpy as np
import pandas as pd
import yfinance as yf

from .config import BENCHMARK, DATA_DIR, HISTORY_YEARS

log = logging.getLogger(__name__)

FIELDS = ("Open", "High", "Low", "Close", "Volume")
CHUNK = 100


def _download(tickers: list[str], **kwargs) -> dict[str, pd.DataFrame]:
    """Download OHLCV for many tickers in chunks; returns {field: wide frame}."""
    out: dict[str, list[pd.DataFrame]] = {f: [] for f in FIELDS}
    for i in range(0, len(tickers), CHUNK):
        chunk = tickers[i : i + CHUNK]
        raw = yf.download(
            chunk,
            auto_adjust=True,
            progress=False,
            group_by="column",
            threads=True,
            **kwargs,
        )
        if raw is None or raw.empty:
            continue
        if not isinstance(raw.columns, pd.MultiIndex):  # single ticker
            raw.columns = pd.MultiIndex.from_product([raw.columns, chunk])
        for f in FIELDS:
            if f in raw.columns.get_level_values(0):
                out[f].append(raw[f])
    frames = {}
    for f, parts in out.items():
        if parts:
            df = pd.concat(parts, axis=1)
            df.index = pd.DatetimeIndex(df.index).tz_localize(None).normalize()
            df = df.loc[:, ~df.columns.duplicated()]
            frames[f] = df.sort_index()
    return frames


def splice(old: dict[str, pd.DataFrame], new: dict[str, pd.DataFrame]) -> dict[str, pd.DataFrame]:
    """Append freshly downloaded bars to cached ones without creating fake returns.

    Adjusted prices are restated backwards at every split and dividend, so new
    bars can be on a different scale from the cache. Where the two overlap, the
    ratio on the first shared day is the restatement, and the cached history is
    multiplied by it before merging.
    """
    a, b = old["Close"], new["Close"]
    cols = a.columns.intersection(b.columns)
    days = a.index.intersection(b.index)
    out = dict(old)
    if len(days) and len(cols):
        both = a.loc[days, cols].notna() & b.loc[days, cols].notna()
        first = both.idxmax().where(both.any())
        ratio = pd.Series(1.0, index=a.columns)
        for t, d in first.dropna().items():
            ratio[t] = b.at[d, t] / a.at[d, t]
        ratio = ratio.where((ratio - 1).abs() > 1e-6, 1.0)
        for f in ("Open", "High", "Low", "Close"):
            if f in out:
                out[f] = out[f].mul(ratio.reindex(out[f].columns).fillna(1.0), axis=1)
        if "Volume" in out:  # share counts move the other way, but only for splits
            split = ratio.where((ratio - 1).abs() > 0.15, 1.0)
            out["Volume"] = out["Volume"].div(
                split.reindex(out["Volume"].columns).fillna(1.0), axis=1
            )
    for f, df in new.items():
        out[f] = df.combine_first(out[f]).sort_index() if f in out else df
    return out


class PriceStore:
    def __init__(self, tickers: list[str]):
        self.tickers = sorted(set(tickers) | {BENCHMARK})
        self.panels: dict[str, pd.DataFrame] = {}
        self.lock = threading.RLock()
        self.last_live_update: datetime | None = None

    def _path(self, field: str):
        return DATA_DIR / f"prices_{field.lower()}.parquet"

    def _load_cache(self) -> bool:
        if not all(self._path(f).exists() for f in FIELDS):
            return False
        self.panels = {f: pd.read_parquet(self._path(f)) for f in FIELDS}
        return True

    def _save_cache(self) -> None:
        with self.lock:
            for f, df in self.panels.items():
                df.to_parquet(self._path(f))

    def _merge(self, new: dict[str, pd.DataFrame]) -> None:
        with self.lock:
            if not new:
                return
            self.panels = splice(self.panels, new) if self.panels else dict(new)

    def initialize(self) -> None:
        """Load cache, top it up, and backfill tickers missing from the cache."""
        cached = self._load_cache()
        if not cached:
            log.info(
                "No price cache; downloading %d years for %d tickers",
                HISTORY_YEARS,
                len(self.tickers),
            )
            self.panels = _download(self.tickers, period=f"{HISTORY_YEARS}y", interval="1d")
            self._save_cache()
            return
        have = set(self.panels["Close"].columns)
        missing = [t for t in self.tickers if t not in have]
        if missing:
            log.info("Backfilling %d new tickers", len(missing))
            self._merge(_download(missing, period=f"{HISTORY_YEARS}y", interval="1d"))
        last = self.panels["Close"].index.max()
        start = (last - timedelta(days=7)).strftime("%Y-%m-%d")
        log.info("Updating prices from %s", start)
        self._merge(_download(self.tickers, start=start, interval="1d"))
        self._trim()
        self._save_cache()

    def refresh_live(self) -> None:
        """Pull the latest daily bars (today's bar is live during the session)."""
        new = _download(self.tickers, period="5d", interval="1d")
        if new:
            self._merge(new)
            self.last_live_update = datetime.now(UTC)

    def persist(self) -> None:
        self._save_cache()

    def _trim(self) -> None:
        with self.lock:
            cutoff = pd.Timestamp.today() - pd.DateOffset(years=HISTORY_YEARS)
            for f in list(self.panels):
                self.panels[f] = self.panels[f].loc[self.panels[f].index >= cutoff]

    def panel(self, field: str) -> pd.DataFrame:
        with self.lock:
            return self.panels[field].copy()

    def snapshot(self) -> dict[str, pd.DataFrame]:
        with self.lock:
            close = self.panels["Close"]
            # Drop rows where almost nothing traded (e.g. a stray partial row).
            good = close.notna().mean(axis=1) > 0.5
            return {f: df.loc[good].copy() for f, df in self.panels.items()}


_intraday_cache: dict[str, tuple[float, pd.DataFrame]] = {}


def intraday(ticker: str, ttl: float = 60.0) -> pd.DataFrame:
    """5-minute bars for the most recent session(s) of one ticker."""
    import time

    hit = _intraday_cache.get(ticker)
    if hit and time.time() - hit[0] < ttl:
        return hit[1]
    df = yf.download(
        ticker, period="5d", interval="5m", auto_adjust=True, progress=False, prepost=False
    )
    if isinstance(df.columns, pd.MultiIndex):
        df.columns = df.columns.get_level_values(0)
    if not df.empty:
        idx = pd.DatetimeIndex(df.index)
        if idx.tz is None:
            idx = idx.tz_localize("UTC")
        df.index = idx.tz_convert("America/New_York")
        last_day = df.index.date.max()
        df = df[df.index.date == last_day]
    _intraday_cache[ticker] = (time.time(), df)
    return df


def safe_float(x) -> float | None:
    try:
        f = float(x)
    except (TypeError, ValueError):
        return None
    return None if not np.isfinite(f) else f

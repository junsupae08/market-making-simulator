"""Point-in-time S&P 500 membership, rebuilt from the published change log.

Start from today's constituents and walk the log backwards: undo each addition
and restore each removal. The result says who was in the index on any past date,
which is what a backtest needs to avoid picking from a list of future winners.

Two things make this messier than it sounds. Companies change ticker without
leaving the index, so the log and today's list disagree about names (``RENAMES``).
And the log is hand-maintained, so some events can't be reconciled; those are
counted and reported instead of being silently dropped.
"""

from __future__ import annotations

import io
import logging
import re
import time
from dataclasses import dataclass, field

import numpy as np
import pandas as pd
import requests

from .config import DATA_DIR

log = logging.getLogger(__name__)

URL = "https://en.wikipedia.org/wiki/Historical_components_of_the_S%26P_500"
CACHE = DATA_DIR / "index_changes.csv"
MAX_AGE_S = 7 * 24 * 3600

# (ticker in the change log, last date it meant this company) -> ticker used now.
# The date matters because tickers get reused: IR was Ingersoll-Rand (now TT)
# until 2020 and has been a different Ingersoll Rand since.
RENAMES: dict[str, tuple[str, str]] = {
    "SATS": ("2026-12-31", "ECHO"),
    "CDAY": ("2024-01-31", "DAY"),
    "FLT": ("2024-03-24", "CPAY"),
    "RE": ("2023-07-09", "EG"),
    "UA-C": ("2016-12-06", "UA"),
    "FB": ("2022-06-08", "META"),
    "KORS": ("2018-12-31", "CPRI"),
    "DLPH": ("2017-12-04", "APTV"),
    "JOYG": ("2011-12-05", "JOY"),
    "IR": ("2020-02-28", "TT"),
    "PCLN": ("2018-02-26", "BKNG"),
    "HRS": ("2019-06-28", "LHX"),
    "COG": ("2021-10-01", "CTRA"),
    "JEC": ("2019-12-09", "J"),
    "TSO": ("2017-07-31", "ANDV"),
    "LUK": ("2018-05-23", "JEF"),
    "GPS": ("2024-08-21", "GAP"),
    "ADS": ("2022-04-03", "BFH"),
    "JDSU": ("2015-08-03", "VIAV"),
    "FBHS": ("2022-12-14", "FBIN"),
    "HFC": ("2022-03-14", "DINO"),
    "FII": ("2020-01-31", "FHI"),
    "SAI": ("2013-09-26", "LDOS"),
    "WYN": ("2018-05-31", "TNL"),
    "WLTW": ("2022-01-09", "WTW"),
    "CCE": ("2016-05-27", "CCEP"),
}


def _norm(t) -> str | None:
    if not isinstance(t, str) or not t.strip() or t.strip() in {"-", "—"}:
        return None
    return re.sub(r"[^A-Z0-9-]", "", t.strip().upper().replace(".", "-")) or None


def canonical(ticker: str, date: pd.Timestamp) -> str:
    until, now = RENAMES.get(ticker, (None, ticker))
    return now if until is not None and date <= pd.Timestamp(until) else ticker


def fetch_changes() -> pd.DataFrame:
    html = requests.get(URL, headers={"User-Agent": "Mozilla/5.0 (factorlab)"}, timeout=20).text
    raw = pd.read_html(io.StringIO(html))[0]
    raw.columns = ["date", "added", "added_name", "removed", "removed_name", "reason", "refs"]
    return parse_changes(raw)


def parse_changes(raw: pd.DataFrame) -> pd.DataFrame:
    df = pd.DataFrame(
        {
            "date": pd.to_datetime(raw["date"], errors="coerce", format="mixed"),
            "added": raw["added"].map(_norm),
            "added_name": raw["added_name"],
            "removed": raw["removed"].map(_norm),
            "removed_name": raw["removed_name"],
            "reason": raw["reason"],
        }
    )
    return df.dropna(subset=["date"]).sort_values("date").reset_index(drop=True)


def load_changes() -> pd.DataFrame:
    fresh = CACHE.exists() and time.time() - CACHE.stat().st_mtime < MAX_AGE_S
    if not fresh:
        try:
            df = fetch_changes()
            if len(df) < 300:
                raise ValueError(f"suspiciously short change log ({len(df)})")
            df.to_csv(CACHE, index=False)
        except Exception as exc:
            if not CACHE.exists():
                raise
            log.warning("Change log refresh failed (%s); using cache", exc)
    return pd.read_csv(CACHE, parse_dates=["date"]).astype({"added": object, "removed": object})


@dataclass
class Membership:
    """Index membership as half-open intervals [start, end) per ticker."""

    intervals: pd.DataFrame  # ticker, start, end
    reconciled: int
    unreconciled: list[dict] = field(default_factory=list)

    def tickers(self) -> list[str]:
        return sorted(self.intervals["ticker"].unique())

    def on(self, date) -> set[str]:
        d = pd.Timestamp(date)
        iv = self.intervals
        return set(iv.loc[(iv["start"] <= d) & (d < iv["end"]), "ticker"])

    def mask(self, index: pd.DatetimeIndex, columns: pd.Index) -> pd.DataFrame:
        """Boolean (date x ticker) panel: was this ticker in the index that day?"""
        out = np.zeros((len(index), len(columns)), dtype=bool)
        pos = {t: j for j, t in enumerate(columns)}
        for t, a, b in self.intervals.itertuples(index=False):
            if t in pos:
                out[index.searchsorted(a) : index.searchsorted(b), pos[t]] = True
        return pd.DataFrame(out, index=index, columns=columns)


def rebuild(current: set[str], changes: pd.DataFrame, since: str) -> Membership:
    """Walk the change log backwards from ``current`` to ``since``."""
    floor = pd.Timestamp(since)
    far = pd.Timestamp.max.normalize()
    ends = {t: far for t in current}  # open membership spells, keyed by ticker
    spells: list[tuple] = []
    bad: list[dict] = []
    ok = 0
    ev = changes[changes["date"] >= floor].sort_values("date", ascending=False, kind="stable")

    def clean(x, d):
        return canonical(x, d) if isinstance(x, str) and x else None

    for d, day in ev.groupby("date", sort=False):
        adds = [t for t in (clean(x, d) for x in day["added"]) if t]
        drops = [t for t in (clean(x, d) for x in day["removed"]) if t]
        for t in adds:
            if t in ends:
                spells.append((t, d, ends.pop(t)))
                ok += 1
            else:
                bad.append({"date": d, "ticker": t, "event": "added"})
        for t in drops:
            if t in ends:
                bad.append({"date": d, "ticker": t, "event": "removed"})
            else:
                ends[t] = d
                ok += 1
    spells += [(t, floor, e) for t, e in ends.items()]
    iv = pd.DataFrame(spells, columns=["ticker", "start", "end"])
    iv = iv[iv["start"] < iv["end"]].sort_values(["ticker", "start"]).reset_index(drop=True)
    return Membership(iv, ok, bad)

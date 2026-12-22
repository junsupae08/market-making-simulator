"""S&P 500 constituent list, scraped from Wikipedia and cached locally."""

from __future__ import annotations

import io
import logging
import time

import pandas as pd
import requests

from .config import DATA_DIR, UNIVERSE_LIMIT

log = logging.getLogger(__name__)

WIKI_URL = "https://en.wikipedia.org/wiki/List_of_S%26P_500_companies"
CACHE = DATA_DIR / "universe.csv"
MAX_AGE_S = 7 * 24 * 3600


def _fetch() -> pd.DataFrame:
    html = requests.get(
        WIKI_URL, headers={"User-Agent": "Mozilla/5.0 (sp500-factor-lab)"}, timeout=20
    ).text
    raw = pd.read_html(io.StringIO(html))[0]
    df = pd.DataFrame(
        {
            "ticker": raw["Symbol"].str.strip().str.replace(".", "-", regex=False),
            "name": raw["Security"].str.strip(),
            "sector": raw["GICS Sector"].str.strip(),
            "industry": raw["GICS Sub-Industry"].str.strip(),
            "hq": raw["Headquarters Location"].astype(str).str.strip(),
            "date_added": raw["Date added"].astype(str).str.strip(),
        }
    )
    return df.drop_duplicates("ticker").sort_values("ticker").reset_index(drop=True)


def load_universe(force: bool = False) -> pd.DataFrame:
    fresh = CACHE.exists() and (time.time() - CACHE.stat().st_mtime) < MAX_AGE_S
    if force or not fresh:
        try:
            df = _fetch()
            if len(df) < 400:
                raise ValueError(f"suspiciously short constituent list ({len(df)})")
            df.to_csv(CACHE, index=False)
            log.info("Fetched %d S&P 500 constituents", len(df))
        except Exception as exc:  # network down -> fall back to cache
            if not CACHE.exists():
                raise
            log.warning("Constituent refresh failed (%s); using cache", exc)
    df = pd.read_csv(CACHE)
    if UNIVERSE_LIMIT:
        df = df.head(UNIVERSE_LIMIT)
    return df

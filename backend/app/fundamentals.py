"""Snapshot fundamentals (market cap, valuation, profitability) per ticker.

These are *current* values only, with no point-in-time history, so the value and
quality factors built from them affect today's rankings but are left out of
backtests. Using today's fundamentals in a historical simulation would be
look-ahead bias.
"""

from __future__ import annotations

import json
import logging
import time
from concurrent.futures import ThreadPoolExecutor

import yfinance as yf

from .config import DATA_DIR, FUNDAMENTALS_MAX_AGE_HOURS, FUNDAMENTALS_WORKERS

log = logging.getLogger(__name__)

CACHE = DATA_DIR / "fundamentals.json"
KEYS = {
    "marketCap": "market_cap",
    "trailingPE": "pe",
    "forwardPE": "forward_pe",
    "priceToBook": "pb",
    "returnOnEquity": "roe",
    "profitMargins": "profit_margin",
    "grossMargins": "gross_margin",
    "revenueGrowth": "revenue_growth",
    "earningsGrowth": "earnings_growth",
    "debtToEquity": "debt_to_equity",
    "dividendYield": "dividend_yield",
    "beta": "beta",
    "shortPercentOfFloat": "short_pct_float",
    "targetMeanPrice": "target_price",
    "recommendationMean": "analyst_rating",
    "numberOfAnalystOpinions": "num_analysts",
    "fullTimeEmployees": "employees",
    "longBusinessSummary": "summary",
    "website": "website",
}


def _fetch_one(ticker: str) -> tuple[str, dict | None]:
    for attempt in range(3):
        try:
            info = yf.Ticker(ticker).info or {}
            rec = {v: info.get(k) for k, v in KEYS.items()}
            if rec.get("summary") and len(rec["summary"]) > 700:
                rec["summary"] = rec["summary"][:700].rsplit(" ", 1)[0] + "…"
            return ticker, rec
        except Exception as exc:  # rate limits etc.
            time.sleep(1.5 * (attempt + 1))
            err = exc
    log.debug("fundamentals failed for %s: %s", ticker, err)
    return ticker, None


class Fundamentals:
    def __init__(self):
        self.data: dict[str, dict] = {}
        self.fetched_at: float = 0.0
        if CACHE.exists():
            try:
                blob = json.loads(CACHE.read_text())
                self.data = blob.get("data", {})
                self.fetched_at = blob.get("fetched_at", 0.0)
            except Exception:
                pass

    @property
    def stale(self) -> bool:
        return (time.time() - self.fetched_at) > FUNDAMENTALS_MAX_AGE_HOURS * 3600

    def refresh(self, tickers: list[str], on_progress=None) -> None:
        missing_first = sorted(tickers, key=lambda t: t in self.data)
        done = 0
        with ThreadPoolExecutor(FUNDAMENTALS_WORKERS) as pool:
            for t, rec in pool.map(_fetch_one, missing_first):
                done += 1
                if rec is not None:
                    self.data[t] = rec
                if on_progress and done % 50 == 0:
                    on_progress(done, len(tickers))
        self.fetched_at = time.time()
        CACHE.write_text(json.dumps({"fetched_at": self.fetched_at, "data": self.data}))
        log.info("Fundamentals refreshed for %d/%d tickers", len(self.data), len(tickers))

    def get(self, ticker: str) -> dict:
        return self.data.get(ticker, {})

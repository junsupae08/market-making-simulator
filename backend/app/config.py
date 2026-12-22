"""Runtime configuration (overridable with environment variables)."""

from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = Path(os.environ.get("FACTORLAB_DATA_DIR", ROOT / "data"))
DATA_DIR.mkdir(parents=True, exist_ok=True)

FRONTEND_DIST = ROOT / "frontend" / "dist"

# Tracked in git on purpose: committing it timestamps the forward-test records.
LEDGER_PATH = Path(os.environ.get("FACTORLAB_LEDGER", ROOT / "ledger" / "ledger.jsonl"))

# Set on a public deployment so visitors can't write to the ledger.
READ_ONLY = os.environ.get("FACTORLAB_READ_ONLY", "") == "1"

# Years of daily history to keep. 1 year is warm-up for 12-month factors,
# the rest is usable backtest history.
HISTORY_YEARS = int(os.environ.get("FACTORLAB_HISTORY_YEARS", "7"))

# How often to pull intraday-updated daily bars while the market is open / closed.
LIVE_REFRESH_SECONDS = int(os.environ.get("FACTORLAB_LIVE_REFRESH", "60"))
IDLE_REFRESH_SECONDS = int(os.environ.get("FACTORLAB_IDLE_REFRESH", "900"))

# Fundamentals are slow to fetch (one request per ticker); refresh daily.
FUNDAMENTALS_MAX_AGE_HOURS = 24
FUNDAMENTALS_WORKERS = 8

BENCHMARK = "SPY"

# Set FACTORLAB_UNIVERSE_LIMIT=60 for a fast dev/demo boot with a subset of tickers.
UNIVERSE_LIMIT = int(os.environ.get("FACTORLAB_UNIVERSE_LIMIT", "0")) or None

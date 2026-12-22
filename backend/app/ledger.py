"""Forward-test ledger: predictions written down before the outcome is known.

A backtest can be tuned until it looks good. A record made in advance can't be, as
long as nobody can edit it later. Each line of the ledger stores the SHA-256 of the
line before it, so changing or removing an old entry breaks every hash after it.

What this does not prove: whoever holds the file could rewrite all of it and re-hash
the lot. Committing the file to a public git repo is what pins the head hash in time.

Record types
  register  a strategy's full specification and a one-line hypothesis
  book      target weights for one rebalance, using data up to `signal_date`
"""

from __future__ import annotations

import hashlib
import json
import threading
from datetime import UTC, datetime, timedelta
from pathlib import Path

import numpy as np
import pandas as pd

from .config import LEDGER_PATH
from .market import CLOSE, EARLY_CLOSE, EARLY_CLOSES, ET, is_trading_day

GENESIS = "0" * 64
MAX_STRATEGIES = 20


def _digest(body: dict) -> str:
    blob = json.dumps(body, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(blob.encode()).hexdigest()


def session_close(day) -> datetime:
    d = pd.Timestamp(day).date()
    return datetime.combine(d, EARLY_CLOSE if d.isoformat() in EARLY_CLOSES else CLOSE, ET)


def next_session(day) -> pd.Timestamp:
    d = pd.Timestamp(day).date() + timedelta(days=1)
    while not is_trading_day(d):
        d += timedelta(days=1)
    return pd.Timestamp(d)


def recordable(day, now: datetime) -> bool:
    """Books for `day` may be written once its close is final and before the next
    close, when they fill. A computer that wakes up with old prices is too late."""
    return session_close(day) + timedelta(minutes=20) <= now < session_close(next_session(day))


class Ledger:
    def __init__(self, path: Path = LEDGER_PATH):
        self.path = Path(path)
        self.lock = threading.RLock()

    def records(self) -> list[dict]:
        with self.lock:
            if not self.path.exists():
                return []
            return [json.loads(x) for x in self.path.read_text().splitlines() if x.strip()]

    def append(self, kind: str, payload: dict, now: datetime | None = None) -> dict:
        with self.lock:
            rec = self.records()
            body = {
                "seq": len(rec),
                "time": (now or datetime.now(UTC)).astimezone(UTC).isoformat(timespec="seconds"),
                "kind": kind,
                "payload": payload,
                "prev": rec[-1]["hash"] if rec else GENESIS,
            }
            body["hash"] = _digest(body)
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with self.path.open("a") as f:
                f.write(json.dumps(body, sort_keys=True, separators=(",", ":")) + "\n")
            return body

    def verify(self) -> dict:
        """Recompute the chain, and check that no book was written after the fact."""
        prev = GENESIS
        records = self.records()
        for i, r in enumerate(records):
            body = {k: v for k, v in r.items() if k != "hash"}
            if r.get("prev") != prev or r.get("seq") != i or _digest(body) != r.get("hash"):
                return {"ok": False, "records": len(records), "bad_seq": i, "why": "hash mismatch"}
            if r["kind"] == "book":
                deadline = session_close(next_session(r["payload"]["signal_date"]))
                if datetime.fromisoformat(r["time"]) >= deadline:
                    return {"ok": False, "records": len(records), "bad_seq": i, "why": "late book"}
            prev = r["hash"]
        return {"ok": True, "records": len(records), "head": prev}

    def strategies(self) -> dict[str, dict]:
        return {
            r["payload"]["id"]: {**r["payload"], "registered": r["time"], "seq": r["seq"]}
            for r in self.records()
            if r["kind"] == "register"
        }

    def books(self, sid: str) -> list[dict]:
        return [
            {**r["payload"], "time": r["time"], "seq": r["seq"], "hash": r["hash"]}
            for r in self.records()
            if r["kind"] == "book" and r["payload"]["id"] == sid
        ]

    def register(self, spec: dict, now: datetime | None = None) -> dict:
        with self.lock:
            have = self.strategies()
            if spec["id"] in have:
                raise ValueError(f"a strategy called {spec['name']!r} is already registered")
            if len(have) >= MAX_STRATEGIES:
                raise ValueError(f"the ledger is limited to {MAX_STRATEGIES} strategies")
            return self.append("register", spec, now)

    def due(self, sid: str, spec: dict, sessions: pd.DatetimeIndex) -> bool:
        """Is a new book due at the latest completed session?"""
        books = self.books(sid)
        if not books:
            return True
        last = pd.Timestamp(books[-1]["signal_date"])
        return int((sessions > last).sum()) >= spec["rebalance_days"]


def performance(books: list[dict], close: pd.DataFrame, cost_bps: float) -> pd.Series:
    """Daily net returns of a series of recorded books, each filled at the close of
    the session after its signal. Weights drift between rebalances."""
    out: dict[pd.Timestamp, float] = {}
    held = pd.Series(dtype=float)
    fills = []
    for b in books:
        later = close.index[close.index > pd.Timestamp(b["signal_date"])]
        if len(later):
            fills.append((later[0], pd.Series(b["weights"], dtype=float)))
    for k, (day, w) in enumerate(fills):
        end = fills[k + 1][0] if k + 1 < len(fills) else close.index[-1]
        names = w.index.union(held.index)
        turnover = (
            (w.reindex(names, fill_value=0.0) - held.reindex(names, fill_value=0.0)).abs().sum()
        )
        out[day] = out.get(day, 0.0) - turnover * cost_bps * 1e-4
        px = close.loc[day:end].reindex(columns=w.index).ffill()
        path = (px / px.iloc[0]).fillna(1.0)
        equity = 1 + (path - 1) @ w
        for d, r in equity.pct_change().iloc[1:].items():
            out[d] = out.get(d, 0.0) + float(r)
        held = w * path.iloc[-1] / equity.iloc[-1]
    return pd.Series(out, dtype=float).sort_index()


def shuffle_within(score: pd.Series, groups: pd.Series, seed: int) -> pd.Series:
    """Deal the scores out at random inside each sector. The order depends only on the
    seed and the ticker, so the control keeps its picks from one book to the next."""
    s = score.dropna().sort_index()
    out = s.copy()
    for _, names in s.groupby(groups.reindex(s.index)).groups.items():
        key = [hashlib.sha256(f"{seed}:{t}".encode()).hexdigest() for t in names]
        donors = np.asarray(names)[np.argsort(key)]
        out[names] = s[donors].to_numpy()
    return out

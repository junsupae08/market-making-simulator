import json
from datetime import UTC, datetime

import numpy as np
import pandas as pd
import pytest

from app.ledger import (
    Ledger,
    next_session,
    performance,
    recordable,
    session_close,
    shuffle_within,
)

SPEC = {"id": "a", "name": "A", "weights": {"mom_12_1": 1.0}, "rebalance_days": 2}
FRIDAY_NIGHT = datetime(2026, 12, 19, 2, 0, tzinfo=UTC)


def book(day, **weights):
    return {"id": "a", "signal_date": day, "weights": weights}


@pytest.fixture
def ledger(tmp_path):
    led = Ledger(tmp_path / "l.jsonl")
    led.register(SPEC, FRIDAY_NIGHT)
    led.append("book", book("2026-12-18", X=1.0, Y=-1.0), FRIDAY_NIGHT)
    return led


def test_chain_verifies_and_survives_reload(ledger):
    assert ledger.verify()["ok"]
    assert Ledger(ledger.path).verify() == ledger.verify()


@pytest.mark.parametrize("line", [0, 1])
def test_editing_history_is_detected(ledger, line):
    lines = ledger.path.read_text().splitlines()
    rec = json.loads(lines[line])
    rec["payload"]["weights"] = {"X": 2.0}
    lines[line] = json.dumps(rec)
    ledger.path.write_text("\n".join(lines) + "\n")
    v = ledger.verify()
    assert not v["ok"] and v["bad_seq"] == line


def test_deleting_a_record_is_detected(ledger):
    ledger.append("book", book("2026-12-22", X=1.0), datetime(2026, 12, 23, 2, tzinfo=UTC))
    lines = ledger.path.read_text().splitlines()
    ledger.path.write_text("\n".join([lines[0], lines[2]]) + "\n")
    assert not ledger.verify()["ok"]


def test_a_backdated_book_is_rejected(ledger):
    """The hashes are fine, but it was written after its own fill."""
    ledger.append("book", book("2026-12-01", X=1.0), datetime(2026, 12, 21, tzinfo=UTC))
    v = ledger.verify()
    assert not v["ok"] and v["why"] == "late book"


def test_books_are_only_written_between_the_close_and_the_fill():
    def at(day, hour):
        return datetime(2026, 12, day, hour, tzinfo=UTC)  # the close is 21:00 UTC

    assert not recordable("2026-12-21", at(21, 21))
    assert recordable("2026-12-21", at(21, 22))
    assert recordable("2026-12-21", at(22, 20))
    assert not recordable("2026-12-21", at(22, 21))


def test_sessions_skip_weekends_and_holidays():
    assert next_session("2026-12-24") == pd.Timestamp("2026-12-28")
    assert session_close("2026-12-24").hour == 13


def test_rebalance_cadence(ledger):
    days = pd.DatetimeIndex(["2026-12-18", "2026-12-21"])
    assert not ledger.due("a", SPEC, days)
    assert ledger.due("a", SPEC, days.append(pd.DatetimeIndex(["2026-12-22"])))


def test_performance_starts_the_day_after_the_fill():
    idx = pd.bdate_range("2026-12-14", periods=5)
    close = pd.DataFrame({"X": [10, 20, 22, 22, 11.0], "Y": [10, 10, 10, 9, 9.0]}, index=idx)
    r = performance([book("2026-12-14", X=1.0, Y=-1.0)], close, cost_bps=10)
    # X doubled before the fill on day 2; the ledger must not get credit for it.
    assert list(r.index) == list(idx[1:])
    np.testing.assert_allclose(r.iloc[0], -2 * 10e-4)
    np.testing.assert_allclose(r.iloc[1], 0.10)
    np.testing.assert_allclose((1 + r.iloc[1:]).prod(), 1 + (11 / 20 - 1) - (9 / 10 - 1))


def test_shuffle_keeps_sectors_and_is_stable():
    s = pd.Series(np.arange(12.0), index=[f"T{i:02d}" for i in range(12)])
    g = pd.Series(["a"] * 6 + ["b"] * 6, index=s.index)
    out = shuffle_within(s, g, 1)
    assert set(out[:6]) == set(s[:6]) and set(out[6:]) == set(s[6:])
    assert not out.equals(s)
    pd.testing.assert_series_equal(out, shuffle_within(s, g, 1))

import numpy as np
import pandas as pd

from app.data import splice
from app.membership import canonical, rebuild


def changes(*rows):
    df = pd.DataFrame(rows, columns=["date", "added", "removed"])
    return df.assign(date=pd.to_datetime(df["date"]))


def test_membership_is_rebuilt_backwards():
    log = changes(
        ("2015-03-02", "NEW", "OLD"),
        ("2018-06-01", "BACK", "NEW"),
        ("2020-01-06", "NEW", None),
    )
    m = rebuild({"NEW", "BACK", "CORE"}, log, "2010-01-01")
    assert m.on("2012-01-03") == {"OLD", "CORE"}
    assert m.on("2015-03-02") == {"NEW", "CORE"}  # changes take effect that morning
    assert m.on("2019-01-02") == {"BACK", "CORE"}
    assert m.on("2021-01-04") == {"NEW", "BACK", "CORE"}  # second spell
    assert not m.unreconciled


def test_mask_agrees_with_on():
    log = changes(("2015-03-02", "NEW", "OLD"))
    m = rebuild({"NEW", "CORE"}, log, "2010-01-01")
    idx = pd.bdate_range("2015-02-25", "2015-03-06")
    mask = m.mask(idx, pd.Index(["CORE", "NEW", "OLD"]))
    for d in idx:
        assert set(mask.columns[mask.loc[d]]) == m.on(d)


def test_contradictory_events_are_reported_not_hidden():
    log = changes(("2015-03-02", "GHOST", "CORE"))
    m = rebuild({"CORE"}, log, "2010-01-01")
    assert {(b["ticker"], b["event"]) for b in m.unreconciled} == {
        ("GHOST", "added"),
        ("CORE", "removed"),
    }


def test_renames_respect_dates():
    assert canonical("IR", pd.Timestamp("2010-11-17")) == "TT"
    assert canonical("IR", pd.Timestamp("2020-03-03")) == "IR"


def test_splice_does_not_invent_a_return_at_a_split():
    idx = pd.bdate_range("2024-01-01", periods=10)
    true = pd.DataFrame({"A": np.linspace(400, 418, 10), "B": 50.0}, index=idx)
    old = {"Close": true.iloc[:7], "Volume": pd.DataFrame(100.0, idx[:7], ["A", "B"])}
    # A splits 4:1 on day 8, so the vendor restates every price before it.
    new = {
        "Close": true.iloc[4:] * [0.25, 1.0],
        "Volume": pd.DataFrame({"A": 400.0, "B": 100.0}, idx[4:]),
    }
    out = splice(old, new)
    pd.testing.assert_frame_equal(out["Close"], true * [0.25, 1.0], check_freq=False)
    assert (out["Volume"]["A"] == 400).all() and (out["Volume"]["B"] == 100).all()

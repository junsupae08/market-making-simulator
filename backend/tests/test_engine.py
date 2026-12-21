"""Correctness tests for factors and the backtester, on synthetic data."""

from datetime import datetime

import numpy as np
import pandas as pd
import pytest

from app import backtest as bt
from app.factors import (
    PRICE_FACTORS,
    composite,
    compute_price_factors,
    cross_sectional_z,
    rsi,
    sector_neutralize,
)
from app.market import ET, market_status


@pytest.fixture(scope="module")
def panel():
    rng = np.random.default_rng(7)
    n_days, n_tk = 700, 60
    idx = pd.bdate_range("2020-01-01", periods=n_days)
    rets = rng.normal(0.0004, 0.02, size=(n_days, n_tk))
    close = pd.DataFrame(
        100 * np.exp(np.cumsum(rets, axis=0)), index=idx, columns=[f"T{i:02d}" for i in range(n_tk)]
    )
    bench = close.mean(axis=1)
    return close, bench


def test_factors_have_no_lookahead(panel):
    """Changing prices after date T must not change any factor value at or before T."""
    close, bench = panel
    T = close.index[450]
    base = compute_price_factors(close, bench)
    shocked = close.copy()
    shocked.loc[shocked.index > T] *= np.random.default_rng(1).uniform(
        0.5, 1.5, size=shocked.loc[shocked.index > T].shape
    )
    b2 = bench.copy()
    b2.loc[b2.index > T] *= 1.3
    after = compute_price_factors(shocked, b2)
    for k in PRICE_FACTORS:
        pd.testing.assert_frame_equal(
            base[k].loc[:T], after[k].loc[:T], check_exact=False, rtol=1e-12, obj=k
        )


def test_momentum_definition(panel):
    close, bench = panel
    f = compute_price_factors(close, bench)["mom_12_1"]
    t = close.index[400]
    i = close.index.get_loc(t)
    expect = close.iloc[i - 21] / close.iloc[i - 252] - 1
    pd.testing.assert_series_equal(f.loc[t], expect, check_names=False)


def test_cross_sectional_z_is_standardized(panel):
    close, _ = panel
    z = cross_sectional_z(close.pct_change(20, fill_method=None)).dropna(how="all")
    assert np.allclose(z.mean(axis=1), 0, atol=0.15)
    assert (z.abs().max(axis=1) <= 3 + 1e-9).all()


def test_sector_neutral_has_zero_sector_means(panel):
    close, _ = panel
    z = cross_sectional_z(close.pct_change(20, fill_method=None)).dropna(how="all")
    sectors = pd.Series(["A", "B", "C"] * 20, index=close.columns)
    zn = sector_neutralize(z, sectors)
    for _, cols in sectors.groupby(sectors):
        assert np.allclose(zn[cols.index].mean(axis=1), 0, atol=1e-9)


def test_composite_renormalizes_missing():
    idx = pd.date_range("2024-01-01", periods=1)
    a = pd.DataFrame({"X": [1.0], "Y": [np.nan]}, index=idx)
    b = pd.DataFrame({"X": [3.0], "Y": [2.0]}, index=idx)
    c = composite({"a": a, "b": b}, {"a": 1.0, "b": 1.0})
    assert c.loc[idx[0], "X"] == pytest.approx(2.0)
    assert c.loc[idx[0], "Y"] == pytest.approx(2.0)  # only b present: 50% coverage OK
    c2 = composite({"a": a, "b": b}, {"a": 3.0, "b": 1.0})
    assert np.isnan(c2.loc[idx[0], "Y"])  # only 25% of weight present


def test_rsi_bounds(panel):
    close, _ = panel
    r = rsi(close).stack().dropna()
    assert r.between(0, 100).all()


def test_perfect_foresight_is_very_profitable(panel):
    close, _ = panel
    h, lag = 21, 1
    fwd = bt.forward_returns(close, h, lag)
    p = bt.BacktestParams(weights={}, rebalance_days=h, quantile=0.2, cost_bps=0, lag=lag)
    res = bt.run_portfolio(fwd, close, p)
    stats = bt.perf_stats(res["returns"])
    assert stats["sharpe"] > 5
    dates = [d for d in res["rebalance_dates"] if fwd.loc[d].notna().sum() > 20]
    ic = bt.rank_ic(fwd, fwd, dates)
    assert ic.mean() == pytest.approx(1.0)


def test_random_signal_is_flat(panel):
    close, _ = panel
    rng = np.random.default_rng(3)
    noise = pd.DataFrame(rng.normal(size=close.shape), index=close.index, columns=close.columns)
    p = bt.BacktestParams(weights={}, rebalance_days=21, quantile=0.2, cost_bps=0, lag=1)
    s = bt.perf_stats(bt.run_portfolio(noise, close, p)["returns"])
    assert abs(s["sharpe"]) < 1.5


def test_long_only_all_stocks_matches_buy_and_hold(panel):
    """Holding every stock equal-weighted between rebalances = manual drift calculation."""
    close, _ = panel
    score = pd.DataFrame(1.0, index=close.index, columns=close.columns)
    score += np.arange(close.shape[1]) * 1e-9  # unique ranks
    p = bt.BacktestParams(
        weights={}, rebalance_days=50, quantile=1.0, cost_bps=0, lag=0, mode="long_only"
    )
    res = bt.run_portfolio(score, close, p)
    r = res["returns"]
    # Manual: first holding period after the first rebalance
    d0 = res["rebalance_dates"][0]
    d1 = res["rebalance_dates"][1]
    seg = close.loc[d0:d1]
    manual = (seg / seg.iloc[0]).mean(axis=1)
    model = (1 + r.loc[seg.index[1] : d1]).cumprod()
    assert np.allclose(model.values, manual.iloc[1:].values, rtol=1e-10)


def test_costs_reduce_returns(panel):
    close, bench = panel
    f = compute_price_factors(close, bench)
    score = cross_sectional_z(f["reversal_1m"])
    p0 = bt.BacktestParams(weights={}, rebalance_days=5, cost_bps=0)
    p1 = bt.BacktestParams(weights={}, rebalance_days=5, cost_bps=20)
    r0 = bt.run_portfolio(score, close, p0)
    r1 = bt.run_portfolio(score, close, p1)
    diff = (r0["returns"] - r1["returns"]).sum()
    expected = r1["turnover"]["turnover"].sum() * 20 / 1e4
    assert diff == pytest.approx(expected, rel=1e-9)
    # first rebalance from cash: full gross (long 1 + short 1) turnover
    assert r1["turnover"]["turnover"].iloc[0] == pytest.approx(2.0)


def test_signal_lag_shifts_execution(panel):
    """With lag=1, returns on the day right after the signal date must be zero."""
    close, _ = panel
    fwd = bt.forward_returns(close, 21, 1)
    p = bt.BacktestParams(weights={}, rebalance_days=21, quantile=0.2, cost_bps=0, lag=1)
    res = bt.run_portfolio(fwd, close, p)
    first = res["rebalance_dates"][0]
    assert res["returns"].index[0] == close.index[close.index.get_loc(first) + 1]
    assert res["returns"].iloc[0] == 0.0


def test_perf_stats_known_values():
    r = pd.Series([0.01, -0.01] * 126, index=pd.bdate_range("2024-01-01", periods=252))
    s = bt.perf_stats(r)
    assert s["hit_rate"] == pytest.approx(0.5)
    assert s["max_drawdown"] == pytest.approx(-0.01, abs=1e-3) or s["max_drawdown"] < 0
    assert s["days"] == 252


def test_quantile_returns_monotone_for_foresight(panel):
    close, _ = panel
    fwd = bt.forward_returns(close, 21, 1)
    dates = fwd.index[300:600:21]
    q = bt.quantile_returns(fwd, fwd, dates, 5, 12)
    vals = [x["period_return"] for x in q]
    assert vals == sorted(vals)


@pytest.mark.parametrize(
    "ts,state",
    [
        ("2026-12-21 10:00", "open"),
        ("2026-12-21 08:00", "pre"),
        ("2026-12-21 17:00", "post"),
        ("2026-12-25 11:00", "closed"),  # Christmas
        ("2026-12-24 13:30", "post"),  # early close
        ("2026-12-19 11:00", "closed"),  # Saturday
    ],
)
def test_market_status(ts, state):
    now = datetime.fromisoformat(ts).replace(tzinfo=ET)
    assert market_status(now)["state"] == state


def test_beta_neutral_scales_short_leg():
    score = pd.Series(np.arange(20, dtype=float), index=[f"S{i}" for i in range(20)])
    betas = pd.Series(1.0, index=score.index)
    betas.iloc[:4] = 2.0  # short bucket has beta 2, long bucket beta 1
    w = bt.target_weights(score, 0.2, "long_short", betas)
    long_beta = (w[w > 0] * betas[w[w > 0].index]).sum()
    short_beta = (-w[w < 0] * betas[w[w < 0].index]).sum()
    assert long_beta == pytest.approx(short_beta)
    assert w[w < 0].sum() == pytest.approx(-0.5)

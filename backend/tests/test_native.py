"""The C++ kernel must agree with the readable Python backtester."""

import factorlab_native as native
import numpy as np
import pandas as pd
import pytest

from app import backtest as bt
from app.factors import composite

F, T, N = 3, 420, 60


@pytest.fixture(scope="module")
def world():
    """Random market with the awkward parts of real data: gaps, late listings, churn."""
    rng = np.random.default_rng(3)
    idx = pd.bdate_range("2018-01-01", periods=T)
    cols = [f"S{i:02d}" for i in range(N)]
    rets = pd.DataFrame(rng.normal(3e-4, 0.02, (T, N)), index=idx, columns=cols)
    close = 100 * (1 + rets).cumprod()
    close.iloc[:150, :4] = np.nan  # lists late
    close.iloc[300:, 4:7] = np.nan  # delisted while possibly held
    member = pd.DataFrame(rng.random((T // 60 + 1, N)) > 0.1).loc[np.arange(T) // 60].to_numpy()
    ok = member & close.notna().to_numpy()
    z = rng.normal(size=(F, T, N)).astype(np.float32)
    z[rng.random(z.shape) < 0.05] = np.nan
    beta = rng.uniform(0.3, 1.8, (T, N)).astype(np.float32)
    beta[rng.random(beta.shape) < 0.02] = np.nan
    return idx, cols, close, ok, z, beta


def make_engine(world, group=None):
    _, _, close, ok, z, beta = world
    growth = (1 + close.pct_change(fill_method=None).fillna(0.0)).cumprod()
    g = np.zeros(N, np.int32) if group is None else group
    return native.Engine(growth.to_numpy().T, z, beta, ok.astype(np.uint8), g)


CASES = [
    ([1.0, 0.0, 0.0], 21, 0.10, 1, True, True),
    ([1.0, 0.5, -0.5], 5, 0.20, 1, True, False),
    ([0.3, 0.0, 1.0], 10, 0.50, 0, True, True),
    ([1.0, 1.0, 1.0], 63, 0.05, 2, True, True),
    ([0.0, 1.0, 0.2], 21, 0.10, 1, False, False),
]


@pytest.mark.parametrize("w,every,q,lag,ls,bn", CASES)
def test_matches_python_reference(world, w, every, q, lag, ls, bn):
    idx, cols, close, ok, z, beta = world
    first, last = 30, T - 10
    got = make_engine(world).sweep([w], [every], [q], 7.0, lag, ls, bn, first, last)[:, 0]

    zs = {f"f{k}": pd.DataFrame(z[k].astype(float), idx, cols) for k in range(F)}
    score = composite(zs, {f"f{k}": w[k] for k in range(F)}).where(ok)
    p = bt.BacktestParams(
        weights={},
        rebalance_days=every,
        quantile=q,
        cost_bps=7.0,
        lag=lag,
        mode="long_short" if ls else "long_only",
        beta_neutral=bn,
        start=str(idx[first].date()),
        end=str(idx[last].date()),
    )
    betas = pd.DataFrame(beta.astype(float), idx, cols)
    ref = bt.run_portfolio(score, close, p, betas=betas)
    want = ref["returns"]
    got = pd.Series(got, idx).loc[want.index]
    assert want.abs().sum() > 0.1
    np.testing.assert_allclose(got, want, atol=1e-12)

    p.weights = {f"f{k}": w[k] for k in range(F)}
    one = bt.run_native(make_engine(world), score.notna(), list(p.weights), p)
    pd.testing.assert_series_equal(one["returns"], want, check_names=False, atol=1e-12)
    pd.testing.assert_series_equal(
        one["gross_returns"], ref["gross_returns"], check_names=False, atol=1e-12
    )
    np.testing.assert_allclose(one["turnover"]["turnover"], ref["turnover"]["turnover"], atol=1e-12)
    assert one["rebalance_dates"] == ref["rebalance_dates"]
    assert one["holdings"][-1] == {
        "date": ref["holdings"][-1]["date"],
        "long": sorted(ref["holdings"][-1]["long"]),
        "short": sorted(ref["holdings"][-1]["short"]),
    }


def test_results_do_not_depend_on_thread_count(world):
    e = make_engine(world)
    args = ([[1, 0, 0], [0, 1, 1]], [21, 5], [0.1, 0.2], 5.0, 1, True, True, 30, T - 10)
    a = e.placebo_sharpes(*args, placebos=40, seed=9, threads=1)
    b = e.placebo_sharpes(*args, placebos=40, seed=9, threads=7)
    np.testing.assert_array_equal(a, b)
    assert not np.array_equal(a, e.placebo_sharpes(*args, placebos=40, seed=10))


def test_placebo_destroys_a_perfect_signal(world):
    """Scores that know the future have a huge Sharpe; relabelled, they have none."""
    _, _, close, ok, z, beta = world
    fwd = (close.shift(-6) / close.shift(-1) - 1).to_numpy(np.float32)
    growth = (1 + close.pct_change(fill_method=None).fillna(0.0)).cumprod().to_numpy().T
    e = native.Engine(growth, fwd[None], beta, ok.astype(np.uint8), np.zeros(N, np.int32))
    args = ([[1.0]], [5], [0.1], 0.0, 1, True, False, 30, T - 10)
    r = e.sweep(*args)[31 : T - 8, 0]
    null = e.placebo_sharpes(*args, placebos=300, seed=1)[:, 0]
    assert r.mean() / r.std() * np.sqrt(252) > 10
    assert abs(null.mean()) < 0.25 and null.max() < 5


def test_singleton_groups_make_the_placebo_the_real_thing(world):
    """With one stock per sector nothing can be shuffled, so a placebo is a no-op."""
    e = make_engine(world, group=np.arange(N, dtype=np.int32))
    args = ([[1, 0.5, 0]], [10], [0.2], 5.0, 1, True, True, 30, T - 10)
    r = e.sweep(*args)[31 : T - 8, 0]
    null = e.placebo_sharpes(*args, placebos=3)
    np.testing.assert_allclose(null[:, 0], r.mean() / r.std(ddof=1) * np.sqrt(252), rtol=1e-9)


def test_bootstrap_means(world):
    x = np.random.default_rng(0).normal(0.1, 1.0, (500, 3))
    b = native.bootstrap_means(x, 4000, 1.0, 0)
    np.testing.assert_allclose(b.mean(axis=0), x.mean(axis=0), atol=0.005)
    np.testing.assert_allclose(b.std(axis=0), x.std(axis=0) / np.sqrt(500), rtol=0.05)


def test_bad_input_is_rejected(world):
    e = make_engine(world)
    with pytest.raises(ValueError, match="quantile"):
        e.sweep([[1, 0, 0]], [21], [0.9], 5.0, 1, True, True, 0, 100)
    with pytest.raises(ValueError, match="range"):
        e.sweep([[1, 0, 0]], [21], [0.1], 5.0, 1, True, True, 0, T + 5)

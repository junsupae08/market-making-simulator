"""Is the placebo test calibrated? If scores are noise, its p-values must be uniform."""

import factorlab_native as native
import numpy as np

from app import inference as inf
from app.research import StudyParams, search_with_null

T, N, F = 380, 80, 3
W = np.vstack([np.eye(F), np.ones((1, F))])
REB, Q = np.array([5, 21, 5, 21], np.int32), np.array([0.1, 0.1, 0.2, 0.2])


def market(rng, edge=0.0, shared_risk=0.0):
    """Random returns and persistent random scores. With ``shared_risk``, scores line up
    with exposure to a common shock, as low-vol and momentum scores do, so real books
    carry risk that shuffling diversifies away."""
    loading = rng.normal(size=N)
    persistent = rng.normal(size=(F, 1, N)) + 2.5 * shared_risk * loading
    z = (persistent + 0.8 * rng.normal(size=(F, T, N))).astype(np.float32)
    shock = shared_risk * rng.normal(size=(T, 1)) * loading
    rets = 0.01 * (rng.normal(size=(T, N)) + shock)
    rets[2:] += edge * z[0, :-2]
    growth = np.cumprod(1 + rets, axis=0).T
    ok = np.ones((T, N), np.uint8)
    return native.Engine(growth, z, np.ones((T, N), np.float32), ok, np.zeros(N, np.int32))


def p_value(rng, cost, **world):
    p = StudyParams(placebos=99, beta_neutral=False)
    seed = int(rng.integers(1e9))
    r, null = search_with_null(market(rng, **world), W, REB, Q, cost, p, 5, T - 5, seed)
    best = (inf.sharpe(r) * inf.ANN).max()
    return (1 + (null.max(axis=1) >= best).sum()) / 100


def test_p_values_are_uniform_under_the_null():
    rng = np.random.default_rng(5)
    for cost in (0.0, 20.0):
        ps = np.array([p_value(rng, cost) for _ in range(400)])
        assert 0.025 < (ps <= 0.05).mean() < 0.08, cost
        assert 0.44 < ps.mean() < 0.56, cost


def test_shared_risk_does_not_cause_false_discoveries():
    """The case that broke an earlier version. Charging placebos their own trading costs
    rejected 14% of the time here, because diversified books have low volatility
    and costs then swamp their Sharpe. The right null is conservative instead."""
    rng = np.random.default_rng(5)
    ps = np.array([p_value(rng, 60.0, shared_risk=1.0) for _ in range(400)])
    assert (ps <= 0.05).mean() < 0.06


def test_a_planted_edge_is_found():
    rng = np.random.default_rng(6)
    assert np.mean([p_value(rng, 5.0, edge=0.002) for _ in range(20)]) < 0.03

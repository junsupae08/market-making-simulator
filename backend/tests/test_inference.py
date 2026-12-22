"""Statistical tests are checked against known answers and by simulation."""

import numpy as np
import pytest

from app import inference as inf

rng = np.random.default_rng(11)


def test_expected_best_of_matches_simulation():
    x = rng.normal(size=40)
    sizes = np.array([1, 5, 40])
    got = inf.expected_best_of(x, sizes)
    sim = np.mean([rng.choice(x, 5, replace=False).max() for _ in range(40000)])
    assert got[0] == pytest.approx(x.mean())
    assert got[1] == pytest.approx(sim, abs=0.015)
    assert got[2] == pytest.approx(x.max())


def test_expected_max_formula_matches_simulation():
    sim = rng.normal(size=(20000, 200)).max(axis=1).mean()
    assert inf.expected_max_sharpe(200, 1.0) == pytest.approx(sim, rel=0.02)


def test_effective_trials():
    x = rng.normal(size=(20000, 12))
    assert inf.effective_trials(x) == pytest.approx(12, rel=0.02)
    assert inf.effective_trials(np.repeat(x[:, :1], 8, axis=1)) == pytest.approx(1)


def test_newey_west_reduces_to_plain_t_with_no_lags():
    r = rng.normal(0.1, 1, 800)
    assert inf.newey_west_t(r, 0) == pytest.approx(r.mean() / (r.std() / np.sqrt(800)))


def test_pbo_near_half_for_noise_and_zero_for_skill():
    noise = np.mean([inf.pbo(rng.normal(size=(1400, 40)), 8)["pbo"] for _ in range(60)])
    assert 0.4 < noise < 0.6
    skilled = rng.normal(size=(1400, 40))
    skilled[:, 7] += 0.3
    assert inf.pbo(skilled, 8)["pbo"] < 0.01


def test_spa_size_and_power():
    """On pure noise a 10% test should reject about 10% of the time; planted skill is found."""
    shared = lambda: rng.normal(size=(600, 1))  # noqa: E731  strategies are correlated
    p = [inf.spa(shared() + rng.normal(size=(600, 25)), 300, 5, s)["spa_p"] for s in range(300)]
    assert 0.05 < np.mean(np.array(p) < 0.10) < 0.16
    x = rng.normal(size=(600, 25))
    x[:, 3] += 0.25
    assert inf.spa(x, 500, 5)["spa_p"] < 0.01


def test_deflating_lowers_confidence():
    r = rng.normal(0.06, 1, 1500)
    one = inf.deflated_sharpe(r, 1, 0.03)["probability"]
    many = inf.deflated_sharpe(r, 500, 0.03)["probability"]
    assert one == pytest.approx(inf.probabilistic_sharpe(r))
    assert many < one

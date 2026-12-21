import numpy as np

from mmsim.metrics import markouts, max_drawdown, summarize
from mmsim.simulator import MakerConfig, MarketConfig, run
from mmsim.strategies import AvellanedaStoikovStrategy, SymmetricStrategy

SHORT = MarketConfig(steps=3_000)


def test_runs_and_is_deterministic():
    a = run(AvellanedaStoikovStrategy(), SHORT, seed=7)
    b = run(AvellanedaStoikovStrategy(), SHORT, seed=7)
    assert np.array_equal(a.pnl, b.pnl)
    assert len(a.fills) > 0


def test_different_seeds_differ():
    a = run(AvellanedaStoikovStrategy(), SHORT, seed=1)
    b = run(AvellanedaStoikovStrategy(), SHORT, seed=2)
    assert not np.array_equal(a.mid, b.mid)


def test_accounting_matches_fills():
    r = run(SymmetricStrategy(1.5), SHORT, seed=3)
    inv = sum(f.side * f.qty for f in r.fills)
    cash = -sum(f.side * f.qty * f.price for f in r.fills)
    assert r.inventory[-1] == inv
    assert r.cash[-1] == cash
    assert r.pnl[-1] == cash + inv * r.mid[-1]


def test_inventory_limit_respected():
    maker = MakerConfig(lot_size=5, max_inventory=20)
    r = run(SymmetricStrategy(1.5), MarketConfig(steps=5_000, informed_rate=1.0), maker, seed=4)
    assert np.max(np.abs(r.inventory)) <= 20


def test_quotes_never_cross():
    r = run(AvellanedaStoikovStrategy(), SHORT, seed=5)
    both = ~np.isnan(r.bid_quote) & ~np.isnan(r.ask_quote)
    assert np.all(r.bid_quote[both] < r.ask_quote[both])


def test_mid_tracks_true_value():
    r = run(AvellanedaStoikovStrategy(), MarketConfig(steps=5_000), seed=6)
    assert np.mean(np.abs(r.mid - r.true_value)) < 10


def test_metrics():
    assert max_drawdown(np.array([0, 5, 2, 8, 1, 3])) == 7
    r = run(AvellanedaStoikovStrategy(), SHORT, seed=8)
    s = summarize(r)
    assert s["volume"] == sum(f.qty for f in r.fills)
    m = markouts(r, horizons=(10,))
    assert set(m) == {0, 10}
    assert m[0] > 0   # we earn the spread at the moment of the fill

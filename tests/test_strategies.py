import math

import pytest

from mmsim.strategies import (AvellanedaStoikovStrategy, LinearSkewStrategy,
                              QuoteState, SymmetricStrategy)


def state(inv=0, t=0, horizon=1000, mid=100.0, sigma=1.0, lot=1):
    return QuoteState(t=t, horizon=horizon, mid=mid, inventory=inv, lot_size=lot, sigma=sigma)


def test_symmetric_ignores_inventory():
    s = SymmetricStrategy(half_spread=2)
    for inv in (-10, 0, 10):
        q = s.quote(state(inv=inv))
        assert (q.bid, q.ask) == (98, 102)


def test_linear_skew_shifts_against_inventory():
    s = LinearSkewStrategy(half_spread=2, skew_per_lot=0.5)
    long = s.quote(state(inv=4))
    short = s.quote(state(inv=-4))
    assert long.reservation == 98 and short.reservation == 102
    assert long.ask - long.bid == short.ask - short.bid == 4


def test_as_flat_inventory_is_centered():
    s = AvellanedaStoikovStrategy(gamma=0.1, k=1.5, rolling_horizon=None)
    q = s.quote(state(inv=0, t=0, horizon=10, sigma=2.0))
    assert q.reservation == pytest.approx(100.0)
    assert (q.bid + q.ask) / 2 == pytest.approx(100.0)


def test_as_matches_closed_form():
    gamma, k, sigma, tau, inv = 0.1, 1.5, 2.0, 1.0, 3
    s = AvellanedaStoikovStrategy(gamma=gamma, k=k, rolling_horizon=None)
    q = s.quote(state(inv=inv, t=0, horizon=int(tau), sigma=sigma))
    r = 100 - inv * gamma * sigma ** 2 * tau
    delta = gamma * sigma ** 2 * tau + 2 / gamma * math.log(1 + gamma / k)
    assert q.reservation == pytest.approx(r)
    assert q.ask - q.bid == pytest.approx(delta)


def test_as_long_inventory_lowers_quotes():
    s = AvellanedaStoikovStrategy()
    flat, long = s.quote(state(inv=0)), s.quote(state(inv=5))
    assert long.bid < flat.bid and long.ask < flat.ask


def test_as_skew_vanishes_at_end_of_session():
    s = AvellanedaStoikovStrategy(rolling_horizon=None)
    early = s.quote(state(inv=5, t=0, horizon=100))
    late = s.quote(state(inv=5, t=100, horizon=100))
    assert abs(late.reservation - 100) < abs(early.reservation - 100)
    assert late.reservation == pytest.approx(100)


def test_as_higher_gamma_skews_more():
    lo = AvellanedaStoikovStrategy(gamma=0.05).quote(state(inv=5))
    hi = AvellanedaStoikovStrategy(gamma=0.5).quote(state(inv=5))
    assert hi.reservation < lo.reservation


def test_inventory_measured_in_lots():
    s = AvellanedaStoikovStrategy()
    a = s.quote(state(inv=10, lot=10))
    b = s.quote(state(inv=1, lot=1))
    assert a.reservation == pytest.approx(b.reservation)

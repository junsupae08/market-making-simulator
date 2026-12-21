import random

import pytest

from mmsim.orderbook import OrderBook, Side


def test_empty_book():
    book = OrderBook()
    assert book.best_bid() is None
    assert book.best_ask() is None
    assert book.mid() is None
    assert book.spread() is None
    assert len(book) == 0


def test_resting_orders_set_best_prices():
    book = OrderBook()
    book.add_limit(Side.BUY, 99, 10)
    book.add_limit(Side.BUY, 100, 5)
    book.add_limit(Side.SELL, 102, 7)
    book.add_limit(Side.SELL, 101, 3)
    assert book.best_bid() == 100
    assert book.best_ask() == 101
    assert book.mid() == 100.5
    assert book.spread() == 1
    assert book.depth(Side.BUY) == [(100, 5), (99, 10)]
    assert book.depth(Side.SELL) == [(101, 3), (102, 7)]


def test_full_fill_at_resting_price():
    book = OrderBook()
    maker_id, _ = book.add_limit(Side.SELL, 101, 5, owner="mm")
    taker_id, trades = book.add_limit(Side.BUY, 105, 5, owner="t")
    assert len(trades) == 1
    t = trades[0]
    # Trades happen at the resting (maker) price, not the taker's limit.
    assert (t.price, t.qty, t.maker_id, t.taker_id) == (101, 5, maker_id, taker_id)
    assert t.maker_owner == "mm" and t.taker_owner == "t"
    assert t.aggressor_side is Side.BUY
    assert len(book) == 0


def test_partial_fill_rests_remainder():
    book = OrderBook()
    book.add_limit(Side.SELL, 101, 3)
    oid, trades = book.add_limit(Side.BUY, 101, 10)
    assert sum(t.qty for t in trades) == 3
    assert book.get_order(oid).qty == 7
    assert book.best_bid() == 101
    assert book.best_ask() is None


def test_partial_fill_of_maker():
    book = OrderBook()
    maker, _ = book.add_limit(Side.BUY, 100, 10)
    book.add_market(Side.SELL, 4)
    assert book.get_order(maker).qty == 6


def test_time_priority_within_level():
    book = OrderBook()
    first, _ = book.add_limit(Side.SELL, 101, 5)
    second, _ = book.add_limit(Side.SELL, 101, 5)
    _, trades = book.add_market(Side.BUY, 7)
    assert [(t.maker_id, t.qty) for t in trades] == [(first, 5), (second, 2)]
    assert book.get_order(second).qty == 3


def test_price_priority_and_sweeping_levels():
    book = OrderBook()
    book.add_limit(Side.SELL, 103, 5)
    book.add_limit(Side.SELL, 101, 5)
    book.add_limit(Side.SELL, 102, 5)
    _, trades = book.add_limit(Side.BUY, 102, 12)
    assert [(t.price, t.qty) for t in trades] == [(101, 5), (102, 5)]
    # 2 left over rests at 102; 103 untouched.
    assert book.best_bid() == 102
    assert book.best_ask() == 103


def test_limit_does_not_trade_through_price():
    book = OrderBook()
    book.add_limit(Side.BUY, 100, 5)
    _, trades = book.add_limit(Side.SELL, 101, 5)
    assert trades == []
    assert book.spread() == 1


def test_market_order_on_empty_side_is_dropped():
    book = OrderBook()
    book.add_limit(Side.SELL, 101, 2)
    _, trades = book.add_market(Side.BUY, 10)
    assert sum(t.qty for t in trades) == 2
    assert len(book) == 0          # remainder did not rest


def test_cancel():
    book = OrderBook()
    a, _ = book.add_limit(Side.BUY, 100, 5)
    b, _ = book.add_limit(Side.BUY, 99, 5)
    assert book.cancel(a)
    assert book.best_bid() == 99
    assert not book.cancel(a)       # second cancel is a no-op
    assert book.cancel(b)
    assert book.best_bid() is None


def test_cancel_filled_order_returns_false():
    book = OrderBook()
    a, _ = book.add_limit(Side.SELL, 101, 5)
    book.add_market(Side.BUY, 5)
    assert not book.cancel(a)


def test_cancel_middle_of_queue_keeps_others_in_order():
    book = OrderBook()
    a, _ = book.add_limit(Side.SELL, 101, 1)
    b, _ = book.add_limit(Side.SELL, 101, 1)
    c, _ = book.add_limit(Side.SELL, 101, 1)
    book.cancel(b)
    _, trades = book.add_market(Side.BUY, 2)
    assert [t.maker_id for t in trades] == [a, c]


def test_level_recreated_after_emptying():
    book = OrderBook()
    a, _ = book.add_limit(Side.BUY, 100, 1)
    book.cancel(a)
    book.add_limit(Side.BUY, 100, 2)
    assert book.best_bid() == 100
    assert book.volume_at(Side.BUY, 100) == 2


def test_modify_reduce_keeps_priority():
    book = OrderBook()
    a, _ = book.add_limit(Side.SELL, 101, 5)
    b, _ = book.add_limit(Side.SELL, 101, 5)
    oid, _ = book.modify(a, new_qty=2)
    assert oid == a
    _, trades = book.add_market(Side.BUY, 1)
    assert trades[0].maker_id == a


def test_modify_increase_loses_priority():
    book = OrderBook()
    a, _ = book.add_limit(Side.SELL, 101, 5)
    b, _ = book.add_limit(Side.SELL, 101, 5)
    new_id, _ = book.modify(a, new_qty=8)
    assert new_id != a
    _, trades = book.add_market(Side.BUY, 1)
    assert trades[0].maker_id == b


def test_modify_price_can_cross():
    book = OrderBook()
    book.add_limit(Side.SELL, 102, 5)
    bid, _ = book.add_limit(Side.BUY, 100, 5)
    _, trades = book.modify(bid, new_price=102)
    assert sum(t.qty for t in trades) == 5


def test_modify_to_zero_cancels():
    book = OrderBook()
    a, _ = book.add_limit(Side.BUY, 100, 5)
    assert book.modify(a, new_qty=0) == (None, [])
    assert len(book) == 0


def test_invalid_qty():
    book = OrderBook()
    with pytest.raises(ValueError):
        book.add_limit(Side.BUY, 100, 0)
    with pytest.raises(ValueError):
        book.add_market(Side.BUY, -1)


def test_randomized_invariants():
    """Fuzz test: after any sequence of operations the book is never crossed
    and quantity is conserved (submitted = resting + traded*2 + cancelled + dropped)."""
    rng = random.Random(0)
    book = OrderBook()
    live: list[int] = []
    submitted = traded = cancelled = dropped = 0
    for _ in range(20_000):
        r = rng.random()
        if r < 0.55:
            side = rng.choice([Side.BUY, Side.SELL])
            qty = rng.randint(1, 10)
            oid, trades = book.add_limit(side, rng.randint(95, 105), qty)
            submitted += qty
            traded += sum(t.qty for t in trades)
            if book.get_order(oid):
                live.append(oid)
        elif r < 0.75:
            qty = rng.randint(1, 10)
            _, trades = book.add_market(rng.choice([Side.BUY, Side.SELL]), qty)
            filled = sum(t.qty for t in trades)
            submitted += qty
            traded += filled
            dropped += qty - filled
        elif live:
            oid = live.pop(rng.randrange(len(live)))
            o = book.get_order(oid)
            if o is not None:
                cancelled += o.qty
                book.cancel(oid)

        b, a = book.best_bid(), book.best_ask()
        assert b is None or a is None or b < a, "book is crossed"

    resting = sum(q for p, q in book.depth(Side.BUY, 10**9)) + \
        sum(q for p, q in book.depth(Side.SELL, 10**9))
    # Every traded unit consumes quantity from both a taker and a maker.
    assert submitted == resting + 2 * traded + cancelled + dropped

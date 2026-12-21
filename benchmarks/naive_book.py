"""
A deliberately simple order book used as a baseline for benchmarking.

Same behaviour as mmsim.OrderBook, but:
  * each side is ONE list of orders kept sorted by (price, time)
    -> inserting is O(N) because the list has to shift
  * cancel searches the whole list for the order id -> O(N)
where N is the number of resting orders (not price levels).
"""

from __future__ import annotations

import bisect
import itertools

from mmsim.orderbook import Side


class NaiveOrderBook:
    def __init__(self) -> None:
        # entries: (sort_key, seq, order_id, price, [qty])
        self.bids: list = []
        self.asks: list = []
        self._ids = itertools.count(1)
        self._seq = itertools.count()

    def best_bid(self):
        return self.bids[0][3] if self.bids else None

    def best_ask(self):
        return self.asks[0][3] if self.asks else None

    def add_limit(self, side: Side, price: int, qty: int, owner: str = ""):
        oid = next(self._ids)
        qty = self._match(side, qty, price)
        if qty > 0:
            book = self.bids if side is Side.BUY else self.asks
            key = -price if side is Side.BUY else price
            bisect.insort(book, (key, next(self._seq), oid, price, [qty]))
        return oid

    def add_market(self, side: Side, qty: int, owner: str = ""):
        self._match(side, qty, None)

    def cancel(self, oid: int) -> bool:
        for book in (self.bids, self.asks):
            for i, e in enumerate(book):
                if e[2] == oid:
                    del book[i]
                    return True
        return False

    def _match(self, side: Side, qty: int, limit):
        opp = self.asks if side is Side.BUY else self.bids
        while qty > 0 and opp:
            price = opp[0][3]
            if limit is not None and ((side is Side.BUY and price > limit) or
                                      (side is Side.SELL and price < limit)):
                break
            rem = opp[0][4]
            fill = min(qty, rem[0])
            qty -= fill
            rem[0] -= fill
            if rem[0] == 0:
                opp.pop(0)
        return qty

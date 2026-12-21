"""
Limit order book with price-time priority matching.

Design
------
* Prices are integers measured in *ticks* (e.g. 1 tick = $0.01). Using ints
  avoids floating-point bugs like 0.1 + 0.2 != 0.3 when comparing prices.
* Each side of the book is a dict:  price -> PriceLevel.
  A PriceLevel is an OrderedDict of order_id -> Order, so it keeps orders in
  arrival order (time priority) AND lets us delete any order in O(1).
* To find the best price quickly we keep a heap of prices per side
  (bids stored negated so the heap's min is the highest bid).
  When a price level empties we just delete it from the dict and leave the
  stale price in the heap; it gets thrown away the next time it reaches the
  top ("lazy deletion").
* order_id -> Order index gives O(1) lookup for cancels/modifies.

Complexity (n = number of distinct price levels)
  add (no match)      O(log n)   heap push when a new level is created
  cancel              O(1)       (amortized; stale heap entries cleaned later)
  best bid / ask      O(1) amortized
  match               O(fills + levels crossed * log n)
"""

from __future__ import annotations

import heapq
import itertools
from collections import OrderedDict
from dataclasses import dataclass
from enum import Enum
from typing import Optional


class Side(Enum):
    BUY = 1
    SELL = -1

    @property
    def opposite(self) -> "Side":
        return Side.SELL if self is Side.BUY else Side.BUY


@dataclass
class Order:
    order_id: int
    side: Side
    price: int          # in ticks
    qty: int            # remaining quantity
    owner: str = ""     # who placed it (used by the simulator to route fills)
    timestamp: int = 0  # arrival sequence number (time priority)


@dataclass(frozen=True)
class Trade:
    price: int
    qty: int
    aggressor_side: Side   # side of the incoming order that caused the trade
    maker_id: int          # resting order
    taker_id: int          # incoming order
    maker_owner: str
    taker_owner: str


class OrderBook:
    def __init__(self) -> None:
        self._bids: dict[int, OrderedDict[int, Order]] = {}
        self._asks: dict[int, OrderedDict[int, Order]] = {}
        self._bid_heap: list[int] = []   # negated prices
        self._ask_heap: list[int] = []
        self._orders: dict[int, Order] = {}
        self._ids = itertools.count(1)
        self._clock = itertools.count()

    # ------------------------------------------------------------------ #
    # Queries
    # ------------------------------------------------------------------ #
    def best_bid(self) -> Optional[int]:
        heap = self._bid_heap
        while heap and -heap[0] not in self._bids:
            heapq.heappop(heap)              # lazy deletion of empty levels
        return -heap[0] if heap else None

    def best_ask(self) -> Optional[int]:
        heap = self._ask_heap
        while heap and heap[0] not in self._asks:
            heapq.heappop(heap)
        return heap[0] if heap else None

    def mid(self) -> Optional[float]:
        b, a = self.best_bid(), self.best_ask()
        if b is None or a is None:
            return None
        return (b + a) / 2

    def spread(self) -> Optional[int]:
        b, a = self.best_bid(), self.best_ask()
        if b is None or a is None:
            return None
        return a - b

    def get_order(self, order_id: int) -> Optional[Order]:
        return self._orders.get(order_id)

    def volume_at(self, side: Side, price: int) -> int:
        level = self._book(side).get(price)
        return sum(o.qty for o in level.values()) if level else 0

    def depth(self, side: Side, levels: int = 5) -> list[tuple[int, int]]:
        """Top `levels` price levels as (price, total qty), best first."""
        book = self._book(side)
        prices = sorted(book, reverse=(side is Side.BUY))[:levels]
        return [(p, sum(o.qty for o in book[p].values())) for p in prices]

    def __len__(self) -> int:
        return len(self._orders)

    # ------------------------------------------------------------------ #
    # Order entry
    # ------------------------------------------------------------------ #
    def add_limit(self, side: Side, price: int, qty: int, owner: str = "") -> tuple[int, list[Trade]]:
        """Submit a limit order. Returns (order_id, trades).

        The order first matches against the opposite side while prices cross;
        any remaining quantity rests on the book at `price`.
        """
        if qty <= 0:
            raise ValueError("qty must be positive")
        order = Order(next(self._ids), side, int(price), int(qty), owner, next(self._clock))
        trades = self._match(order, limit_price=order.price)
        if order.qty > 0:
            self._rest(order)
        return order.order_id, trades

    def add_market(self, side: Side, qty: int, owner: str = "") -> tuple[int, list[Trade]]:
        """Submit a market order. Fills against the best prices available;
        anything that can't be filled (empty book) is dropped, never rested."""
        if qty <= 0:
            raise ValueError("qty must be positive")
        order = Order(next(self._ids), side, 0, int(qty), owner, next(self._clock))
        trades = self._match(order, limit_price=None)
        return order.order_id, trades

    def cancel(self, order_id: int) -> bool:
        order = self._orders.pop(order_id, None)
        if order is None:
            return False                     # already filled or cancelled
        book = self._book(order.side)
        level = book[order.price]
        del level[order_id]
        if not level:
            del book[order.price]            # heap entry cleaned up lazily
        return True

    def modify(self, order_id: int, new_qty: Optional[int] = None,
               new_price: Optional[int] = None) -> tuple[Optional[int], list[Trade]]:
        """Change an order.

        * Reducing quantity at the same price keeps the order's place in line
          (this is how real exchanges behave).
        * Changing the price or increasing quantity loses time priority: it is
          a cancel + new order, which may trade immediately if it now crosses.

        Returns (order_id of the live order or None, trades).
        """
        order = self._orders.get(order_id)
        if order is None:
            return None, []
        qty = order.qty if new_qty is None else int(new_qty)
        price = order.price if new_price is None else int(new_price)
        if qty <= 0:
            self.cancel(order_id)
            return None, []
        if price == order.price and qty <= order.qty:
            order.qty = qty                  # in place, keeps priority
            return order_id, []
        self.cancel(order_id)
        return self.add_limit(order.side, price, qty, order.owner)

    # ------------------------------------------------------------------ #
    # Internals
    # ------------------------------------------------------------------ #
    def _book(self, side: Side) -> dict[int, OrderedDict[int, Order]]:
        return self._bids if side is Side.BUY else self._asks

    def _rest(self, order: Order) -> None:
        book = self._book(order.side)
        level = book.get(order.price)
        if level is None:
            level = book[order.price] = OrderedDict()
            if order.side is Side.BUY:
                heapq.heappush(self._bid_heap, -order.price)
            else:
                heapq.heappush(self._ask_heap, order.price)
        level[order.order_id] = order
        self._orders[order.order_id] = order

    def _match(self, taker: Order, limit_price: Optional[int]) -> list[Trade]:
        trades: list[Trade] = []
        opp_book = self._book(taker.side.opposite)
        best = self.best_ask if taker.side is Side.BUY else self.best_bid

        while taker.qty > 0:
            price = best()
            if price is None:
                break
            # Stop when the best opposite price is worse than our limit.
            if limit_price is not None:
                if taker.side is Side.BUY and price > limit_price:
                    break
                if taker.side is Side.SELL and price < limit_price:
                    break

            level = opp_book[price]
            # Walk the level oldest-first (time priority).
            while taker.qty > 0 and level:
                maker_id, maker = next(iter(level.items()))
                fill = min(taker.qty, maker.qty)
                taker.qty -= fill
                maker.qty -= fill
                trades.append(Trade(price, fill, taker.side, maker_id, taker.order_id,
                                    maker.owner, taker.owner))
                if maker.qty == 0:
                    del level[maker_id]
                    del self._orders[maker_id]
            if not level:
                del opp_book[price]
        return trades

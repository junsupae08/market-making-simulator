"""
Benchmark the order book against the naive baseline.

For each book size we pre-fill the book with `size` resting orders, then
replay the same random stream of operations into both implementations:
  55% new limit orders (mostly passive), 35% cancels, 10% market orders.
We time every operation with perf_counter_ns and report throughput and
latency percentiles.

Usage:  python benchmarks/bench_orderbook.py [--ops 20000] [--sizes 1000 10000 100000]
"""

from __future__ import annotations

import argparse
import json
import random
import sys
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from mmsim.orderbook import OrderBook, Side  # noqa: E402
from naive_book import NaiveOrderBook        # noqa: E402

MID = 10_000


def make_ops(n: int, seed: int):
    rng = random.Random(seed)
    ops = []
    for _ in range(n):
        r = rng.random()
        side = Side.BUY if rng.random() < 0.5 else Side.SELL
        if r < 0.55:
            # passive orders 1-50 ticks away, occasionally marketable
            off = rng.randint(-2, 50)
            price = MID - off if side is Side.BUY else MID + off
            ops.append(("limit", side, price, rng.randint(1, 10)))
        elif r < 0.90:
            ops.append(("cancel", rng.random()))
        else:
            ops.append(("market", side, rng.randint(1, 10)))
    return ops


def prefill(book, size: int, seed: int) -> list[int]:
    rng = random.Random(seed)
    ids = []
    for _ in range(size):
        side = Side.BUY if rng.random() < 0.5 else Side.SELL
        off = rng.randint(1, 500)
        price = MID - off if side is Side.BUY else MID + off
        res = book.add_limit(side, price, rng.randint(1, 10))
        ids.append(res[0] if isinstance(res, tuple) else res)
    return ids


def run(book_cls, size: int, ops) -> dict:
    book = book_cls()
    live = prefill(book, size, seed=size)
    lat = np.empty(len(ops), dtype=np.int64)
    perf = time.perf_counter_ns
    t_start = perf()
    for i, op in enumerate(ops):
        kind = op[0]
        t0 = perf()
        if kind == "limit":
            res = book.add_limit(op[1], op[2], op[3])
            lat[i] = perf() - t0
            live.append(res[0] if isinstance(res, tuple) else res)
        elif kind == "cancel":
            if live:
                j = int(op[1] * len(live))
                live[j], live[-1] = live[-1], live[j]
                oid = live.pop()
                t0 = perf()
                book.cancel(oid)
            lat[i] = perf() - t0
        else:
            book.add_market(op[1], op[2])
            lat[i] = perf() - t0
    total = (perf() - t_start) / 1e9
    return {
        "ops_per_sec": len(ops) / total,
        "p50_us": float(np.percentile(lat, 50) / 1e3),
        "p99_us": float(np.percentile(lat, 99) / 1e3),
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--ops", type=int, default=20_000)
    ap.add_argument("--sizes", type=int, nargs="+", default=[1_000, 10_000, 100_000])
    ap.add_argument("--out", default="results/benchmark.json")
    args = ap.parse_args()

    ops = make_ops(args.ops, seed=42)
    results = []
    print(f"{'resting orders':>15} {'impl':>8} {'ops/sec':>12} {'p50 (us)':>10} {'p99 (us)':>10}")
    for size in args.sizes:
        for name, cls in (("fast", OrderBook), ("naive", NaiveOrderBook)):
            r = run(cls, size, ops)
            r.update(size=size, impl=name)
            results.append(r)
            print(f"{size:>15,} {name:>8} {r['ops_per_sec']:>12,.0f} {r['p50_us']:>10.2f} {r['p99_us']:>10.2f}")
    Path(args.out).parent.mkdir(parents=True, exist_ok=True)
    Path(args.out).write_text(json.dumps(results, indent=2))


if __name__ == "__main__":
    main()

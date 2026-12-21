"""
Run all experiments and write results/ (CSV, markdown tables, plots).

1. Strategy comparison: 3 strategies x 4 levels of informed flow x N seeds.
2. Risk-aversion sweep for Avellaneda-Stoikov (gamma).
3. Markout curves (adverse selection) for naive vs Avellaneda-Stoikov.
4. One example trading day, plotted in detail.

Usage:  python experiments/run_experiments.py [--seeds 20] [--workers 2]
PnL is reported in dollars: 1 tick = $0.01, quotes are 5-share lots.
"""

from __future__ import annotations

import argparse
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from mmsim.metrics import markouts, summarize  # noqa: E402
from mmsim.simulator import MarketConfig, run  # noqa: E402
from mmsim.strategies import (AvellanedaStoikovStrategy,  # noqa: E402
                              LinearSkewStrategy, SymmetricStrategy)

OUT = ROOT / "results"
TICK = 0.01
INFORMED_LEVELS = [0.0, 0.5, 1.0, 2.0]
GAMMAS = [0.01, 0.03, 0.1, 0.3, 1.0]
MARKOUT_H = (1, 5, 10, 30, 60, 120, 300)

# Chart styling: validated categorical palette, one fixed color per strategy.
COLORS = {"symmetric": "#257de0", "linear_skew": "#f47230", "avellaneda_stoikov": "#00b894"}
LABELS = {"symmetric": "Symmetric (naive)", "linear_skew": "Linear skew",
          "avellaneda_stoikov": "Avellaneda–Stoikov"}
INK, INK2, GRID, AXIS = "#191919", "#666666", "#e7e7e7", "#c2c2c2"
plt.rcParams.update({
    "figure.dpi": 130, "font.size": 10, "axes.edgecolor": AXIS, "axes.labelcolor": INK2,
    "xtick.color": INK2, "ytick.color": INK2, "axes.grid": True, "grid.color": GRID,
    "grid.linewidth": 0.6, "axes.spines.top": False, "axes.spines.right": False,
    "axes.titlesize": 11, "axes.titlecolor": INK, "legend.frameon": False,
    "lines.linewidth": 1.6,
})


def make_strategy(name: str, gamma: float = 0.1):
    if name == "symmetric":
        return SymmetricStrategy(half_spread=1.5)
    if name == "linear_skew":
        return LinearSkewStrategy(half_spread=1.5, skew_per_lot=0.5)
    return AvellanedaStoikovStrategy(gamma=gamma)


def job(args):
    name, informed, seed, gamma = args
    r = run(make_strategy(name, gamma), MarketConfig(informed_rate=informed), seed=seed)
    s = summarize(r)
    s.update(informed_rate=informed, seed=seed, gamma=gamma)
    s["markouts"] = markouts(r, MARKOUT_H)
    return s


def to_dollars(df: pd.DataFrame) -> pd.DataFrame:
    for c in ("final_pnl", "max_drawdown"):
        df[c] = df[c] * TICK
    return df


def comparison(seeds: int, pool) -> pd.DataFrame:
    tasks = [(n, inf, s, 0.1) for n in COLORS for inf in INFORMED_LEVELS for s in range(seeds)]
    df = to_dollars(pd.DataFrame(pool.map(job, tasks)))
    df.drop(columns="markouts").to_csv(OUT / "comparison_runs.csv", index=False)

    g = df.groupby(["informed_rate", "strategy"], sort=False)
    table = pd.DataFrame({
        "mean PnL ($)": g.final_pnl.mean(),
        "std PnL ($)": g.final_pnl.std(),
        "PnL / std": g.final_pnl.mean() / g.final_pnl.std(),
        "max drawdown ($)": g.max_drawdown.mean(),
        "shares traded": g.volume.mean(),
        "spread capture (ticks/sh)": g.spread_capture.mean(),
        "60-step markout (ticks/sh)": g.markout_60.mean(),
        "mean |inventory|": g.mean_abs_inventory.mean(),
        "informed share of volume": g.informed_share.mean(),
    }).round(2)
    table.to_csv(OUT / "comparison_summary.csv")
    (OUT / "comparison_summary.md").write_text(table.to_markdown())

    # PnL distribution plot
    fig, axes = plt.subplots(1, len(INFORMED_LEVELS), figsize=(12, 3.8), sharey=True)
    for ax, inf in zip(axes, INFORMED_LEVELS):
        data = [df[(df.informed_rate == inf) & (df.strategy == n)].final_pnl for n in COLORS]
        bp = ax.boxplot(data, patch_artist=True, widths=0.55, showfliers=True,
                        medianprops=dict(color=INK, linewidth=1.2),
                        whiskerprops=dict(color=INK2), capprops=dict(color=INK2),
                        flierprops=dict(marker="o", markersize=3, markerfacecolor=INK2,
                                        markeredgecolor="none"))
        for patch, n in zip(bp["boxes"], COLORS):
            patch.set_facecolor(COLORS[n]); patch.set_edgecolor("white"); patch.set_alpha(0.9)
        ax.axhline(0, color=AXIS, linewidth=1)
        ax.set_xticks(range(1, 4), ["Naive", "Skew", "A–S"])
        ax.set_title(f"informed rate = {inf}/step")
        ax.grid(axis="x", visible=False)
    axes[0].set_ylabel("Final daily PnL ($)")
    fig.suptitle(f"Final PnL across {seeds} simulated days per box", color=INK, x=0.01, ha="left")
    fig.tight_layout()
    fig.savefig(OUT / "pnl_distribution.png")
    plt.close(fig)

    # Markout curves
    fig, axes = plt.subplots(1, 2, figsize=(10, 3.8), sharey=True)
    hs = (0, *MARKOUT_H)
    xs = np.arange(len(hs))   # evenly spaced; horizons are labels, not a linear scale
    for ax, inf in zip(axes, [0.0, 1.0]):
        for n in COLORS:
            sub = df[(df.informed_rate == inf) & (df.strategy == n)]
            curve = [np.mean([m[h] for m in sub.markouts]) for h in hs]
            ax.plot(xs, curve, color=COLORS[n], marker="o", markersize=4, label=LABELS[n])
        ax.axhline(0, color=AXIS, linewidth=1)
        ax.set_xticks(xs, [str(h) for h in hs])
        ax.set_xlabel("steps after fill")
        ax.set_title("no informed traders" if inf == 0 else f"informed rate = {inf}/step")
    axes[0].set_ylabel("markout (ticks per share)")
    axes[0].legend(loc="lower left")
    fig.suptitle("Markouts: how much each fill earned, measured h steps later",
                 color=INK, x=0.01, ha="left")
    fig.tight_layout()
    fig.savefig(OUT / "markouts.png")
    plt.close(fig)
    return table


def gamma_sweep(seeds: int, pool) -> pd.DataFrame:
    tasks = [("avellaneda_stoikov", 1.0, s, g) for g in GAMMAS for s in range(seeds)]
    df = to_dollars(pd.DataFrame(pool.map(job, tasks)))
    g = df.groupby("gamma")
    table = pd.DataFrame({
        "mean PnL ($)": g.final_pnl.mean(),
        "std PnL ($)": g.final_pnl.std(),
        "max drawdown ($)": g.max_drawdown.mean(),
        "shares traded": g.volume.mean(),
        "mean |inventory|": g.mean_abs_inventory.mean(),
    }).round(2)
    table.to_csv(OUT / "gamma_sweep.csv")
    (OUT / "gamma_sweep.md").write_text(table.to_markdown())

    fig, axes = plt.subplots(1, 2, figsize=(10, 3.6))
    c = COLORS["avellaneda_stoikov"]
    axes[0].plot(table.index, table["mean PnL ($)"], color=c, marker="o", markersize=5)
    axes[0].set_ylabel("mean daily PnL ($)")
    axes[1].plot(table.index, table["mean |inventory|"], color=c, marker="o", markersize=5)
    axes[1].set_ylabel("mean |inventory| (shares)")
    for ax in axes:
        ax.set_xscale("log")
        ax.set_xticks(GAMMAS, [str(g) for g in GAMMAS])
        ax.minorticks_off()
        ax.set_xlabel("risk aversion γ (log scale)")
    fig.suptitle("Avellaneda–Stoikov: effect of risk aversion (informed rate = 1.0)",
                 color=INK, x=0.01, ha="left")
    fig.tight_layout()
    fig.savefig(OUT / "gamma_sweep.png")
    plt.close(fig)
    return table


def example_day() -> None:
    cfg = MarketConfig(informed_rate=1.0)
    runs = {n: run(make_strategy(n), cfg, seed=0) for n in ("symmetric", "avellaneda_stoikov")}
    minutes = np.arange(cfg.steps) / 60

    fig, axes = plt.subplots(3, 1, figsize=(10, 8), sharex=True)
    r = runs["avellaneda_stoikov"]
    axes[0].plot(minutes, r.true_value * TICK, color=INK2, linewidth=1.0, label="true value")
    axes[0].plot(minutes, r.mid * TICK, color=COLORS["avellaneda_stoikov"], linewidth=1.0,
                 label="order book mid")
    axes[0].set_ylabel("price ($)")
    axes[0].legend(loc="lower left", bbox_to_anchor=(0, 1.0), borderaxespad=0.3, ncol=2)
    for n, rr in runs.items():
        axes[1].plot(minutes, rr.inventory, color=COLORS[n], linewidth=1.0, label=LABELS[n])
        axes[2].plot(minutes, rr.pnl * TICK, color=COLORS[n], label=LABELS[n])
    axes[1].axhline(0, color=AXIS, linewidth=1)
    axes[1].set_ylabel("inventory (shares)")
    axes[1].legend(loc="lower left", bbox_to_anchor=(0, 1.0), borderaxespad=0.3, ncol=2)
    axes[2].axhline(0, color=AXIS, linewidth=1)
    axes[2].set_ylabel("PnL ($)")
    axes[2].set_xlabel("minutes into the session")
    fig.suptitle("One simulated day (seed 0, informed rate = 1.0)", color=INK, x=0.01, ha="left")
    fig.tight_layout()
    fig.savefig(OUT / "example_day.png")
    plt.close(fig)

    # Zoomed view of quotes, showing inventory skew
    lo, hi = 6000, 6300
    t = np.arange(lo, hi)
    fig, axes = plt.subplots(2, 1, figsize=(10, 5.5), sharex=True,
                             gridspec_kw={"height_ratios": [2, 1]})
    axes[0].plot(t, r.mid[lo:hi] * TICK, color=INK, linewidth=1.2, label="book mid")
    axes[0].plot(t, r.true_value[lo:hi] * TICK, color=INK2, linewidth=1.0, linestyle="--",
                 label="true value")
    axes[0].step(t, r.bid_quote[lo:hi] * TICK, where="post", color=COLORS["symmetric"],
                 linewidth=1.2, label="our bid")
    axes[0].step(t, r.ask_quote[lo:hi] * TICK, where="post", color=COLORS["linear_skew"],
                 linewidth=1.2, label="our ask")
    axes[0].set_ylabel("price ($)")
    axes[0].legend(loc="lower left", bbox_to_anchor=(0, 1.0), borderaxespad=0.3, ncol=4)
    axes[1].step(t, r.inventory[lo:hi], where="post", color=COLORS["avellaneda_stoikov"])
    axes[1].axhline(0, color=AXIS, linewidth=1)
    axes[1].set_ylabel("inventory")
    axes[1].set_xlabel("step")
    fig.suptitle("Avellaneda–Stoikov quotes up close: long inventory pushes both quotes down",
                 color=INK, x=0.01, ha="left")
    fig.tight_layout()
    fig.savefig(OUT / "quotes_zoom.png")
    plt.close(fig)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--seeds", type=int, default=20)
    ap.add_argument("--workers", type=int, default=2)
    args = ap.parse_args()
    OUT.mkdir(exist_ok=True)
    with ProcessPoolExecutor(args.workers) as pool:
        print(comparison(args.seeds, pool).to_string(), "\n")
        print(gamma_sweep(args.seeds, pool).to_string(), "\n")
    example_day()
    print(f"wrote results to {OUT}")


if __name__ == "__main__":
    main()

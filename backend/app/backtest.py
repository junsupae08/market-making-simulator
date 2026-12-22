"""Cross-sectional factor backtester: the reference implementation and its analytics.

``run_portfolio`` is written to be read. The web app and the overfitting study use the
C++ kernel in backend/native, through ``run_native``, because this version takes several
seconds on a long weekly backtest. Tests hold the two to the same answer.

Timeline at each rebalance date t:
  * the composite score uses closes up to and including t;
  * trades execute at the close of t + ``lag`` (default 1 day, so there is no
    same-bar look-ahead);
  * positions drift with prices until the next rebalance (buy-and-hold inside
    each period, not daily re-weighting);
  * costs = turnover x cost_bps, charged on the execution day.

Long/short mode: long the top quantile, short the bottom, equal weight inside
each leg, 100% long and 100% short gross. Long-only mode: top quantile only,
100% invested.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd

TRADING_DAYS = 252
MIN_NAMES = 20


@dataclass
class BacktestParams:
    weights: dict[str, float]
    rebalance_days: int = 21
    quantile: float = 0.1
    cost_bps: float = 5.0
    lag: int = 1
    mode: str = "long_short"  # or "long_only"
    sector_neutral: bool = True
    beta_neutral: bool = False
    start: str | None = None
    end: str | None = None
    universe: str = "pit"  # point-in-time members, or "today" for the biased shortcut


def rebalance_dates(index: pd.DatetimeIndex, first_valid: pd.Timestamp, every: int) -> list:
    pos = int(index.searchsorted(first_valid))
    return list(index[pos::every])


def target_weights(
    score: pd.Series, q: float, mode: str, betas: pd.Series | None = None
) -> pd.Series:
    """Equal-weight top/bottom buckets. If ``betas`` is given (long/short only),
    the short leg is scaled so that long-leg beta equals short-leg beta, i.e. the
    book is approximately market-neutral ex ante (scale clipped to [0.5, 2])."""
    s = score.dropna()
    n = len(s)
    if n < MIN_NAMES:
        return pd.Series(dtype=float)
    k = max(1, int(round(n * q)))
    if mode == "long_short":
        k = min(k, n // 2)  # keep the legs disjoint
    ranked = s.sort_values(kind="stable")  # ties broken by column order
    w = pd.Series(0.0, index=s.index)
    w[ranked.index[-k:]] = 1.0 / k
    if mode == "long_short":
        w[ranked.index[:k]] = -1.0 / k
        if betas is not None:
            b = betas.reindex(w.index).fillna(1.0)
            long_beta = float((w[w > 0] * b[w > 0]).sum())
            short_beta = float((-w[w < 0] * b[w < 0]).sum())
            if short_beta > 0:
                scale = min(max(long_beta / short_beta, 0.5), 2.0)
                w[w < 0] *= scale
    return w[w != 0]


def run_portfolio(
    score: pd.DataFrame, close: pd.DataFrame, p: BacktestParams, betas: pd.DataFrame | None = None
) -> dict:
    """Simulate the strategy. Returns daily net returns, holdings log and turnover."""
    rets = close.pct_change(fill_method=None)
    idx = close.index
    valid = score.notna().sum(axis=1) >= MIN_NAMES
    if p.start:
        valid &= idx >= pd.Timestamp(p.start)
    if p.end:
        valid &= idx <= pd.Timestamp(p.end)
    if not valid.any():
        raise ValueError("no dates with enough valid scores in the selected range")
    first = valid[valid].index[0]
    last = valid[valid].index[-1]
    rdates = [d for d in rebalance_dates(idx, first, p.rebalance_days) if d <= last]

    daily = pd.Series(0.0, index=idx)
    gross = pd.Series(0.0, index=idx)
    costs = pd.Series(0.0, index=idx)
    turnover_log, holdings_log = [], []
    prev_w = pd.Series(dtype=float)  # drifted weights just before the next trade

    end_pos = int(idx.searchsorted(last)) + p.lag
    end_pos = min(end_pos, len(idx) - 1)

    for i, d in enumerate(rdates):
        b_row = betas.loc[d] if (betas is not None and p.beta_neutral) else None
        tw = target_weights(score.loc[d], p.quantile, p.mode, b_row)
        exec_pos = int(idx.searchsorted(d)) + p.lag
        if exec_pos >= len(idx):
            break
        # Hold from the close of exec_pos through the close of the next execution
        # day (inclusive): returns on day k are close[k-1] -> close[k].
        hold_end = (
            (int(idx.searchsorted(rdates[i + 1])) + p.lag) if i + 1 < len(rdates) else end_pos
        )
        nxt = min(hold_end, len(idx) - 1) + 1  # exclusive slice bound
        # Turnover vs. drifted previous book
        allk = tw.index.union(prev_w.index)
        to = float(
            (tw.reindex(allk, fill_value=0) - prev_w.reindex(allk, fill_value=0)).abs().sum()
        )
        turnover_log.append({"date": idx[exec_pos], "turnover": to})
        cost = to * p.cost_bps / 1e4
        holdings_log.append(
            {"date": d, "long": list(tw[tw > 0].index), "short": list(tw[tw < 0].index)}
        )

        # Buy-and-hold over [exec_pos+1, nxt)
        period = rets.iloc[exec_pos + 1 : nxt][tw.index].fillna(0.0)
        if period.empty:
            prev_w = tw
            costs.iloc[exec_pos] += cost
            continue
        growth = (1 + period).cumprod()
        longs = tw[tw > 0]
        shorts = -tw[tw < 0]
        long_val = (
            growth[longs.index].mul(longs, axis=1).sum(axis=1)
            if len(longs)
            else 0 * growth.iloc[:, 0]
        )
        short_val = (
            growth[shorts.index].mul(shorts, axis=1).sum(axis=1)
            if len(shorts)
            else 0 * growth.iloc[:, 0]
        )
        # P&L relative to starting capital (1.0)
        pnl = (long_val - longs.sum()) - (short_val - shorts.sum())
        equity_path = 1 + pnl
        prev_eq = equity_path.shift(1).fillna(1.0)
        period_ret = (equity_path - prev_eq) / prev_eq
        gross.iloc[exec_pos + 1 : nxt] = period_ret.values
        costs.iloc[exec_pos] += cost
        # Drifted weights at end of period, as a fraction of equity
        end_eq = float(equity_path.iloc[-1])
        lw = growth[longs.index].iloc[-1] * longs / end_eq if len(longs) else pd.Series(dtype=float)
        sw = (
            -(growth[shorts.index].iloc[-1] * shorts) / end_eq
            if len(shorts)
            else pd.Series(dtype=float)
        )
        prev_w = pd.concat([lw, sw])

    daily = gross - costs
    start_pos = int(idx.searchsorted(rdates[0])) + p.lag if rdates else 0
    daily = daily.iloc[start_pos : end_pos + 1]
    gross = gross.iloc[start_pos : end_pos + 1]
    return {
        "returns": daily,
        "gross_returns": gross,
        "turnover": pd.DataFrame(turnover_log),
        "holdings": holdings_log,
        "rebalance_dates": rdates,
    }


def run_native(engine, score_ok: pd.DataFrame, columns: list[str], p: BacktestParams) -> dict:
    """Same contract as ``run_portfolio``. ``score_ok`` says which stocks can be scored."""
    idx = score_ok.index
    valid = score_ok.sum(axis=1).to_numpy() >= MIN_NAMES
    if p.start:
        valid &= idx >= pd.Timestamp(p.start)
    if p.end:
        valid &= idx <= pd.Timestamp(p.end)
    where = np.flatnonzero(valid)
    if not len(where) or where[0] + p.lag >= len(idx):
        raise ValueError("no dates with enough valid scores in the selected range")
    first, last = int(where[0]), int(where[-1])
    out = engine.run(
        [p.weights.get(k, 0.0) for k in columns],
        p.rebalance_days,
        p.quantile,
        p.cost_bps,
        p.lag,
        p.mode == "long_short",
        p.beta_neutral,
        first,
        last,
    )
    span = slice(first + p.lag, min(last + p.lag, len(idx) - 1) + 1)
    net = out["returns"].copy()
    gross = net.copy()
    gross[out["exec"]] += out["turnover"] * p.cost_bps * 1e-4
    names = score_ok.columns
    return {
        "returns": pd.Series(net, idx)[span],
        "gross_returns": pd.Series(gross, idx)[span],
        "turnover": pd.DataFrame({"date": idx[out["exec"]], "turnover": out["turnover"]}),
        "holdings": [
            {
                "date": idx[out["signal"][-1]],
                "long": sorted(names[out["longs"]]),
                "short": sorted(names[out["shorts"]]),
            }
        ],
        "rebalance_dates": list(idx[out["signal"]]),
    }


def perf_stats(r: pd.Series, bench: pd.Series | None = None) -> dict:
    r = r.dropna()
    n = len(r)
    if n < 2:
        return {}
    eq = (1 + r).cumprod()
    total = float(eq.iloc[-1] - 1)
    years = n / TRADING_DAYS
    cagr = float(eq.iloc[-1] ** (1 / years) - 1) if eq.iloc[-1] > 0 else -1.0
    vol = float(r.std() * np.sqrt(TRADING_DAYS))
    sharpe = float(r.mean() / r.std() * np.sqrt(TRADING_DAYS)) if r.std() > 0 else 0.0
    downside = r[r < 0].std()
    sortino = (
        float(r.mean() / downside * np.sqrt(TRADING_DAYS)) if downside and downside > 0 else 0.0
    )
    dd = eq / eq.cummax() - 1
    mdd = float(dd.min())
    out = {
        "total_return": total,
        "cagr": cagr,
        "volatility": vol,
        "sharpe": sharpe,
        "sortino": sortino,
        "max_drawdown": mdd,
        "calmar": float(cagr / abs(mdd)) if mdd < 0 else 0.0,
        "hit_rate": float((r > 0).mean()),
        "best_day": float(r.max()),
        "worst_day": float(r.min()),
        "skew": float(r.skew()),
        "days": n,
    }
    if bench is not None:
        b = bench.reindex(r.index).fillna(0.0)
        if b.std() > 0:
            beta = float(np.cov(r, b)[0, 1] / b.var())
            alpha = float((r.mean() - beta * b.mean()) * TRADING_DAYS)
            resid = r - beta * b
            out.update(
                beta=beta,
                alpha=alpha,
                correlation=float(r.corr(b)),
                info_ratio=float(resid.mean() / resid.std() * np.sqrt(TRADING_DAYS))
                if resid.std() > 0
                else 0.0,
            )
    return out


def rank_ic(score: pd.DataFrame, fwd: pd.DataFrame, dates) -> pd.Series:
    """Spearman correlation of score vs forward return across tickers, per date."""
    s = score.loc[dates]
    f = fwd.loc[dates].reindex(columns=s.columns)
    mask = s.notna() & f.notna()
    s = s.where(mask).rank(axis=1)
    f = f.where(mask).rank(axis=1)
    sd = s.sub(s.mean(axis=1), axis=0)
    fd = f.sub(f.mean(axis=1), axis=0)
    num = (sd * fd).sum(axis=1)
    den = np.sqrt((sd**2).sum(axis=1) * (fd**2).sum(axis=1))
    ic = num / den.replace(0, np.nan)
    return ic[mask.sum(axis=1) >= 20].dropna()


def ic_summary(ic: pd.Series, periods_per_year: float) -> dict:
    if len(ic) < 2:
        return {
            "mean": None,
            "std": None,
            "ir": None,
            "t_stat": None,
            "hit_rate": None,
            "n": len(ic),
        }
    m, sd = float(ic.mean()), float(ic.std())
    return {
        "mean": m,
        "std": sd,
        "ir": float(m / sd * np.sqrt(periods_per_year)) if sd > 0 else None,
        "t_stat": float(m / sd * np.sqrt(len(ic))) if sd > 0 else None,
        "hit_rate": float((ic > 0).mean()),
        "n": int(len(ic)),
    }


def forward_returns(close: pd.DataFrame, horizon: int, lag: int) -> pd.DataFrame:
    """Return from close[t+lag] to close[t+lag+horizon], aligned at t."""
    return close.shift(-(lag + horizon)) / close.shift(-lag) - 1


def quantile_returns(
    score: pd.DataFrame, fwd: pd.DataFrame, dates, n_q: int, periods_per_year: float
) -> list[dict]:
    s, f = score.loc[dates], fwd.loc[dates].reindex(columns=score.columns)
    ok = s.notna() & f.notna()
    ok = ok[ok.sum(axis=1) >= n_q * 5]
    if ok.empty:
        return []
    s, f = s.loc[ok.index].where(ok), f.loc[ok.index].where(ok)
    n = ok.sum(axis=1)
    bucket = np.ceil(s.rank(axis=1, method="first").mul(n_q).div(n, axis=0) - 1e-9) - 1
    mean = pd.Series({q: f.where(bucket == q).mean(axis=1).mean() for q in range(n_q)})
    return [
        {
            "quantile": int(q) + 1,
            "period_return": float(v),
            "annualized": float((1 + v) ** periods_per_year - 1),
        }
        for q, v in mean.items()
    ]


def monthly_table(r: pd.Series) -> list[dict]:
    m = (1 + r).groupby([r.index.year, r.index.month]).prod() - 1
    out = []
    for (y, mo), v in m.items():
        out.append({"year": int(y), "month": int(mo), "ret": float(v)})
    yr = (1 + r).groupby(r.index.year).prod() - 1
    for y, v in yr.items():
        out.append({"year": int(y), "month": 0, "ret": float(v)})
    return out


def drawdown_series(r: pd.Series) -> pd.Series:
    eq = (1 + r).cumprod()
    return eq / eq.cummax() - 1


def rolling_sharpe(r: pd.Series, window: int = 126) -> pd.Series:
    return (r.rolling(window).mean() / r.rolling(window).std() * np.sqrt(TRADING_DAYS)).dropna()

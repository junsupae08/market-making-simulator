"""Cross-sectional equity factors.

Every price factor is computed as a full (date x ticker) panel using only
information available at each date's close, so the same code serves the
live screener (last row) and the historical backtest (all rows).

Pipeline: raw factor -> winsorize (1st/99th pct per date) -> z-score per date
-> optional sector neutralization -> weighted composite.
Sign convention: a higher z-score means more attractive to own.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass

import numpy as np
import pandas as pd

TRADING_DAYS = 252


@dataclass(frozen=True)
class Factor:
    key: str
    name: str
    category: str
    description: str
    default_weight: float
    backtestable: bool = True


FACTORS: list[Factor] = [
    Factor(
        "mom_12_1",
        "Momentum 12-1",
        "Momentum",
        "Return from 12 months ago to 1 month ago. Skipping the latest month avoids the "
        "short-term reversal effect (Jegadeesh & Titman 1993).",
        1.0,
    ),
    Factor(
        "mom_6_1",
        "Momentum 6-1",
        "Momentum",
        "Return from 6 months ago to 1 month ago. A medium-horizon trend signal.",
        0.5,
    ),
    Factor(
        "high_52w",
        "52-Week High",
        "Momentum",
        "Price divided by its 52-week high. Stocks near their highs tend to keep "
        "outperforming (George & Hwang 2004).",
        0.5,
    ),
    Factor(
        "trend",
        "Trend (200D)",
        "Trend",
        "Distance of price above its 200-day moving average.",
        0.25,
    ),
    Factor(
        "reversal_1m",
        "1M Reversal",
        "Mean Reversion",
        "Negative of the last-month return. Last month's losers tend to bounce (Lehmann 1990).",
        0.5,
    ),
    Factor(
        "rsi",
        "RSI Oversold",
        "Mean Reversion",
        "Negative of the distance of 14-day RSI from 50. Oversold scores high.",
        0.0,
    ),
    Factor(
        "low_vol",
        "Low Volatility",
        "Risk",
        "Negative of 3-month realized volatility. The low-volatility anomaly (Ang et al. 2006).",
        0.5,
    ),
    Factor(
        "low_beta",
        "Low Beta",
        "Risk",
        "Negative of 1-year beta to SPY. Betting against beta (Frazzini & Pedersen 2014).",
        0.0,
    ),
    Factor(
        "value",
        "Value",
        "Fundamental",
        "Average of earnings yield (E/P) and book-to-price. Uses today's fundamentals, so "
        "it is left out of backtests.",
        0.5,
        backtestable=False,
    ),
    Factor(
        "quality",
        "Quality",
        "Fundamental",
        "Average of ROE, profit margin and gross margin. Uses today's fundamentals, so it "
        "is left out of backtests.",
        0.5,
        backtestable=False,
    ),
]
FACTOR_KEYS = [f.key for f in FACTORS]
PRICE_FACTORS = [f.key for f in FACTORS if f.backtestable]
DEFAULT_WEIGHTS = {f.key: f.default_weight for f in FACTORS}


def factor_meta() -> list[dict]:
    return [asdict(f) for f in FACTORS]


def rsi(close: pd.DataFrame | pd.Series, n: int = 14):
    delta = close.diff()
    gain = delta.clip(lower=0).ewm(alpha=1 / n, min_periods=n, adjust=False).mean()
    loss = (-delta.clip(upper=0)).ewm(alpha=1 / n, min_periods=n, adjust=False).mean()
    rs = gain / loss.replace(0, np.nan)
    out = 100 - 100 / (1 + rs)
    return out.where(loss != 0, 100.0).where(gain.notna())


def rolling_beta(rets: pd.DataFrame, mkt: pd.Series, n: int = TRADING_DAYS) -> pd.DataFrame:
    mp = n // 2
    m = mkt.reindex(rets.index)
    mean_r = rets.rolling(n, min_periods=mp).mean()
    mean_m = m.rolling(n, min_periods=mp).mean()
    mean_rm = rets.mul(m, axis=0).rolling(n, min_periods=mp).mean()
    var_m = m.rolling(n, min_periods=mp).var(ddof=0)
    cov = mean_rm - mean_r.mul(mean_m, axis=0)
    return cov.div(var_m, axis=0)


def compute_price_factors(close: pd.DataFrame, benchmark: pd.Series) -> dict[str, pd.DataFrame]:
    """Raw (un-normalized) price-based factor panels. Higher = more attractive."""
    rets = close.pct_change(fill_method=None)
    logret = np.log(close).diff()
    c21 = close.shift(21)
    out = {
        "mom_12_1": c21 / close.shift(252) - 1,
        "mom_6_1": c21 / close.shift(126) - 1,
        "high_52w": close / close.rolling(252, min_periods=200).max(),
        "trend": close / close.rolling(200, min_periods=180).mean() - 1,
        "reversal_1m": -(close / c21 - 1),
        "rsi": -(rsi(close) - 50),
        "low_vol": -(logret.rolling(63, min_periods=50).std() * np.sqrt(TRADING_DAYS)),
        "low_beta": -rolling_beta(rets, benchmark.pct_change(fill_method=None)),
    }
    return out


def fundamental_factors(fund: dict[str, dict], tickers: list[str]) -> dict[str, pd.Series]:
    """Snapshot value/quality raw scores (Series indexed by ticker)."""
    df = pd.DataFrame({t: fund.get(t, {}) for t in tickers}).T.reindex(tickers)

    def num(col: str) -> pd.Series:
        if col not in df:
            return pd.Series(np.nan, index=tickers)
        return pd.to_numeric(df[col], errors="coerce")

    fpe, pe, pb = num("forward_pe"), num("pe"), num("pb")
    ey = (1 / fpe.where(fpe > 0)).fillna(1 / pe.where(pe > 0))
    bp = 1 / pb.where(pb > 0)
    value = pd.concat([_z_series(ey), _z_series(bp)], axis=1).mean(axis=1)
    quality = pd.concat(
        [
            _z_series(num("roe").clip(-1, 1)),
            _z_series(num("profit_margin")),
            _z_series(num("gross_margin")),
        ],
        axis=1,
    ).mean(axis=1)
    return {"value": value, "quality": quality}


def _z_series(s: pd.Series, clip: float = 3.0) -> pd.Series:
    s = s.astype(float)
    lo, hi = s.quantile(0.01), s.quantile(0.99)
    s = s.clip(lo, hi)
    sd = s.std()
    if not sd or not np.isfinite(sd):
        return s * np.nan
    return ((s - s.mean()) / sd).clip(-clip, clip)


def cross_sectional_z(df: pd.DataFrame, clip: float = 3.0) -> pd.DataFrame:
    """Winsorize at 1/99 pct and z-score each row (date) across tickers."""
    lo = df.quantile(0.01, axis=1)
    hi = df.quantile(0.99, axis=1)
    w = df.clip(lower=lo, upper=hi, axis=0)
    mu = w.mean(axis=1)
    sd = w.std(axis=1).replace(0, np.nan)
    return w.sub(mu, axis=0).div(sd, axis=0).clip(-clip, clip)


def sector_neutralize(z: pd.DataFrame, sectors: pd.Series) -> pd.DataFrame:
    """Subtract the per-date sector mean so scores compare stocks within sectors."""
    out = z.copy()
    for _, members in sectors.groupby(sectors):
        cols = [c for c in members.index if c in z.columns]
        if cols:
            out[cols] = z[cols].sub(z[cols].mean(axis=1), axis=0)
    return out


def composite(
    zs: dict[str, pd.DataFrame], weights: dict[str, float], min_coverage: float = 0.5
) -> pd.DataFrame:
    """Weighted average of available factor z-scores.

    Missing factors are dropped and the remaining weights renormalized, as long
    as at least ``min_coverage`` of the total absolute weight is present.
    """
    keys = [k for k, w in weights.items() if w and k in zs]
    if not keys:
        raise ValueError("at least one factor needs a non-zero weight")
    total = sum(abs(weights[k]) for k in keys)
    num = None
    cov = None
    for k in keys:
        z = zs[k]
        w = weights[k]
        contrib = z.fillna(0.0) * w
        present = z.notna() * abs(w)
        num = contrib if num is None else num.add(contrib, fill_value=0)
        cov = present if cov is None else cov.add(present, fill_value=0)
    score = num / cov.replace(0, np.nan)
    return score.where(cov >= min_coverage * total)

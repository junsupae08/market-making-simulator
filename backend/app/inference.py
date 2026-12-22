"""Statistics for judging a backtest that was picked from many.

Every function takes per-period (daily) returns and works in daily Sharpe units
unless its name says otherwise.
"""

from __future__ import annotations

from itertools import combinations
from math import lgamma

import factorlab_native as native
import numpy as np
from scipy.stats import kurtosis, norm, skew

ANN = np.sqrt(252)
EULER = 0.5772156649015329


def sharpe(r: np.ndarray) -> np.ndarray:
    """Daily Sharpe ratio down axis 0."""
    sd = r.std(axis=0, ddof=1)
    return np.divide(r.mean(axis=0), sd, out=np.zeros_like(sd), where=sd > 0)


def sharpe_se(r: np.ndarray) -> float:
    """Standard error of the daily Sharpe, allowing for skew and fat tails (Mertens 2002)."""
    sr = float(sharpe(r))
    g3, g4 = float(skew(r)), float(kurtosis(r, fisher=False))
    return float(np.sqrt((1 - g3 * sr + (g4 - 1) / 4 * sr**2) / (len(r) - 1)))


def probabilistic_sharpe(r: np.ndarray, benchmark: float = 0.0) -> float:
    """P(true Sharpe > benchmark), Bailey & Lopez de Prado (2012)."""
    return float(norm.cdf((float(sharpe(r)) - benchmark) / sharpe_se(r)))


def newey_west_t(r: np.ndarray, lags: int | None = None) -> float:
    """t-statistic of the mean with a Bartlett-kernel HAC variance."""
    n = len(r)
    lags = int(4 * (n / 100) ** (2 / 9)) if lags is None else lags
    e = r - r.mean()
    var = e @ e / n
    for k in range(1, lags + 1):
        var += 2 * (1 - k / (lags + 1)) * (e[k:] @ e[:-k]) / n
    return float(r.mean() / np.sqrt(var / n)) if var > 0 else 0.0


def effective_trials(returns: np.ndarray) -> float:
    """Number of independent bets in a set of correlated strategies.

    Participation ratio of the correlation matrix eigenvalues, (sum l)^2 / sum l^2.
    It equals N for uncorrelated strategies and 1 for identical ones.
    """
    keep = returns.std(axis=0) > 0
    c = np.corrcoef(returns[:, keep], rowvar=False)
    c = np.atleast_2d(c)
    return float(c.shape[0] ** 2 / (c**2).sum())


def expected_max_sharpe(n_trials: float, sr_std: float) -> float:
    """Expected best Sharpe among n independent trials that all have zero true Sharpe."""
    if n_trials <= 1:
        return 0.0
    a = norm.ppf(1 - 1 / n_trials)
    b = norm.ppf(1 - 1 / (n_trials * np.e))
    return float(sr_std * ((1 - EULER) * a + EULER * b))


def deflated_sharpe(r: np.ndarray, n_trials: float, sr_std: float) -> dict:
    """PSR measured against the best Sharpe that luck alone would produce.

    Bailey & Lopez de Prado (2014).
    """
    hurdle = expected_max_sharpe(n_trials, sr_std)
    return {"hurdle": hurdle * ANN, "probability": probabilistic_sharpe(r, hurdle)}


def expected_best_of(sharpes: np.ndarray, sizes: np.ndarray) -> np.ndarray:
    """Expected maximum of a random subset of each size, without simulation.

    With x sorted ascending, the maximum of a random n-subset of N is x[i] with
    probability C(i, n-1) / C(N, n) (i counted from 0). ``sharpes`` is (..., N);
    the result is (..., len(sizes)).
    """
    x = np.sort(sharpes, axis=-1)
    N = x.shape[-1]
    lg = np.array([lgamma(i + 1) for i in range(N + 1)])
    p = np.zeros((N, len(sizes)))
    for j, n in enumerate(sizes):
        i = np.arange(n - 1, N)
        choose = lg[i] - lg[n - 1] - lg[i - n + 1]
        total = lg[N] - lg[n] - lg[N - n]
        p[i, j] = np.exp(choose - total)
    return x @ p


def pbo(returns: np.ndarray, blocks: int = 14) -> dict:
    """Probability of backtest overfitting by CSCV (Bailey et al. 2015).

    Split the days into equal blocks. For every way of taking half the blocks as
    in-sample, pick the best strategy there and find its rank on the other half.
    PBO is how often the in-sample winner lands in the bottom half.
    """
    T = returns.shape[0] // blocks * blocks
    b = returns[:T].reshape(blocks, -1, returns.shape[1])
    n = b.shape[1] * blocks // 2
    s1, s2 = b.sum(axis=1), (b**2).sum(axis=1)
    combos = np.array(list(combinations(range(blocks), blocks // 2)))
    pick = np.zeros((len(combos), blocks))
    pick[np.arange(len(combos))[:, None], combos] = 1.0

    def sr(sel):
        m = sel @ s1 / n
        v = np.maximum(sel @ s2 / n - m**2, 1e-300)
        return m / np.sqrt(v)

    inside, outside = sr(pick), sr(1 - pick)
    row = np.arange(len(combos))
    best = inside.argmax(axis=1)
    chosen = outside[row, best]
    rank = ((outside < chosen[:, None]).sum(axis=1) + 1) / (returns.shape[1] + 1)
    logit = np.log(rank / (1 - rank))
    is_best, oos_best = inside[row, best] * ANN, chosen * ANN
    slope, intercept = np.polyfit(is_best, oos_best, 1) if np.ptp(is_best) > 0 else (0.0, 0.0)
    return {
        "pbo": float((logit <= 0).mean()),
        "splits": len(combos),
        "rank": rank,
        "is_sharpe": is_best,
        "oos_sharpe": oos_best,
        "slope": float(slope),
        "intercept": float(intercept),
        "prob_oos_loss": float((oos_best < 0).mean()),
    }


def spa(returns: np.ndarray, resamples: int = 2000, mean_block: float = 21, seed: int = 0) -> dict:
    """Is the best strategy better than zero once you account for the search?

    White's Reality Check (2000) and Hansen's SPA test (2005) by stationary
    bootstrap. SPA studentizes each strategy and stops hopeless ones from
    inflating the null, so it has more power than the Reality Check.
    """
    T = returns.shape[0]
    x = returns[:, returns.std(axis=0) > 0]
    mean = x.mean(axis=0)
    boot = native.bootstrap_means(x, resamples, mean_block, seed)
    dev = np.sqrt(T) * (boot - mean)
    omega = np.maximum(dev.std(axis=0), 1e-12)
    t = np.sqrt(T) * mean / omega
    rc = float((dev.max(axis=1) >= np.sqrt(T) * mean.max()).mean())
    # Only strategies that are not clearly bad are recentred at zero.
    clearly_bad = t < -np.sqrt(2 * np.log(np.log(T)))
    shift = np.where(clearly_bad, t, 0.0)
    null = np.maximum((dev / omega + shift).max(axis=1), 0.0)
    stat = max(float(t.max()), 0.0)
    return {"reality_check_p": rc, "spa_p": float((null >= stat).mean()), "statistic": stat}

// Cross-sectional backtest kernel.
//
// This is a second implementation of app/backtest.py::run_portfolio, which stays
// as the readable reference; tests require the two to agree. It exists because the
// placebo test needs hundreds of thousands of backtests, not one.
//
// Work is split in two so placebos are cheap:
//   build_book  scores and ranks the universe at each rebalance;
//   advance     turns one rebalance's name lists into daily P&L.
// Shuffling which stock owns which score does not change the ranking, only the
// names in it. So a placebo reuses the book and relabels it, and never sorts.

#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <limits>
#include <numeric>
#include <span>
#include <vector>

#include "random.hpp"

namespace fl {

constexpr double kTradingDays = 252.0;
constexpr int kMinNames = 20;

struct Market {
    std::size_t days = 0;
    std::size_t stocks = 0;
    std::size_t factors = 0;
    const double* growth = nullptr;          // [stock][day], cumulative growth, never NaN
    const float* z = nullptr;                // [factor][day][stock], NaN = missing
    const float* beta = nullptr;             // [day][stock], NaN = missing
    const std::uint8_t* eligible = nullptr;  // [day][stock]
};

struct Config {
    std::span<const double> weights;
    int rebalance_days = 21;
    double quantile = 0.1;
    double cost_bps = 5.0;
    int lag = 1;
    bool long_short = true;
    bool beta_neutral = true;
};

struct Range {
    std::size_t first_signal = 0;
    std::size_t last_signal = 0;  // inclusive
};

struct Period {
    std::size_t signal_day = 0;
    std::size_t exec = 0;  // trade at this close
    std::size_t len = 0;   // days held: exec + 1 .. exec + len
    std::size_t offset = 0;
};

// Everything about a rebalance calendar that no strategy or placebo can change.
// paths holds P_i(exec + 1 + t) / P_i(exec) as [period][stock][t], so one period
// of the whole universe is a few dozen KB of contiguous memory.
struct Schedule {
    std::vector<Period> periods;
    std::vector<double> paths;

    Schedule(const Market& m, int every, int lag, Range range) {
        const std::size_t end = std::min(range.last_signal + lag, m.days - 1);
        for (std::size_t d = range.first_signal; d <= range.last_signal && d + lag < m.days;
             d += static_cast<std::size_t>(every))
            periods.push_back({d, d + lag, 0, 0});
        std::size_t total = 0;
        for (std::size_t r = 0; r < periods.size(); ++r) {
            Period& p = periods[r];
            // Hold through the close of the next execution day: that day's return
            // belongs to the outgoing book.
            p.len = (r + 1 < periods.size() ? periods[r + 1].exec : end) - p.exec;
            p.offset = total;
            total += p.len * m.stocks;
        }
        paths.resize(total);
        for (const Period& p : periods)
            for (std::size_t i = 0; i < m.stocks; ++i) {
                const double* g = m.growth + i * m.days + p.exec;
                double* out = paths.data() + p.offset + i * p.len;
                for (std::size_t t = 0; t < p.len; ++t) out[t] = g[t + 1] / g[0];
            }
    }
};

struct Rebalance {
    std::vector<std::int32_t> longs;
    std::vector<std::int32_t> shorts;
    std::vector<std::uint8_t> scored;  // which stocks had a score that day
    int scored_id = 0;                 // equal ids within a period mean equal `scored`
};

using Book = std::vector<Rebalance>;

// Weighted mean of the factors that are present, or NaN if less than half of the
// total absolute weight is present.
inline void composite_scores(const Market& m, std::span<const double> w, std::size_t day,
                             std::vector<double>& score) {
    const double nan = std::numeric_limits<double>::quiet_NaN();
    std::vector<double> num(m.stocks, 0.0), cov(m.stocks, 0.0);
    double total = 0.0;
    for (std::size_t f = 0; f < m.factors; ++f) {
        if (w[f] == 0.0) continue;
        const double aw = std::abs(w[f]);
        total += aw;
        const float* row = m.z + (f * m.days + day) * m.stocks;
        for (std::size_t i = 0; i < m.stocks; ++i) {
            if (std::isnan(row[i])) continue;
            num[i] += w[f] * static_cast<double>(row[i]);
            cov[i] += aw;
        }
    }
    const std::uint8_t* ok = m.eligible + day * m.stocks;
    score.assign(m.stocks, nan);
    for (std::size_t i = 0; i < m.stocks; ++i)
        if (ok[i] && cov[i] > 0.0 && cov[i] >= 0.5 * total) score[i] = num[i] / cov[i];
}

inline Book build_book(const Market& m, const Config& c, const Schedule& schedule) {
    Book book;
    std::vector<double> score;
    std::vector<std::int32_t> order;
    // Ties are broken by column, so the result is a function of the input alone.
    const auto less = [&](std::int32_t a, std::int32_t b) {
        return score[a] != score[b] ? score[a] < score[b] : a < b;
    };
    book.reserve(schedule.periods.size());
    for (const Period& period : schedule.periods) {
        composite_scores(m, c.weights, period.signal_day, score);
        Rebalance r;
        r.scored.resize(m.stocks);
        order.clear();
        for (std::size_t i = 0; i < m.stocks; ++i) {
            r.scored[i] = !std::isnan(score[i]);
            if (r.scored[i]) order.push_back(static_cast<std::int32_t>(i));
        }
        const std::size_t n = order.size();
        if (n >= static_cast<std::size_t>(kMinNames)) {
            // nearbyint rounds half to even, like Python's round().
            // The n / 2 cap keeps the two legs disjoint when quantile = 0.5 and n is odd.
            const auto rounded =
                static_cast<std::size_t>(std::nearbyint(static_cast<double>(n) * c.quantile));
            const std::size_t k = std::clamp<std::size_t>(rounded, 1, c.long_short ? n / 2 : n);
            // Selection, not a sort: only the two tails matter.
            std::nth_element(order.begin(), order.end() - k, order.end(), less);
            r.longs.assign(order.end() - k, order.end());
            if (c.long_short) {
                std::nth_element(order.begin(), order.begin() + k, order.end() - k, less);
                r.shorts.assign(order.begin(), order.begin() + k);
            }
        }
        book.push_back(std::move(r));
    }
    return book;
}

// Number the distinct scored sets of each period. Strategies differ in which stocks
// have a score only near listing dates, so there are few of them, and comparing ids
// is much cheaper than comparing sets.
inline void number_scored_sets(std::span<Book> books, std::span<const std::size_t> members) {
    if (members.empty()) return;
    for (std::size_t r = 0; r < books[members[0]].size(); ++r) {
        std::vector<const std::vector<std::uint8_t>*> distinct;
        for (std::size_t v : members) {
            Rebalance& reb = books[v][r];
            const auto it = std::find_if(distinct.begin(), distinct.end(),
                                         [&](const auto* s) { return *s == reb.scored; });
            reb.scored_id = static_cast<int>(it - distinct.begin());
            if (it == distinct.end()) distinct.push_back(&reb.scored);
        }
    }
}

// A random relabelling of stocks that only moves names within their own group
// (sector), so a placebo keeps the sector balance of the real book.
class Relabelling {
public:
    Relabelling(std::span<const std::int32_t> group, Rng rng) : inverse_(group.size()) {
        const std::size_t n = group.size();
        std::vector<std::int32_t> members(n);
        std::iota(members.begin(), members.end(), 0);
        std::stable_sort(members.begin(), members.end(),
                         [&](auto a, auto b) { return group[a] < group[b]; });
        for (std::size_t lo = 0; lo < n;) {
            std::size_t hi = lo;
            while (hi < n && group[members[hi]] == group[members[lo]]) ++hi;
            std::vector<std::int32_t> shuffled(members.begin() + lo, members.begin() + hi);
            for (std::size_t i = shuffled.size(); i > 1; --i)
                std::swap(shuffled[i - 1], shuffled[rng.below(i)]);
            for (std::size_t i = lo; i < hi; ++i) inverse_[members[i]] = shuffled[i - lo];
            lo = hi;
        }
    }

    // map[j] = the stock that receives j's score. The index changes over time, so a
    // fixed permutation can point at a stock that isn't scored today. Walking the
    // cycle until it reaches one that is gives a bijection on today's scored set,
    // and one that changes only locally when a name joins or leaves. Re-drawing
    // instead would add turnover that the real strategy never had.
    void fill(const std::vector<std::uint8_t>& scored, std::vector<std::int32_t>& map) const {
        map.resize(inverse_.size());
        for (std::size_t j = 0; j < inverse_.size(); ++j) {
            if (!scored[j]) continue;
            std::int32_t i = inverse_[j];
            while (!scored[i]) i = inverse_[i];
            map[j] = i;
        }
    }

private:
    std::vector<std::int32_t> inverse_;
};

// Sum the price paths of `names` into acc[0..len). When the length is known at
// compile time the running sum lives in registers instead of being written back to
// memory for every name, which matters for the weekly and monthly schedules.
template <std::size_t Len>
void sum_paths_fixed(const double* paths, std::span<const std::int32_t> names, double* acc) {
    std::array<double, Len> sum{};
    for (auto i : names) {
        const double* path = paths + static_cast<std::size_t>(i) * Len;
        for (std::size_t t = 0; t < Len; ++t) sum[t] += path[t];
    }
    std::copy(sum.begin(), sum.end(), acc);
}

inline void sum_paths(const double* paths, std::size_t len, std::span<const std::int32_t> names,
                      double* acc) {
    if (len == 5) return sum_paths_fixed<5>(paths, names, acc);
    if (len == 21) return sum_paths_fixed<21>(paths, names, acc);
    std::fill(acc, acc + len, 0.0);
    for (auto i : names) {
        const double* path = paths + static_cast<std::size_t>(i) * len;
        for (std::size_t t = 0; t < len; ++t) acc[t] += path[t];
    }
}

// One strategy's book as it moves through time.
struct Position {
    std::vector<double> held;  // [stock] signed weight just before the next trade
    std::vector<std::int32_t> names;

    explicit Position(std::size_t stocks) : held(stocks, 0.0) {}
};

struct Scratch {
    std::vector<double> long_sum, short_sum;  // summed price paths of each leg
    std::vector<std::int32_t> longs, shorts;
    std::vector<double> returns;  // of the current period; [0] is the exec day (costs only)
    double turnover = 0.0;
};

// Trade into the new book and hold it for one period. `map` relabels stocks and may
// be null. Fills s.returns with period.len + 1 daily net returns from the exec day;
// the exec day's own market return was earned by the previous book.
inline void advance(const Market& m, const Config& c, const Period& period, const double* paths,
                    const Rebalance& reb, const std::int32_t* map, Position& pos, Scratch& s) {
    const std::size_t len = period.len;
    const float* beta = m.beta + period.signal_day * m.stocks;

    // Equal weight inside a leg, so a leg is a sum of paths scaled once.
    const auto load_leg = [&](const std::vector<std::int32_t>& names,
                              std::vector<std::int32_t>& mapped, std::vector<double>& sum) {
        mapped.resize(names.size());
        sum.resize(len);
        double beta_sum = 0.0;
        for (std::size_t k = 0; k < names.size(); ++k) {
            const std::int32_t i = map ? map[names[k]] : names[k];
            mapped[k] = i;
            beta_sum += std::isnan(beta[i]) ? 1.0 : static_cast<double>(beta[i]);
        }
        sum_paths(paths, len, mapped, sum.data());
        return names.empty() ? 0.0 : beta_sum / static_cast<double>(names.size());
    };
    const double long_beta = load_leg(reb.longs, s.longs, s.long_sum);
    const double short_beta = load_leg(reb.shorts, s.shorts, s.short_sum);
    const double wl = s.longs.empty() ? 0.0 : 1.0 / static_cast<double>(s.longs.size());
    double ws = s.shorts.empty() ? 0.0 : 1.0 / static_cast<double>(s.shorts.size());
    if (c.beta_neutral && short_beta > 0.0) ws *= std::clamp(long_beta / short_beta, 0.5, 2.0);

    // Turnover against the drifted book. Clearing each name as it is traded leaves
    // only the names being closed out for the last loop.
    double turnover = 0.0;
    const auto trade = [&](const std::vector<std::int32_t>& names, double target) {
        for (auto i : names) {
            turnover += std::abs(target - pos.held[i]);
            pos.held[i] = 0.0;
        }
    };
    trade(s.longs, wl);
    trade(s.shorts, -ws);
    for (auto i : pos.names) {
        turnover += std::abs(pos.held[i]);
        pos.held[i] = 0.0;
    }

    s.turnover = turnover;

    // equity(t) = 1 + sum_i w_i (P_i(t) / P_i(exec) - 1)
    const double net =
        wl * static_cast<double>(s.longs.size()) - ws * static_cast<double>(s.shorts.size());
    s.returns.resize(len + 1);
    s.returns[0] = -turnover * c.cost_bps * 1e-4;
    double prev = 1.0;
    for (std::size_t t = 0; t < len; ++t) {
        const double equity = 1.0 + wl * s.long_sum[t] - ws * s.short_sum[t] - net;
        s.returns[t + 1] = equity / prev - 1.0;
        prev = equity;
    }

    pos.names.clear();
    const auto drift = [&](const std::vector<std::int32_t>& names, double weight) {
        for (auto i : names) {
            const double grown = len ? paths[static_cast<std::size_t>(i) * len + len - 1] : 1.0;
            pos.held[i] = weight * grown / prev;
            pos.names.push_back(i);
        }
    };
    drift(s.longs, wl);
    drift(s.shorts, -ws);
}

// Annualized Sharpe ratio from a stream of daily returns.
class RunningSharpe {
public:
    // The last return of one period and the trading cost of the next fall on the
    // same day, so the last value is held back until that cost is known.
    void add(std::span<const double> period) {
        started_ = true;
        pending_ += period.front();
        if (period.size() == 1) return;
        push(pending_);
        for (std::size_t t = 1; t + 1 < period.size(); ++t) push(period[t]);
        pending_ = period.back();
    }

    double finish() {
        if (started_) push(pending_);
        started_ = false;
        if (n_ < 2.0) return 0.0;
        const double mean = sum_ / n_;
        const double var = (squares_ - n_ * mean * mean) / (n_ - 1.0);
        return var > 0.0 ? mean / std::sqrt(var) * std::sqrt(kTradingDays) : 0.0;
    }

private:
    void push(double x) {
        n_ += 1.0;
        sum_ += x;
        squares_ += x * x;
    }

    double n_ = 0.0, sum_ = 0.0, squares_ = 0.0, pending_ = 0.0;
    bool started_ = false;
};

// Sharpe of every config that shares a schedule, on one placebo market.
//
// Periods are the outer loop and strategies the inner one. All strategies then read
// the same few dozen KB of prices, betas and relabelling, which stay in L1, and the
// relabelling is worked out once per period instead of once per strategy.
inline void placebo_pass(const Market& m, std::span<const Config> configs,
                         std::span<const Book> books, std::span<const std::size_t> members,
                         const Schedule& schedule, const Relabelling& relabel, Scratch& s,
                         double* out) {
    std::vector<Position> pos(members.size(), Position(m.stocks));
    std::vector<RunningSharpe> stats(members.size());
    std::vector<std::vector<std::int32_t>> maps;
    std::vector<char> filled;
    for (std::size_t r = 0; r < schedule.periods.size(); ++r) {
        const Period& period = schedule.periods[r];
        const double* paths = schedule.paths.data() + period.offset;
        std::fill(filled.begin(), filled.end(), 0);
        for (std::size_t k = 0; k < members.size(); ++k) {
            const std::size_t v = members[k];
            const Rebalance& reb = books[v][r];
            const auto id = static_cast<std::size_t>(reb.scored_id);
            if (id >= maps.size()) {
                maps.resize(id + 1);
                filled.resize(id + 1, 0);
            }
            if (!filled[id]) {
                relabel.fill(reb.scored, maps[id]);
                filled[id] = 1;
            }
            advance(m, configs[v], period, paths, reb, maps[id].data(), pos[k], s);
            stats[k].add(s.returns);
        }
    }
    for (std::size_t k = 0; k < members.size(); ++k) out[members[k]] = stats[k].finish();
}

// How many times each day is drawn in one stationary-bootstrap resample
// (Politis & Romano 1994): blocks with geometric lengths, wrapping at the end.
inline void stationary_counts(std::size_t days, double mean_block, Rng& rng,
                              std::vector<double>& counts) {
    counts.assign(days, 0.0);
    const double p_new = 1.0 / std::max(1.0, mean_block);
    std::size_t t = rng.below(days);
    for (std::size_t i = 0; i < days; ++i) {
        counts[t] += 1.0;
        t = rng.uniform() < p_new ? rng.below(days) : (t + 1 == days ? 0 : t + 1);
    }
}

}  // namespace fl

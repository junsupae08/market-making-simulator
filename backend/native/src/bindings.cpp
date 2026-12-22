#include <pybind11/numpy.h>
#include <pybind11/pybind11.h>

#include <map>
#include <stdexcept>
#include <string>

#include "engine.hpp"
#include "parallel.hpp"

namespace py = pybind11;
using namespace fl;

template <class T>
using Array = py::array_t<T, py::array::c_style | py::array::forcecast>;

static void require(bool ok, const char* message) {
    if (!ok) throw std::invalid_argument(message);
}

// Owns references to the input arrays, so the raw pointers in `market` stay valid
// while the GIL is released.
class Engine {
public:
    Engine(Array<double> growth, Array<float> z, Array<float> beta, Array<std::uint8_t> eligible,
           Array<std::int32_t> group)
        : growth_(std::move(growth)),
          z_(std::move(z)),
          beta_(std::move(beta)),
          eligible_(std::move(eligible)),
          group_(std::move(group)) {
        require(growth_.ndim() == 2, "growth must be [stock][day]");
        require(z_.ndim() == 3, "z must be [factor][day][stock]");
        m_.stocks = growth_.shape(0);
        m_.days = growth_.shape(1);
        m_.factors = z_.shape(0);
        const auto T = static_cast<py::ssize_t>(m_.days), N = static_cast<py::ssize_t>(m_.stocks);
        require(z_.shape(1) == T && z_.shape(2) == N, "z does not match growth");
        require(beta_.ndim() == 2 && beta_.shape(0) == T && beta_.shape(1) == N,
                "beta must be [day][stock]");
        require(eligible_.ndim() == 2 && eligible_.shape(0) == T && eligible_.shape(1) == N,
                "eligible must be [day][stock]");
        require(group_.ndim() == 1 && group_.shape(0) == N, "group must be [stock]");
        const double* g = growth_.data();
        for (py::ssize_t i = 0; i < T * N; ++i)
            require(std::isfinite(g[i]) && g[i] > 0.0, "growth must be finite and positive");
        m_.growth = g;
        m_.z = z_.data();
        m_.beta = beta_.data();
        m_.eligible = eligible_.data();
    }

    // Daily net returns of every config: [day][config].
    py::array_t<double> sweep(Array<double> weights, Array<std::int32_t> rebalance,
                              Array<double> quantile, double cost_bps, int lag, bool long_short,
                              bool beta_neutral, std::size_t first, std::size_t last,
                              int threads) const {
        const Range range = check_range(first, last, lag);
        const auto configs =
            make_configs(weights, rebalance, quantile, cost_bps, lag, long_short, beta_neutral);
        const std::size_t V = configs.size(), T = m_.days;
        py::array_t<double> out({T, V});
        double* dst = out.mutable_data();
        {
            py::gil_scoped_release release;
            const unsigned nt = resolve_threads(threads);
            const Schedules schedules = make_schedules(configs, range);
            std::vector<Scratch> scratch(nt);
            std::fill(dst, dst + T * V, 0.0);
            parallel_for(V, nt, [&](std::size_t v, unsigned w) {
                Scratch& s = scratch[w];
                const Schedule& schedule = schedules.at(configs[v].rebalance_days);
                const Book book = build_book(m_, configs[v], schedule);
                Position pos(m_.stocks);
                for (std::size_t r = 0; r < book.size(); ++r) {
                    const Period& period = schedule.periods[r];
                    advance(m_, configs[v], period, schedule.paths.data() + period.offset, book[r],
                            nullptr, pos, s);
                    for (std::size_t t = 0; t < s.returns.size(); ++t)
                        dst[(period.exec + t) * V + v] += s.returns[t];
                }
            });
        }
        return out;
    }

    // One strategy with the detail the backtest page needs.
    py::dict run(Array<double> weights, int rebalance, double quantile, double cost_bps, int lag,
                 bool long_short, bool beta_neutral, std::size_t first, std::size_t last) const {
        const Range range = check_range(first, last, lag);
        require(weights.ndim() == 1 && static_cast<std::size_t>(weights.shape(0)) == m_.factors,
                "weights must be [factor]");
        require(rebalance >= 1, "rebalance_days must be >= 1");
        require(quantile > 0.0 && quantile <= 0.5, "quantile must be in (0, 0.5]");
        const Config c{{weights.data(), m_.factors}, rebalance, quantile, cost_bps,
                       lag, long_short, long_short && beta_neutral};
        const Schedule schedule(m_, rebalance, lag, range);
        const Book book = build_book(m_, c, schedule);
        const auto R = static_cast<py::ssize_t>(book.size());
        py::array_t<double> returns(static_cast<py::ssize_t>(m_.days)), turnover(R);
        py::array_t<std::int64_t> signal(R), exec(R);
        double* daily = returns.mutable_data();
        std::fill(daily, daily + m_.days, 0.0);
        Position pos(m_.stocks);
        Scratch s;
        for (std::size_t r = 0; r < book.size(); ++r) {
            const Period& period = schedule.periods[r];
            advance(m_, c, period, schedule.paths.data() + period.offset, book[r], nullptr, pos, s);
            for (std::size_t t = 0; t < s.returns.size(); ++t) daily[period.exec + t] += s.returns[t];
            turnover.mutable_at(r) = s.turnover;
            signal.mutable_at(r) = static_cast<std::int64_t>(period.signal_day);
            exec.mutable_at(r) = static_cast<std::int64_t>(period.exec);
        }
        py::dict out;
        out["returns"] = returns;
        out["turnover"] = turnover;
        out["signal"] = signal;
        out["exec"] = exec;
        out["longs"] = py::array_t<std::int32_t>(s.longs.size(), s.longs.data());
        out["shorts"] = py::array_t<std::int32_t>(s.shorts.size(), s.shorts.data());
        return out;
    }

    // Sharpe ratio of every config on every placebo market: [placebo][config].
    py::array_t<double> placebo_sharpes(Array<double> weights, Array<std::int32_t> rebalance,
                                        Array<double> quantile, double cost_bps, int lag,
                                        bool long_short, bool beta_neutral, std::size_t first,
                                        std::size_t last, std::size_t placebos, std::uint64_t seed,
                                        int threads) const {
        const Range range = check_range(first, last, lag);
        const auto configs =
            make_configs(weights, rebalance, quantile, cost_bps, lag, long_short, beta_neutral);
        const std::size_t V = configs.size();
        py::array_t<double> out({placebos, V});
        double* dst = out.mutable_data();
        {
            py::gil_scoped_release release;
            const unsigned nt = resolve_threads(threads);
            const Schedules schedules = make_schedules(configs, range);
            std::vector<Book> books(V);
            parallel_for(V, nt, [&](std::size_t v, unsigned) {
                books[v] = build_book(m_, configs[v], schedules.at(configs[v].rebalance_days));
            });
            std::map<int, std::vector<std::size_t>> by_schedule;
            for (std::size_t v = 0; v < V; ++v) by_schedule[configs[v].rebalance_days].push_back(v);
            for (const auto& [every, members] : by_schedule) number_scored_sets(books, members);
            const std::span<const std::int32_t> group(group_.data(), m_.stocks);
            std::vector<Scratch> scratch(nt);
            // One relabelling per placebo, shared by all configs: the configs of a
            // real search are correlated, and the null search has to be too.
            parallel_for(placebos, nt, [&](std::size_t p, unsigned w) {
                const Relabelling relabel(group, Rng(seed, p));
                for (const auto& [every, members] : by_schedule)
                    placebo_pass(m_, configs, books, members, schedules.at(every), relabel,
                                 scratch[w], dst + p * V);
            });
        }
        return out;
    }

private:
    using Schedules = std::map<int, Schedule>;

    Schedules make_schedules(const std::vector<Config>& configs, Range range) const {
        Schedules out;
        for (const Config& c : configs)
            if (!out.contains(c.rebalance_days))
                out.try_emplace(c.rebalance_days, m_, c.rebalance_days, c.lag, range);
        return out;
    }

    Range check_range(std::size_t first, std::size_t last, int lag) const {
        require(lag >= 0, "lag must be >= 0");
        require(first <= last && last < m_.days, "bad signal range");
        require(first + lag < m_.days, "no room to execute the first signal");
        return {first, last};
    }

    std::vector<Config> make_configs(const Array<double>& weights,
                                     const Array<std::int32_t>& rebalance,
                                     const Array<double>& quantile, double cost_bps, int lag,
                                     bool long_short, bool beta_neutral) const {
        require(weights.ndim() == 2 && static_cast<std::size_t>(weights.shape(1)) == m_.factors,
                "weights must be [config][factor]");
        const auto V = weights.shape(0);
        require(rebalance.ndim() == 1 && rebalance.shape(0) == V, "one rebalance period per config");
        require(quantile.ndim() == 1 && quantile.shape(0) == V, "one quantile per config");
        std::vector<Config> out;
        for (py::ssize_t v = 0; v < V; ++v) {
            require(rebalance.at(v) >= 1, "rebalance_days must be >= 1");
            require(quantile.at(v) > 0.0 && quantile.at(v) <= 0.5, "quantile must be in (0, 0.5]");
            out.push_back({{weights.data(v, 0), m_.factors},
                           rebalance.at(v),
                           quantile.at(v),
                           cost_bps,
                           lag,
                           long_short,
                           long_short && beta_neutral});
        }
        return out;
    }

    Array<double> growth_;
    Array<float> z_;
    Array<float> beta_;
    Array<std::uint8_t> eligible_;
    Array<std::int32_t> group_;
    Market m_;
};

// Means of every column of `x` [day][series] under stationary-bootstrap resampling:
// [resample][series]. Resampling is expressed as day counts, which turns the inner
// loop into a weighted sum of rows instead of random access.
static py::array_t<double> bootstrap_means(Array<double> x, std::size_t resamples,
                                           double mean_block, std::uint64_t seed, int threads) {
    require(x.ndim() == 2 && x.shape(0) > 1, "x must be [day][series]");
    const std::size_t T = x.shape(0), V = x.shape(1);
    py::array_t<double> out({resamples, V});
    double* dst = out.mutable_data();
    const double* src = x.data();
    {
        py::gil_scoped_release release;
        const unsigned nt = resolve_threads(threads);
        std::vector<std::vector<double>> counts(nt);
        parallel_for(resamples, nt, [&](std::size_t b, unsigned w) {
            Rng rng(seed, b);
            stationary_counts(T, mean_block, rng, counts[w]);
            double* row = dst + b * V;
            std::fill(row, row + V, 0.0);
            for (std::size_t t = 0; t < T; ++t) {
                const double c = counts[w][t];
                if (c == 0.0) continue;
                const double* r = src + t * V;
                for (std::size_t v = 0; v < V; ++v) row[v] += c * r[v];
            }
            for (std::size_t v = 0; v < V; ++v) row[v] /= static_cast<double>(T);
        });
    }
    return out;
}

PYBIND11_MODULE(factorlab_native, mod) {
    mod.doc() = "C++20 backtest kernel for factorlab";
    py::class_<Engine>(mod, "Engine")
        .def(py::init<Array<double>, Array<float>, Array<float>, Array<std::uint8_t>,
                      Array<std::int32_t>>(),
             py::arg("growth"), py::arg("z"), py::arg("beta"), py::arg("eligible"), py::arg("group"))
        .def("sweep", &Engine::sweep, py::arg("weights"), py::arg("rebalance"), py::arg("quantile"),
             py::arg("cost_bps"), py::arg("lag"), py::arg("long_short"), py::arg("beta_neutral"),
             py::arg("first"), py::arg("last"), py::arg("threads") = 0)
        .def("run", &Engine::run, py::arg("weights"), py::arg("rebalance"), py::arg("quantile"),
             py::arg("cost_bps"), py::arg("lag"), py::arg("long_short"), py::arg("beta_neutral"),
             py::arg("first"), py::arg("last"))
        .def("placebo_sharpes", &Engine::placebo_sharpes, py::arg("weights"), py::arg("rebalance"),
             py::arg("quantile"), py::arg("cost_bps"), py::arg("lag"), py::arg("long_short"),
             py::arg("beta_neutral"), py::arg("first"), py::arg("last"), py::arg("placebos"),
             py::arg("seed") = 0, py::arg("threads") = 0);
    mod.def("bootstrap_means", &bootstrap_means, py::arg("x"), py::arg("resamples"),
            py::arg("mean_block"), py::arg("seed") = 0, py::arg("threads") = 0);
}

#pragma once

#include <cstdint>

namespace fl {

// SplitMix64. Each task seeds its own stream from (seed, task id), so results
// do not depend on the number of threads or on scheduling order.
class Rng {
public:
    Rng(std::uint64_t seed, std::uint64_t stream) : state_(mix(seed) ^ mix(~stream)) {}

    std::uint64_t next() { return mix(state_ += 0x9E3779B97F4A7C15ull); }

    double uniform() { return static_cast<double>(next() >> 11) * 0x1.0p-53; }

    // Unbiased integer in [0, n) by rejection.
    std::uint64_t below(std::uint64_t n) {
        const std::uint64_t reject_under = (0 - n) % n;
        for (;;) {
            const std::uint64_t x = next();
            if (x >= reject_under) return x % n;
        }
    }

private:
    static std::uint64_t mix(std::uint64_t z) {
        z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ull;
        z = (z ^ (z >> 27)) * 0x94D049BB133111EBull;
        return z ^ (z >> 31);
    }

    std::uint64_t state_;
};

}  // namespace fl

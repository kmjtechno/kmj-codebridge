#pragma once
#include "supervisor_core.hpp"
#include <chrono>

namespace kmj::supervisor {

// A stalled first signed transaction must not keep Windows SCM in
// START_PENDING forever. This clock-only policy provides no signing,
// process-health, recovery or activation authority.
enum class ScmStartupDecision { wait, accept, stop };
inline constexpr auto kScmStartupAdmissionLimit = std::chrono::seconds(60);

constexpr ScmStartupDecision scm_startup_decision(
    StartupResult first_transaction, bool worker_done,
    std::chrono::steady_clock::duration elapsed) noexcept {
  if (worker_done || elapsed < std::chrono::steady_clock::duration::zero() ||
      elapsed >= kScmStartupAdmissionLimit ||
      first_transaction == StartupResult::failed)
    return ScmStartupDecision::stop;
  if (first_transaction == StartupResult::accepted)
    return ScmStartupDecision::accept;
  return ScmStartupDecision::wait;
}

} // namespace kmj::supervisor

#pragma once
#include "supervisor_core.hpp"
#include <chrono>

namespace kmj::supervisor {

// A stalled first signed transaction must not keep Windows SCM in
// START_PENDING forever. Neither a clock check nor a worker state grants
// signing, process-health, recovery or activation authority.
enum class ScmStartupDecision { wait, accept, stop };
inline constexpr auto kScmStartupAdmissionLimit = std::chrono::seconds(60);

constexpr ScmStartupDecision scm_startup_decision(
    StartupResult first_transaction, State worker_state, bool worker_done,
    std::chrono::steady_clock::duration elapsed) noexcept {
  // A previously accepted first transaction is NOT permission to advertise
  // RUNNING after a subsequent recovery fault, stop request or worker exit.
  if (worker_done || worker_state == State::recovery_required ||
      worker_state == State::stopping || worker_state == State::stopped ||
      elapsed < std::chrono::steady_clock::duration::zero() ||
      elapsed >= kScmStartupAdmissionLimit ||
      first_transaction == StartupResult::failed)
    return ScmStartupDecision::stop;
  if (first_transaction == StartupResult::accepted)
    return worker_state == State::idle || worker_state == State::updating
               ? ScmStartupDecision::accept : ScmStartupDecision::stop;
  return ScmStartupDecision::wait;
}

// SCM checkpoints must represent actual initialization or cleanup progress.
// A 250-ms polling tick is not permission to claim progress on STOP_PENDING.
// Only the first independently observed transition to recovery requires the
// host to report STOP_PENDING; subsequent polls retain that single status.
constexpr bool scm_recovery_stop_transition(
    bool already_reported, State worker_state) noexcept {
  return !already_reported && worker_state == State::recovery_required;
}

} // namespace kmj::supervisor

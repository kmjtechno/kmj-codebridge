#include "native_transaction_adapter.hpp"
#include <cassert>
#include <iostream>
#include <string>
#include <vector>

namespace {
using namespace kmj::supervisor;

const std::string kRev1 = "1111111111111111111111111111111111111111";
const std::string kRev2 = "2222222222222222222222222222222222222222";
const std::string kSha1 =
    "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const std::string kSha2 =
    "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

NativeReleaseIdentity make_release(std::uint64_t seq, const std::string& rev,
                                   const std::string& sha) {
  return NativeReleaseIdentity{
      .sequence = seq,
      .revision = rev,
      .manifest_sha256 = sha,
      .device = "kmj-p520",
      .project = "kmj-codebridge",
  };
}

NativeAgentHealthEvidence healthy_for(const NativeReleaseIdentity& id,
                                      std::uint64_t age_ms = 250) {
  return NativeAgentHealthEvidence{
      .identity = id,
      .authenticated_agent_runtime = true,
      .fixed_gateway_health = true,
      .process_identity_verified = true,
      .catalog_verified = true,
      .observation_age_ms = age_ms,
  };
}

NativeDrainEvidence drained_for(const NativeReleaseIdentity& id) {
  return NativeDrainEvidence{
      .admission_closed = true,
      .admission_open = false,
      .active_jobs = 0,
      .queued_jobs = 0,
      .health = healthy_for(id),
  };
}

struct FakeHost final : public NativeHostOperations {
  NativePreflightSnapshot snapshot;
  bool inspect_ok = true;
  bool no_mutation_ok = true;
  NativeDrain drain_result = NativeDrain::drained;
  NativeDrainEvidence drain_evidence;
  NativeReservation reserve_result = NativeReservation::durable_pending;
  NativeActivation activate_result = NativeActivation::verified_candidate;
  NativeAgentHealthEvidence activate_health;
  bool restore_ok = true;
  NativeAgentHealthEvidence restore_health;
  bool terminal_ok = true;
  bool terminal_closed_ok = true;
  NativeDrainEvidence terminal_closed_evidence;
  bool reopen_ok = true;
  NativeAgentHealthEvidence reopen_health;
  bool release_ok = true;

  bool fence_retained = false;
  bool rollback_called = false;
  bool lock_released = false;
  std::vector<std::string> trace;

  bool inspect_under_lock(NativePreflightSnapshot& out) noexcept override {
    trace.push_back("inspect");
    if (!inspect_ok) return false;
    out = snapshot;
    return true;
  }
  bool verify_no_mutation(NativeNoMutation,
                          const NativeReleaseIdentity&) noexcept override {
    trace.push_back("no_mutation");
    return no_mutation_ok;
  }
  NativeDrain close_admission_and_drain(
      const NativeReleaseIdentity&, NativeDrainEvidence& out) noexcept override {
    trace.push_back("drain");
    out = drain_evidence;
    return drain_result;
  }
  NativeReservation reserve_pending(
      const NativeReleaseIdentity&,
      const NativeReleaseIdentity&) noexcept override {
    trace.push_back("reserve");
    return reserve_result;
  }
  NativeActivation activate_candidate(
      const NativeReleaseIdentity&,
      NativeAgentHealthEvidence& out) noexcept override {
    trace.push_back("activate");
    out = activate_health;
    return activate_result;
  }
  bool restore_predecessor(const NativeReleaseIdentity&,
                           NativeAgentHealthEvidence& out) noexcept override {
    trace.push_back("restore");
    rollback_called = true;
    out = restore_health;
    return restore_ok;
  }
  bool append_terminal(NativeTerminal t,
                       const NativeReleaseIdentity&) noexcept override {
    trace.push_back(t == NativeTerminal::activated ? "term_activated"
                                                   : "term_rolled_back");
    return terminal_ok;
  }
  bool observe_terminal_closed(NativeTerminal, const NativeReleaseIdentity&,
                               NativeDrainEvidence& out) noexcept override {
    trace.push_back("verify_terminal_closed");
    out = terminal_closed_evidence;
    return terminal_closed_ok;
  }
  bool reopen_admission(const NativeReleaseIdentity&,
                        NativeAgentHealthEvidence& out) noexcept override {
    trace.push_back("reopen");
    out = reopen_health;
    return reopen_ok;
  }
  bool release_lock() noexcept override {
    trace.push_back("release");
    lock_released = release_ok;
    return release_ok;
  }
  void retain_fence() noexcept override {
    trace.push_back("retain_fence");
    fence_retained = true;
  }
};

NativePreflightSnapshot base_snapshot(bool with_candidate) {
  const auto r1 = make_release(61, kRev1, kSha1);
  const auto r2 = make_release(62, kRev2, kSha2);
  return NativePreflightSnapshot{
      .exclusive_lock_acquired = true,
      .protected_ready_journal = true,
      .installed_signed_pair = true,
      .installed_process_identity = true,
      .busy = false,
      .candidate_available = with_candidate,
      .active = r1,
      .candidate = with_candidate ? r2 : NativeReleaseIdentity{},
      .health = healthy_for(r1),
  };
}

void test_verified_current_happy_path() {
  FakeHost host;
  host.snapshot = base_snapshot(false);
  AttestedNativeTransactionAdapter adapter(host);
  assert(run_native_transaction(adapter) == Outcome::current);
  assert(!host.fence_retained);
  assert(host.lock_released);
}

void test_stale_health_blocks_and_retains_fence() {
  FakeHost host;
  host.snapshot = base_snapshot(false);
  host.snapshot.health.observation_age_ms = kMaxFreshObservationAgeMs + 1;
  AttestedNativeTransactionAdapter adapter(host);
  assert(run_native_transaction(adapter) == Outcome::recovery_required);
  assert(host.fence_retained);
  assert(!host.lock_released);
}

void test_non_monotonic_candidate_rejected() {
  FakeHost host;
  host.snapshot = base_snapshot(true);
  host.snapshot.candidate.sequence = 61;  // Not strictly greater than active 61.
  AttestedNativeTransactionAdapter adapter(host);
  assert(run_native_transaction(adapter) == Outcome::recovery_required);
  assert(host.fence_retained);
  assert(!host.rollback_called);
}

void test_candidate_activation_happy_path() {
  const auto r1 = make_release(61, kRev1, kSha1);
  const auto r2 = make_release(62, kRev2, kSha2);
  FakeHost host;
  host.snapshot = base_snapshot(true);
  host.drain_evidence = drained_for(r1);
  host.activate_health = healthy_for(r2);
  host.terminal_closed_evidence = drained_for(r2);
  host.reopen_health = healthy_for(r2);
  AttestedNativeTransactionAdapter adapter(host);
  assert(run_native_transaction(adapter) == Outcome::activated);
  assert(!host.fence_retained);
  assert(!host.rollback_called);
  assert(host.lock_released);
}

void test_reconcilable_failure_triggers_verified_rollback() {
  const auto r1 = make_release(61, kRev1, kSha1);
  FakeHost host;
  host.snapshot = base_snapshot(true);
  host.drain_evidence = drained_for(r1);
  host.activate_result = NativeActivation::failed_reconcilable;
  host.restore_health = healthy_for(r1);
  host.terminal_closed_evidence = drained_for(r1);
  host.reopen_health = healthy_for(r1);
  AttestedNativeTransactionAdapter adapter(host);
  // Coordinator returns recovery_required after ROLLED_BACK so consumed
  // sequence is reconciled before future updates, while predecessor is live.
  assert(run_native_transaction(adapter) == Outcome::recovery_required);
  assert(host.rollback_called);
  assert(host.lock_released);
  assert(!host.fence_retained);
}

void test_uncertain_activation_never_rolls_back_and_retains_fence() {
  const auto r1 = make_release(61, kRev1, kSha1);
  FakeHost host;
  host.snapshot = base_snapshot(true);
  host.drain_evidence = drained_for(r1);
  host.activate_result = NativeActivation::uncertain;
  AttestedNativeTransactionAdapter adapter(host);
  assert(run_native_transaction(adapter) == Outcome::recovery_required);
  assert(!host.rollback_called);
  assert(host.fence_retained);
  assert(!host.lock_released);
}

void test_post_terminal_admission_leak_retains_fence() {
  const auto r1 = make_release(61, kRev1, kSha1);
  const auto r2 = make_release(62, kRev2, kSha2);
  FakeHost host;
  host.snapshot = base_snapshot(true);
  host.drain_evidence = drained_for(r1);
  host.activate_health = healthy_for(r2);
  host.terminal_closed_evidence = drained_for(r2);
  host.terminal_closed_evidence.admission_open = true;  // Leak!
  AttestedNativeTransactionAdapter adapter(host);
  assert(run_native_transaction(adapter) == Outcome::recovery_required);
  assert(host.fence_retained);
  assert(!host.lock_released);
}

void test_busy_preflight_defers_without_mutation() {
  FakeHost host;
  host.snapshot = base_snapshot(true);
  host.snapshot.busy = true;
  AttestedNativeTransactionAdapter adapter(host);
  assert(run_native_transaction(adapter) == Outcome::deferred);
  assert(!host.fence_retained);
  assert(host.lock_released);
}
}  // namespace

int main() {
  test_verified_current_happy_path();
  test_stale_health_blocks_and_retains_fence();
  test_non_monotonic_candidate_rejected();
  test_candidate_activation_happy_path();
  test_reconcilable_failure_triggers_verified_rollback();
  test_uncertain_activation_never_rolls_back_and_retains_fence();
  test_post_terminal_admission_leak_retains_fence();
  test_busy_preflight_defers_without_mutation();
  std::cout << "native_transaction_adapter_test: ALL PASS\n";
  return 0;
}

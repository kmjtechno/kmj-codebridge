#pragma once
#include "native_current_health_gate.hpp"
#include "native_transaction_coordinator.hpp"
#include <cstdint>
#include <string>
#include <string_view>

namespace kmj::supervisor {

inline constexpr std::uint64_t kMaxFreshObservationAgeMs = 5000;

inline bool is_lower_hex(std::string_view value, std::size_t expected_len) noexcept {
  if (value.size() != expected_len) return false;
  for (const char ch : value) {
    const bool digit = ch >= '0' && ch <= '9';
    const bool hex = ch >= 'a' && ch <= 'f';
    if (!digit && !hex) return false;
  }
  return true;
}

inline bool is_safe_scope_id(std::string_view value) noexcept {
  if (value.empty() || value.size() > 64) return false;
  for (const char ch : value) {
    const bool ok = (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') ||
                    (ch >= '0' && ch <= '9') || ch == '_' || ch == '-';
    if (!ok) return false;
  }
  return true;
}

struct NativeReleaseIdentity {
  std::uint64_t sequence = 0;
  std::string revision;
  std::string manifest_sha256;
  std::string device;
  std::string project;

  bool is_valid() const noexcept {
    return sequence > 0 && is_lower_hex(revision, 40) &&
           is_lower_hex(manifest_sha256, 64) && is_safe_scope_id(device) &&
           is_safe_scope_id(project);
  }

  bool operator==(const NativeReleaseIdentity&) const = default;
};

struct NativeAgentHealthEvidence {
  NativeReleaseIdentity identity;
  bool authenticated_agent_runtime = false;
  bool fixed_gateway_health = false;
  bool process_identity_verified = false;
  bool catalog_verified = false;
  std::uint64_t observation_age_ms = kMaxFreshObservationAgeMs + 1;

  bool matches(const NativeReleaseIdentity& expected) const noexcept {
    return expected.is_valid() && identity == expected &&
           authenticated_agent_runtime && fixed_gateway_health &&
           process_identity_verified && catalog_verified &&
           observation_age_ms <= kMaxFreshObservationAgeMs;
  }
};

struct NativeDrainEvidence {
  bool admission_closed = false;
  bool admission_open = true;
  std::uint32_t active_jobs = 1;
  std::uint32_t queued_jobs = 1;
  NativeAgentHealthEvidence health;

  bool is_cleanly_drained(const NativeReleaseIdentity& expected) const noexcept {
    return admission_closed && !admission_open && active_jobs == 0 &&
           queued_jobs == 0 && health.matches(expected);
  }
};

struct NativePreflightSnapshot {
  bool exclusive_lock_acquired = false;
  bool protected_ready_journal = false;
  bool installed_signed_pair = false;
  bool installed_process_identity = false;
  bool busy = false;
  bool candidate_available = false;
  NativeReleaseIdentity active;
  NativeReleaseIdentity candidate;
  NativeAgentHealthEvidence health;
};

// Host-side attested primitives bound by a reviewed native OS implementation.
// Every method must fail closed on ambiguity and never weaken SCM/NTFS ACLs.
class NativeHostOperations {
 public:
  virtual ~NativeHostOperations() = default;
  virtual bool inspect_under_lock(NativePreflightSnapshot& out) noexcept = 0;
  virtual bool verify_no_mutation(
      NativeNoMutation reason, const NativeReleaseIdentity& active) noexcept = 0;
  virtual NativeDrain close_admission_and_drain(
      const NativeReleaseIdentity& active, NativeDrainEvidence& out) noexcept = 0;
  virtual NativeReservation reserve_pending(
      const NativeReleaseIdentity& active,
      const NativeReleaseIdentity& candidate) noexcept = 0;
  virtual NativeActivation activate_candidate(
      const NativeReleaseIdentity& candidate,
      NativeAgentHealthEvidence& out) noexcept = 0;
  virtual bool restore_predecessor(
      const NativeReleaseIdentity& active,
      NativeAgentHealthEvidence& out) noexcept = 0;
  virtual bool append_terminal(
      NativeTerminal terminal, const NativeReleaseIdentity& target) noexcept = 0;
  virtual bool observe_terminal_closed(
      NativeTerminal expected, const NativeReleaseIdentity& target,
      NativeDrainEvidence& out) noexcept = 0;
  virtual bool reopen_admission(
      const NativeReleaseIdentity& target,
      NativeAgentHealthEvidence& out) noexcept = 0;
  virtual bool release_lock() noexcept = 0;
  virtual void retain_fence() noexcept = 0;
};

// Strictly fail-closed NativeTransactionBackend adapter enforcing:
//  - canonical release/scope identity & monotonic candidate sequence,
//  - independent authenticated agent + gateway health freshness,
//  - closed-admission zero-job drain before reservation and after terminal write,
//  - automatic predecessor rollback only on reconcilable failure, and
//  - recovery-fence retention on any ambiguity or verification mismatch.
class AttestedNativeTransactionAdapter final : public NativeTransactionBackend {
 public:
  explicit AttestedNativeTransactionAdapter(NativeHostOperations& host) noexcept
      : host_(host) {}

  NativePreflight inspect_under_lock() override {
    reset_state();
    NativePreflightSnapshot snap{};
    if (!host_.inspect_under_lock(snap)) return NativePreflight::blocked;
    if (!snap.exclusive_lock_acquired || !snap.protected_ready_journal ||
        !snap.installed_signed_pair || !snap.installed_process_identity ||
        !snap.active.is_valid()) {
      return NativePreflight::blocked;
    }
    const NativeCurrentAdmission current_admission{
        .protected_ready_journal = snap.protected_ready_journal,
        .installed_signed_pair = snap.installed_signed_pair,
        .installed_process_identity = snap.installed_process_identity,
        .authenticated_agent_runtime = snap.health.authenticated_agent_runtime,
        .fixed_gateway_health = snap.health.fixed_gateway_health,
        .recovery_fence_clear = true,
    };
    if (!native_current_is_live(current_admission) ||
        !snap.health.matches(snap.active)) {
      return NativePreflight::blocked;
    }
    active_ = snap.active;
    has_active_ = true;
    if (snap.busy) return NativePreflight::busy;
    if (!snap.candidate_available) return NativePreflight::verified_current;
    if (!snap.candidate.is_valid() ||
        snap.candidate.device != snap.active.device ||
        snap.candidate.project != snap.active.project ||
        snap.candidate.sequence <= snap.active.sequence) {
      return NativePreflight::blocked;
    }
    candidate_ = snap.candidate;
    has_candidate_ = true;
    return NativePreflight::admitted_candidate;
  }

  bool verify_no_mutation_before_release(NativeNoMutation reason) override {
    if (!has_active_) return false;
    return host_.verify_no_mutation(reason, active_);
  }

  NativeDrain close_admission_and_drain() override {
    if (!has_active_ || !has_candidate_) return NativeDrain::uncertain;
    NativeDrainEvidence evidence{};
    const auto drain = host_.close_admission_and_drain(active_, evidence);
    if (drain == NativeDrain::busy_unchanged) return NativeDrain::busy_unchanged;
    if (drain != NativeDrain::drained) return NativeDrain::uncertain;
    if (!evidence.is_cleanly_drained(active_)) return NativeDrain::uncertain;
    return NativeDrain::drained;
  }

  NativeReservation reserve_exact_candidate() override {
    if (!has_active_ || !has_candidate_) return NativeReservation::uncertain;
    const auto res = host_.reserve_pending(active_, candidate_);
    if (res == NativeReservation::durable_pending) reserved_ = true;
    return res;
  }

  NativeActivation activate_and_verify_candidate() override {
    if (!reserved_ || !has_candidate_) return NativeActivation::uncertain;
    NativeAgentHealthEvidence health{};
    const auto act = host_.activate_candidate(candidate_, health);
    if (act == NativeActivation::verified_candidate) {
      if (!health.matches(candidate_)) return NativeActivation::uncertain;
      target_ = candidate_;
      has_target_ = true;
      return NativeActivation::verified_candidate;
    }
    if (act == NativeActivation::failed_reconcilable) {
      return NativeActivation::failed_reconcilable;
    }
    return NativeActivation::uncertain;
  }

  bool restore_and_verify_predecessor() override {
    if (!reserved_ || !has_active_) return false;
    NativeAgentHealthEvidence health{};
    if (!host_.restore_predecessor(active_, health)) return false;
    if (!health.matches(active_)) return false;
    target_ = active_;
    has_target_ = true;
    return true;
  }

  bool finalize_activated() override {
    if (!has_target_ || !has_candidate_ || !(target_ == candidate_)) return false;
    return host_.append_terminal(NativeTerminal::activated, candidate_);
  }

  bool finalize_rolled_back() override {
    if (!has_target_ || !has_active_ || !(target_ == active_)) return false;
    return host_.append_terminal(NativeTerminal::rolled_back, active_);
  }

  bool verify_terminal_closed_state(NativeTerminal expected) override {
    if (!has_target_) return false;
    const auto& expected_release =
        expected == NativeTerminal::activated ? candidate_ : active_;
    if (!(target_ == expected_release)) return false;
    NativeDrainEvidence closed{};
    if (!host_.observe_terminal_closed(expected, expected_release, closed)) {
      return false;
    }
    return closed.is_cleanly_drained(expected_release);
  }

  bool reopen_verified_admission() override {
    if (!has_target_) return false;
    NativeAgentHealthEvidence health{};
    if (!host_.reopen_admission(target_, health)) return false;
    return health.matches(target_);
  }

  bool release_completed_fence() override { return host_.release_lock(); }

  void retain_recovery_fence() noexcept override { host_.retain_fence(); }

 private:
  void reset_state() noexcept {
    has_active_ = false;
    has_candidate_ = false;
    has_target_ = false;
    reserved_ = false;
    active_ = {};
    candidate_ = {};
    target_ = {};
  }

  NativeHostOperations& host_;
  bool has_active_ = false;
  bool has_candidate_ = false;
  bool has_target_ = false;
  bool reserved_ = false;
  NativeReleaseIdentity active_;
  NativeReleaseIdentity candidate_;
  NativeReleaseIdentity target_;
};

}  // namespace kmj::supervisor

#pragma once
namespace kmj::supervisor {

// Installed and Elite-signed images are custody evidence, never proof that
// the CodeBridge agent process is running, connected or the selected release
// is healthy. This is a pure policy gate, not a caller-facing authorization
// endpoint. A production probe must derive every field from independent
// bounded, authenticated OS and gateway observations.
// One narrow, independently observed property of recovery readiness. A
// canonical READY read under the fixed protected lock is NOT enough if the
// selected native pair failed signature/custody verification, the journal is
// pending, or releasing the exact held lock failed. This says nothing about
// authenticated agent/gateway health or permission to start the service.
struct NativeRecoveryFenceReadback {
  bool exclusive_lock_acquired = false;
  bool protected_ready_readback = false;
  bool canonical_no_pending = false;
  bool active_signed_pair_verified = false;
  bool exclusive_lock_released = false;
};

constexpr bool native_recovery_fence_cleared(
    const NativeRecoveryFenceReadback& proof) noexcept {
  return proof.exclusive_lock_acquired &&
         proof.protected_ready_readback &&
         proof.canonical_no_pending &&
         proof.active_signed_pair_verified &&
         proof.exclusive_lock_released;
}

struct NativeCurrentAdmission {
  bool protected_ready_journal = false;
  bool installed_signed_pair = false;
  bool installed_process_identity = false;
  bool authenticated_agent_runtime = false;
  bool fixed_gateway_health = false;
  bool recovery_fence_clear = false;
};

constexpr bool native_current_is_live(
    const NativeCurrentAdmission& evidence) noexcept {
  return evidence.protected_ready_journal &&
         evidence.installed_signed_pair &&
         evidence.installed_process_identity &&
         evidence.authenticated_agent_runtime &&
         evidence.fixed_gateway_health &&
         evidence.recovery_fence_clear;
}
}  // namespace kmj::supervisor

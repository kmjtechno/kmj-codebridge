#pragma once
namespace kmj::supervisor {

// Installed and Elite-signed images are custody evidence, never proof that
// the CodeBridge agent process is running, connected or the selected release
// is healthy. This is a pure policy gate, not a caller-facing authorization
// endpoint. A production probe must derive every field from independent
// bounded, authenticated OS and gateway observations.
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

#include "native_current_health_gate.hpp"

int main() {
  using namespace kmj::supervisor;
  // Explicit return checks stay active in Release builds with NDEBUG.
  NativeRecoveryFenceReadback fence{};
  if (native_recovery_fence_cleared(fence)) return 1;
  fence.exclusive_lock_acquired=true;
  fence.protected_ready_readback=true;
  fence.canonical_no_pending=true;
  fence.active_signed_pair_verified=true;
  // A retained or failed-to-remove directory fence is NOT clean.
  if (native_recovery_fence_cleared(fence)) return 1;
  fence.exclusive_lock_released=true;
  if (!native_recovery_fence_cleared(fence)) return 1;
  for (int i=0;i<5;++i) {
    auto bad=fence;
    switch (i) {
      case 0: bad.exclusive_lock_acquired=false; break;
      case 1: bad.protected_ready_readback=false; break;
      case 2: bad.canonical_no_pending=false; break;
      case 3: bad.active_signed_pair_verified=false; break;
      default: bad.exclusive_lock_released=false; break;
    }
    if (native_recovery_fence_cleared(bad)) return 1;
  }
  NativeCurrentAdmission proof{};
  if (native_current_is_live(proof)) return 1;
  proof.protected_ready_journal=true;
  proof.installed_signed_pair=true;
  // The old SCM implementation accepted only these two fields and falsely
  // called the release CURRENT even with a STOPPED/unhealthy CodeBridge agent.
  if (native_current_is_live(proof)) return 1;
  proof.installed_process_identity=true;
  if (native_current_is_live(proof)) return 1;
  proof.authenticated_agent_runtime=true;
  if (native_current_is_live(proof)) return 1;
  proof.fixed_gateway_health=true;
  if (native_current_is_live(proof)) return 1;
  proof.recovery_fence_clear=true;
  if (!native_current_is_live(proof)) return 1;
  for (int i=0;i<6;++i) {
    NativeCurrentAdmission absent=proof;
    switch (i) {
      case 0: absent.protected_ready_journal=false; break;
      case 1: absent.installed_signed_pair=false; break;
      case 2: absent.installed_process_identity=false; break;
      case 3: absent.authenticated_agent_runtime=false; break;
      case 4: absent.fixed_gateway_health=false; break;
      default: absent.recovery_fence_clear=false; break;
    }
    if (native_current_is_live(absent)) return 1;
  }
}

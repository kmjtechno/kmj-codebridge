#include "native_current_health_gate.hpp"
#include <cassert>

int main() {
  using namespace kmj::supervisor;
  NativeCurrentAdmission proof{};
  assert(!native_current_is_live(proof));
  proof.protected_ready_journal=true;
  proof.installed_signed_pair=true;
  // The old SCM implementation accepted only these two fields and falsely
  // called the release CURRENT even with a STOPPED/unhealthy CodeBridge agent.
  assert(!native_current_is_live(proof));
  proof.installed_process_identity=true;
  assert(!native_current_is_live(proof));
  proof.authenticated_agent_runtime=true;
  assert(!native_current_is_live(proof));
  proof.fixed_gateway_health=true;
  assert(!native_current_is_live(proof));
  proof.recovery_fence_clear=true;
  assert(native_current_is_live(proof));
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
    assert(!native_current_is_live(absent));
  }
}
